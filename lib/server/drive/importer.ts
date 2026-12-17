import { createHash, randomUUID } from "node:crypto";
import type { App } from "../app";
import { sha256 } from "../crypto";
import { InvalidImageError } from "../face-engine";
import { bumpIndexVersion } from "../face-index";
import { GoogleError } from "../google/client";
import { enqueueIndex } from "../indexer";
import { insertPhotoRow } from "../photos";
import { deletePhotoFiles, storePhoto, UnsupportedImageError } from "../storage";
import { driveFor } from "./connection";
import { getSettings } from "./settings";
import { IMPORT_MIME } from "./common";
import { syncLog } from "./log";

type Row = {
  id: string; drive_file_id: string; name: string; mime_type: string; size: string | null; md5: string | null; status: string; photo_id: string | null;
  drive_meta: { time?: string | null; cameraMake?: string | null; cameraModel?: string | null; width?: number | null; height?: number | null };
  album_id: string | null; face_search: boolean | null; folder_name: string | null;
};

/** Drive's imageMediaMetadata.time is EXIF-style "YYYY:MM:DD HH:MM:SS" (camera local time, no zone). */
export function parseDriveTime(v?: string | null) {
  if (!v) return null;
  const m = v.match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  const d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])) : new Date(v);
  return Number.isNaN(d.getTime()) || d.getUTCFullYear() < 1990 ? null : d;
}

const stage = (app: App, id: string, status: string, s: string) =>
  app.db.query("update drive_files set status = $2, stage = $3, updated_at = now() where id = $1", [id, status, s]);

/** Marks a file as finished without a photo (unsupported, damaged, duplicate, too large). Not retried. */
async function settle(app: App, row: Row, status: string, error: string, extra: { duplicateOf?: string } = {}) {
  await app.db.query("update drive_files set status = $2, error = $3, duplicate_of = $4, stage = null, updated_at = now() where id = $1", [row.id, status, error, extra.duplicateOf ?? null]);
  await syncLog(app.db, { level: status === "duplicate" ? "info" : "warn", event: `import.${status}`, message: `"${row.name}": ${error}`, driveFileId: row.drive_file_id, photoId: extra.duplicateOf });
  return { status };
}

/**
 * The drive_import job: IMAGE_VALIDATION → IMAGE_DOWNLOAD → THUMBNAIL_GENERATION + METADATA_EXTRACTION →
 * (FACE_DETECTION → EMBEDDING_GENERATION → INDEXING via the Phase 2 index_photo job) → GALLERY_PUBLICATION.
 * Re-running it is safe: a changed Drive file replaces its photo's content under the same photo id.
 */
