import { randomUUID } from "node:crypto";
import { sha256 } from "./crypto";
import { deletePhotoFiles, storePhoto, UnsupportedImageError, type StoredPhoto } from "./storage";
import { enqueueIndex } from "./indexer";
import { bumpIndexVersion } from "./face-index";
import type { App } from "./app";
import type { Db } from "./db";

export type IngestResult = { name: string; status: "queued" | "duplicate" | "invalid" | "unsupported"; photoId?: string; error?: string };

type NewPhoto = { albumId: string; name: string; caption?: string; source: "upload" | "drive" | "mobile"; published?: boolean; takenAt?: Date | null; metadata?: Record<string, unknown>; deviceId?: string | null };

/** Writes the photos row for files already stored on disk. */
export async function insertPhotoRow(db: Db, id: string, hash: string, stored: StoredPhoto, p: NewPhoto) {
  await db.query(
    `insert into photos (id, album_id, content_hash, dhash, original_name, caption, width, height, bytes, source, mime_type, original_bytes, original_width, original_height, taken_at, metadata, published, device_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
    [id, p.albumId, hash, stored.dhash, p.name.slice(0, 200), (p.caption ?? "").slice(0, 200), stored.width, stored.height, stored.bytes, p.source, stored.mime, stored.originalBytes, stored.originalWidth, stored.originalHeight, p.takenAt ?? stored.takenAt, JSON.stringify({ ...stored.metadata, ...p.metadata }), p.published ?? true, p.deviceId ?? null]
  );
}

type IngestOptions = { caption?: string; source?: "upload" | "mobile"; published?: boolean; deviceId?: string | null };

/** Adds one uploaded photo to an album and queues it for face indexing. Exact duplicates (same bytes) are skipped. */
export async function ingestPhoto(app: App, albumId: string, name: string, bytes: Buffer, opts: IngestOptions = {}): Promise<IngestResult> {
  const hash = sha256(bytes);
  const [dup] = await app.db.query<{ id: string }>("select id from photos where content_hash = $1", [hash]);
  if (dup) return { name, status: "duplicate", photoId: dup.id };
  const id = randomUUID();
  try {
    const stored = await storePhoto(app.cfg.storageDir, id, bytes);
    await insertPhotoRow(app.db, id, hash, stored, { albumId, name, caption: opts.caption, source: opts.source ?? "upload", published: opts.published, deviceId: opts.deviceId });
  } catch (e) {
    await deletePhotoFiles(app.cfg.storageDir, id).catch(() => {});
    return { name, status: e instanceof UnsupportedImageError ? "unsupported" : "invalid", error: (e as Error).message };
  }
  await enqueueIndex(app, id);
  return { name, status: "queued", photoId: id };
}

/** Removes a photo, its files, its face templates and any search results that point at it. */
export async function deletePhoto(app: App, id: string, reason = "Deleted by an administrator") {
  await app.db.tx(async (t) => {
    // Remember the Drive file so the next sync does not import it again.
    await t.query("update drive_files set status = 'removed', removed_at = now(), error = $2, updated_at = now() where photo_id = $1", [id, reason]);
    await t.query("delete from photos where id = $1", [id]);
    await bumpIndexVersion(t);
  });
  await deletePhotoFiles(app.cfg.storageDir, id);
}

/** Publishes or unpublishes photos. Unpublished photos are admin-only: not in the gallery, downloads or face search. */
export async function setPublished(app: App, ids: string[], published: boolean, archive = false) {
  if (!ids.length) return 0;
  const rows = await app.db.query<{ id: string }>("select id from photos where id in ($1)", [ids]);
  if (rows.length) await app.db.run(
    "update photos set published = $2, archived_at = case when $3 then now() when $2 then null else archived_at end, updated_at = now() where id in ($1)",
    [rows.map((r) => r.id), published, archive]
  );
  await bumpIndexVersion(app.db);
  return rows.length;
}

export type DeleteScope = "photo" | "album" | "event" | "all";

/** Deletes face templates for a scope and keeps those photos out of face search until re-included. */
export async function deleteFaces(app: App, scope: DeleteScope, id?: string) {
  const where = {
    photo: "p.id = $1",
    album: "p.album_id = $1",
    event: "p.album_id in (select id from albums where event_id = $1)",
    all: "true"
  }[scope];
  const params = scope === "all" ? [] : [id];
  return app.db.tx(async (t) => {
    const photos = await t.query<{ id: string }>(`select p.id from photos p where ${where} for update`, params);
    const ids = photos.map((p) => p.id);
    let faces = 0;
    if (ids.length) {
      await t.run("update photos set status = 'excluded', face_count = 0, error = 'Face data deleted by an administrator' where id in ($1)", [ids]);
      faces = (await t.run("delete from bio_faces where photo_id in ($1)", [ids])).affectedRows;
      await t.run("delete from bio_search_results where photo_id in ($1)", [ids]);
    }
    await bumpIndexVersion(t);
    return { photos: ids.length, faces };
  });
}

/** Puts excluded or failed photos back in the indexing queue. */
export async function reindex(app: App, ids: string[]) {
  if (!ids.length) return 0;
  await app.db.query("update photos set status = 'pending', error = null where id in ($1)", [ids]);
  for (const id of ids) await enqueueIndex(app, id, 1);
  return ids.length;
}