export async function importDriveFile(app: App, fileRowId: string) {
  const [row] = await app.db.query<Row>(
    `select d.id, d.drive_file_id, d.name, d.mime_type, d.size, d.md5, d.status, d.photo_id, d.drive_meta, f.album_id, a.face_search, f.name as folder_name
     from drive_files d left join drive_folders f on f.id = d.folder_id left join albums a on a.id = f.album_id where d.id = $1`, [fileRowId]
  );
  if (!row || row.status === "removed") return { skipped: "file removed" };
  if (!row.album_id) return settle(app, row, "failed", "Its Drive folder is no longer connected to an album.");
  const settings = await getSettings(app.db);
  await app.db.query("update drive_files set attempts = attempts + 1, error = null where id = $1", [row.id]);

  // IMAGE_VALIDATION: type and size before spending a download on it.
  await stage(app, row.id, "downloading", "IMAGE_VALIDATION");
  if (!IMPORT_MIME.includes(row.mime_type)) return settle(app, row, "unsupported", `Unsupported format (${row.mime_type}). AJM imports JPEG, PNG and WebP.`);
  if (row.size && Number(row.size) > app.cfg.maxDriveFileBytes) return settle(app, row, "too_large", `Larger than the ${Math.round(app.cfg.maxDriveFileBytes / 1048576)} MB import limit.`);

  // IMAGE_DOWNLOAD (streamed, capped) and integrity against Drive's MD5.
  await stage(app, row.id, "downloading", "IMAGE_DOWNLOAD");
  const { drive } = await driveFor(app);
  let bytes: Buffer;
  try {
    bytes = await drive.download(row.drive_file_id, app.cfg.maxDriveFileBytes);
  } catch (e) {
    if (e instanceof GoogleError && e.code === "too_large") return settle(app, row, "too_large", e.message);
    if (e instanceof GoogleError && e.code === "not_found") return settle(app, row, "failed", "The file is no longer available in Google Drive.");
    throw e;
  }
  if (row.md5 && createHash("md5").update(bytes).digest("hex") !== row.md5) {
    throw new GoogleError("network", "The downloaded file did not match Drive's checksum (incomplete download). It will be retried.");
  }

  // Exact duplicate of a photo AJM already has (from any source).
  await stage(app, row.id, "processing", "THUMBNAIL_GENERATION");
  const hash = sha256(bytes);
  const [dup] = await app.db.query<{ id: string }>("select id from photos where content_hash = $1 and not (id <=> $2)", [hash, row.photo_id]);
  if (dup) { bytes.fill(0); return settle(app, row, "duplicate", "Identical to a photo AJM already has; not imported twice.", { duplicateOf: dup.id }); }

  // THUMBNAIL_GENERATION + METADATA_EXTRACTION. The original is stored unchanged; faces are never altered.
  const photoId = row.photo_id ?? randomUUID();
  let stored;
  try {
    stored = await storePhoto(app.cfg.storageDir, photoId, bytes, { previews: settings.thumbnails });
  } catch (e) {
    if (!row.photo_id) await deletePhotoFiles(app.cfg.storageDir, photoId).catch(() => {});
    if (e instanceof UnsupportedImageError) return settle(app, row, "unsupported", e.message);
    if (e instanceof InvalidImageError) return settle(app, row, "invalid", e.message);
    throw e;
  }
  await stage(app, row.id, "processing", "METADATA_EXTRACTION");
  const meta = row.drive_meta ?? {};
  const takenAt = parseDriveTime(meta.time);
  const extra = { cameraMake: meta.cameraMake ?? undefined, cameraModel: meta.cameraModel ?? undefined, driveFileId: row.drive_file_id };

  if (row.photo_id) {
    // Updated in Drive: same photo, new content. Old face templates go; it is indexed again below.
    await app.db.tx(async (t) => {
      await t.query(
        `update photos set content_hash = $2, dhash = $3, width = $4, height = $5, bytes = $6, mime_type = $7, original_bytes = $8, original_width = $9, original_height = $10,
           taken_at = coalesce($11, taken_at), metadata = $12, original_name = $13, status = 'pending', face_count = 0, error = null, indexed_at = null, updated_at = now() where id = $1`,
        [photoId, hash, stored.dhash, stored.width, stored.height, stored.bytes, stored.mime, stored.originalBytes, stored.originalWidth, stored.originalHeight, takenAt ?? stored.takenAt, JSON.stringify({ ...stored.metadata, ...extra }), row.name.slice(0, 200)]
      );
      await t.query("delete from bio_faces where photo_id = $1", [photoId]);
      await t.query("delete from bio_search_results where photo_id = $1", [photoId]);
      await bumpIndexVersion(t);
    });
  } else {
    try {
      await insertPhotoRow(app.db, photoId, hash, stored, { albumId: row.album_id, name: row.name, source: "drive", published: settings.autoPublish, takenAt, metadata: extra });
    } catch (e) {
      await deletePhotoFiles(app.cfg.storageDir, photoId).catch(() => {});
      if (/content_hash|unique/i.test((e as Error).message)) return settle(app, row, "duplicate", "Identical to a photo imported at the same moment; not imported twice.");
      throw e;
    }
  }
  bytes.fill(0);

  // GALLERY_PUBLICATION is the photo's `published` flag (auto-publish setting); face indexing reuses Phase 2.
  await app.db.query("update drive_files set status = 'imported', photo_id = $2, imported_at = now(), stage = 'GALLERY_PUBLICATION', error = null, updated_at = now() where id = $1", [row.id, photoId]);
  if (settings.faceIndexing && row.face_search) await enqueueIndex(app, photoId);
  await syncLog(app.db, { level: "info", event: row.photo_id ? "import.updated" : "import.done", message: `"${row.name}" ${row.photo_id ? "re-processed" : "imported"} into ${row.folder_name ?? "its album"}${settings.autoPublish || row.photo_id ? "" : " (waiting for review)"}.`, driveFileId: row.drive_file_id, photoId });
  return { status: "imported", photoId };
}

/** Called by the worker when an import job has used up its attempts: the file joins the failed list. */
export async function markImportFailed(app: App, fileRowId: string, error: string, final: boolean) {
  await app.db.query("update drive_files set status = $2, error = $3, stage = null, updated_at = now() where id = $1 and status <> 'removed'", [fileRowId, final ? "failed" : "queued", error]);
  const [r] = await app.db.query<{ drive_file_id: string; name: string }>("select drive_file_id, name from drive_files where id = $1", [fileRowId]);
  if (r) await syncLog(app.db, { level: final ? "error" : "warn", event: final ? "import.failed" : "import.retry", message: `"${r.name}": ${error}${final ? "" : " Retrying."}`, driveFileId: r.drive_file_id });
}
