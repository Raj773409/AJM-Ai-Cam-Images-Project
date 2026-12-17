import { randomUUID } from "node:crypto";
import type { App } from "../app";
import { FOLDER_MIME, GoogleError, qstr, type DriveClient, type DriveFile } from "../google/client";
import { deleteFaces, deletePhoto, setPublished } from "../photos";
import { driveFor, liveConnection, type Connection } from "./connection";
import { getSettings, type SyncSettings } from "./settings";
import { IMPORT_MIME, isSkipped, looksLikeImage } from "./common";
import { syncLog } from "./log";

/**
 * DRIVE_DISCOVERY. Two modes, both incremental and idempotent:
 *  - changes: reads the Drive Changes API from the saved page token (cheap; runs on the schedule).
 *  - full:    lists every connected folder and compares with what AJM has (reconciliation; recovers anything
 *             the Changes feed missed, e.g. while disconnected). The very first sync is a full listing that
 *             starts from a page token taken beforehand, so no change made during the listing is lost.
 * New or changed photos are queued as drive_import jobs; nothing is downloaded here.
 */

type Mapping = { id: string; drive_folder_id: string; album_id: string | null; include_subfolders: boolean; name: string };
type FileRow = { id: string; drive_file_id: string; folder_id: string | null; status: string; photo_id: string | null; md5: string | null; size: string | null; mime_type: string; modified_time: Date | null; error: string | null };
type Counts = { seen: number; new: number; updated: number; removed: number; skipped: number };
type Ctx = {
  app: App; drive: DriveClient; conn: Connection; runId: number; settings: SyncSettings; counts: Counts;
  mappings: Map<string, Mapping>; memo: Map<string, { m: Mapping; nested: boolean } | null>;
};

export async function enqueueSync(app: App, mode: "changes" | "full", trigger: "manual" | "schedule" | "reconcile" | "initial") {
  // jobs_dedupe_uq allows one queued or running job per key: a second request is ignored (0 rows inserted).
  const r = await app.db.run(
    "insert ignore into jobs (type, payload, priority, lane, dedupe_key, stage, max_attempts) values ('drive_sync', $1, 3, 'io', $2, 'DRIVE_DISCOVERY', 3)",
    [JSON.stringify({ mode, trigger }), `drive_sync:${mode}`]
  );
  app.worker.poke();
  return { queued: r.affectedRows > 0 };
}

export async function enqueueImport(app: App, fileRowId: string, settings: SyncSettings, priority = 1) {
  await app.db.query(
    `insert into jobs (type, payload, priority, lane, dedupe_key, stage, max_attempts) values ('drive_import', $1, $2, 'io', $3, 'IMAGE_VALIDATION', $4)
     on duplicate key update id = id`,
    [JSON.stringify({ fileId: fileRowId }), priority, `drive_import:${fileRowId}`, settings.retryFailed ? settings.maxAttempts : 1]
  );
}

const pickMeta = (f: DriveFile) => {
  const m = f.imageMediaMetadata ?? {};
  // Capture time, size and camera only. Drive's location data is deliberately not copied.
  return { width: m.width ?? null, height: m.height ?? null, time: m.time ?? null, cameraMake: m.cameraMake ?? null, cameraModel: m.cameraModel ?? null, parents: f.parents ?? [] };
};

async function mappingForFolder(ctx: Ctx, folderId: string, depth: number): Promise<{ m: Mapping; nested: boolean } | null> {
  const direct = ctx.mappings.get(folderId);
  if (direct) return { m: direct, nested: depth > 0 };
  if (depth >= 8) return null;
  if (ctx.memo.has(folderId)) return ctx.memo.get(folderId)!;
  let res: { m: Mapping; nested: boolean } | null = null;
  try {
    const info = await ctx.drive.getFile(folderId);
    if (!isSkipped(info.name)) {
      for (const p of info.parents ?? []) {
        const r = await mappingForFolder(ctx, p, depth + 1);
        if (r && r.m.include_subfolders) { res = { m: r.m, nested: true }; break; }
      }
    }
  } catch (e) {
    if (e instanceof GoogleError && (e.code === "authorization_required" || e.code === "revoked")) throw e;
  }
  ctx.memo.set(folderId, res);
  return res;
}

/** Which connected folder (if any) a file belongs to, following parent folders when subfolders are included. */
async function resolveMapping(ctx: Ctx, parents: string[]) {
  for (const p of parents) {
    const direct = ctx.mappings.get(p);
    if (direct) return direct;
    const r = await mappingForFolder(ctx, p, 0);
    if (r && r.m.include_subfolders) return r.m;
  }
  return null;
}

async function cancelImport(ctx: Ctx, fileRowId: string) {
  await ctx.app.db.query("delete from jobs where dedupe_key = $1 and status = 'queued'", [`drive_import:${fileRowId}`]);
}

/** A photo was deleted, trashed or moved out of every connected folder in Drive. */
async function handleRemoval(ctx: Ctx, row: FileRow, reason: string) {
  if (row.status === "removed") return;
  const { app } = ctx;
  await cancelImport(ctx, row.id);
  // Copies that were skipped as duplicates of this photo stand in for it now.
  const copies = row.photo_id ? await app.db.query<{ id: string }>("select id from drive_files where duplicate_of = $1 and status = 'duplicate'", [row.photo_id]) : [];
  if (copies.length) await app.db.run("update drive_files set status = 'queued', duplicate_of = null, error = null, attempts = 0, updated_at = now() where id in ($1)", [copies.map((c) => c.id)]);
  if (row.photo_id && ctx.settings.onDriveDelete === "delete") {
    await deletePhoto(app, row.photo_id, reason); // also deletes its face templates and search results
  } else {
    if (row.photo_id) {
      await setPublished(app, [row.photo_id], false, true);
      await deleteFaces(app, "photo", row.photo_id);
    }
    await app.db.query("update drive_files set status = 'removed', removed_at = now(), error = $2, updated_at = now() where id = $1", [row.id, reason]);
  }
  for (const c of copies) await enqueueImport(app, c.id, ctx.settings, 2);
  ctx.counts.removed++;
  await syncLog(app.db, { level: "info", event: "file.removed", message: `${reason}${row.photo_id ? (ctx.settings.onDriveDelete === "delete" ? "; photo and face data deleted" : "; photo archived and face data deleted") : ""}`, syncJobId: ctx.runId, driveFileId: row.drive_file_id, photoId: row.photo_id });
}

async function removeByDriveId(ctx: Ctx, driveFileId: string, reason: string) {
  const [row] = await ctx.app.db.query<FileRow>("select * from drive_files where connection_id = $1 and drive_file_id = $2", [ctx.conn.id, driveFileId]);
  if (row) await handleRemoval(ctx, row, reason);
}

/** Records a photo found in a connected folder and queues its import when it is new or its content changed. */
async function considerFile(ctx: Ctx, f: DriveFile, m: Mapping) {
  const { app, settings } = ctx;
  ctx.counts.seen++;
  const size = f.size ? Number(f.size) : null;
  const status = !IMPORT_MIME.includes(f.mimeType) ? "unsupported" : size && size > app.cfg.maxDriveFileBytes ? "too_large" : "queued";
  const problem = status === "unsupported" ? `Unsupported format (${f.mimeType || "unknown"}). AJM imports JPEG, PNG and WebP.` : status === "too_large" ? `Larger than the ${Math.round(app.cfg.maxDriveFileBytes / 1048576)} MB import limit.` : null;
  const fields = [f.name.slice(0, 300), f.mimeType, size, f.md5Checksum ?? null, f.modifiedTime ? new Date(f.modifiedTime) : null, JSON.stringify(pickMeta(f)), m.id];
  const [ex] = await app.db.query<FileRow>("select * from drive_files where connection_id = $1 and drive_file_id = $2", [ctx.conn.id, f.id]);

  if (!ex) {
    if (status === "queued" && f.md5Checksum) {
      const [dup] = await app.db.query<{ photo_id: string; name: string }>("select photo_id, name from drive_files where md5 = $1 and photo_id is not null and status = 'imported' limit 1", [f.md5Checksum]);
      if (dup) {
        await app.db.query(
          "insert into drive_files (connection_id, drive_file_id, name, mime_type, size, md5, modified_time, drive_meta, folder_id, status, duplicate_of, error) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'duplicate', $10, $11)",
          [ctx.conn.id, f.id, ...fields, dup.photo_id, `Same file as "${dup.name}", already imported.`]
        );
        ctx.counts.skipped++;
        await syncLog(app.db, { level: "info", event: "file.duplicate", message: `"${f.name}" is a copy of "${dup.name}"; not imported twice.`, syncJobId: ctx.runId, driveFileId: f.id, photoId: dup.photo_id });
        return;
      }
    }
    const row = { id: randomUUID() };
    const ins = await app.db.run(
      "insert ignore into drive_files (id, connection_id, drive_file_id, name, mime_type, size, md5, modified_time, drive_meta, folder_id, status, error) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)",
      [row.id, ctx.conn.id, f.id, ...fields, status, problem]
    );
    if (!ins.affectedRows) return; // found by a concurrent pass
    if (status === "queued") { await enqueueImport(app, row.id, settings); ctx.counts.new++; }
    else ctx.counts.skipped++;
    await syncLog(app.db, { level: problem ? "warn" : "info", event: problem ? `file.${status}` : "file.new", message: problem ? `"${f.name}": ${problem}` : `New photo "${f.name}" found in ${m.name}.`, syncJobId: ctx.runId, driveFileId: f.id });
    return;
  }

  const contentChanged = !!(f.md5Checksum && ex.md5 && f.md5Checksum !== ex.md5) || (!f.md5Checksum && !!f.modifiedTime && !!ex.modified_time && new Date(f.modifiedTime) > new Date(ex.modified_time) && size !== Number(ex.size));
  const folderChanged = ex.folder_id !== m.id;

  if (ex.status === "removed") {
    if (ex.error?.startsWith("Deleted by an administrator")) { ctx.counts.skipped++; return; }
    if (ex.photo_id && !contentChanged) {
      // Back in a connected folder (folder re-connected or file moved back): the kept photo is linked again.
      await app.db.query("update drive_files set status = 'imported', folder_id = $2, removed_at = null, error = null, updated_at = now() where id = $1", [ex.id, m.id]);
      if (m.album_id) await app.db.query("update photos set album_id = $2, updated_at = now() where id = $1", [ex.photo_id, m.album_id]);
      ctx.counts.updated++;
      return;
    }
    await app.db.query(
      "update drive_files set name = $2, mime_type = $3, size = $4, md5 = $5, modified_time = $6, drive_meta = $7, folder_id = $8, status = $9, error = $10, removed_at = null, attempts = 0, updated_at = now() where id = $1",
      [ex.id, ...fields, status, problem]
    );
    if (status === "queued") { await enqueueImport(app, ex.id, settings); ctx.counts.new++; } else ctx.counts.skipped++;
    await syncLog(app.db, { level: "info", event: "file.restored", message: `"${f.name}" is back in ${m.name}.`, syncJobId: ctx.runId, driveFileId: f.id });
    return;
  }

  const wasProblem = ["failed", "invalid", "unsupported", "too_large"].includes(ex.status);
  const formatChanged = ex.mime_type !== f.mimeType || (size !== null && Number(ex.size) !== size);
  const reimport = contentChanged || (wasProblem && formatChanged);
  await app.db.query(
    `update drive_files set name = $2, mime_type = $3, size = $4, md5 = $5, modified_time = $6, drive_meta = $7, folder_id = $8, updated_at = now()
       ${reimport ? ", status = $9, error = $10, attempts = 0" : ""} where id = $1`,
    reimport ? [ex.id, ...fields, status, problem] : [ex.id, ...fields]
  );
  if (folderChanged && ex.photo_id && m.album_id) await app.db.query("update photos set album_id = $2, updated_at = now() where id = $1", [ex.photo_id, m.album_id]);
  if (reimport) {
    if (status === "queued") await enqueueImport(app, ex.id, settings, 2);
    ctx.counts.updated++;
    await syncLog(app.db, { level: "info", event: "file.updated", message: `"${f.name}" changed in Drive; it will be processed again.`, syncJobId: ctx.runId, driveFileId: f.id, photoId: ex.photo_id });
  } else if (folderChanged) {
    ctx.counts.updated++;
    await syncLog(app.db, { level: "info", event: "file.moved", message: `"${f.name}" moved to ${m.name}.`, syncJobId: ctx.runId, driveFileId: f.id, photoId: ex.photo_id });
  } else ctx.counts.skipped++;
}

async function listAll(drive: DriveClient, q: string) {
  const out: DriveFile[] = [];
  let token: string | undefined;
  do { const p = await drive.listFiles(q, token); out.push(...p.files); token = p.nextPageToken; } while (token);
  return out;
}

/** Reconciliation: list each connected folder, queue what is new or changed, remove what is gone. */
async function fullScan(ctx: Ctx) {
  const seen = new Set<string>();
  const failed = new Set<string>();
  for (const m of ctx.mappings.values()) {
    try {
      // An unreadable folder can list as empty. Prove access first, so it is never mistaken for "all photos deleted".
      const top = await ctx.drive.getFile(m.drive_folder_id);
      if (top.trashed) throw new GoogleError("not_found", "This folder is in the Google Drive bin.");
      const queue = [m.drive_folder_id];
      const visited = new Set<string>();
      while (queue.length) {
        const fid = queue.shift()!;
        if (visited.has(fid)) continue;
        visited.add(fid);
        for (const f of await listAll(ctx.drive, `${qstr(fid)} in parents and trashed = false`)) {
          if (f.mimeType === FOLDER_MIME) {
            if (m.include_subfolders && !isSkipped(f.name) && !ctx.mappings.has(f.id)) queue.push(f.id);
          } else if (looksLikeImage(f.mimeType, f.name)) {
            seen.add(f.id);
            await considerFile(ctx, f, m);
          }
        }
      }
      await ctx.app.db.query("update drive_folders set last_synced_at = now(), last_error = null where id = $1", [m.id]);
    } catch (e) {
      if (e instanceof GoogleError && ["authorization_required", "revoked", "insufficient_scope", "api_disabled"].includes(e.code)) throw e;
      // Never delete photos because a folder could not be read this time.
      failed.add(m.id);
      await ctx.app.db.query("update drive_folders set last_error = $2 where id = $1", [m.id, (e as Error).message]);
      await syncLog(ctx.app.db, { level: "error", event: "folder.unreadable", message: `Could not read ${m.name}: ${(e as Error).message}`, syncJobId: ctx.runId, detail: { folder: m.drive_folder_id } });
      if (e instanceof GoogleError && e.retryable) throw e;
    }
  }
  const ids = [...ctx.mappings.values()].map((m) => m.id).filter((id) => !failed.has(id));
  if (!ids.length) return;
  const known = await ctx.app.db.query<FileRow>("select * from drive_files where connection_id = $1 and folder_id in ($2) and status <> 'removed'", [ctx.conn.id, ids]);
  for (const row of known) if (!seen.has(row.drive_file_id)) await handleRemoval(ctx, row, "No longer in the Drive folder");
}

async function saveCursor(ctx: Ctx, token: string) {
  await ctx.app.db.query("insert into drive_sync_cursors (connection_id, page_token, updated_at) values ($1, $2, now()) as n on duplicate key update page_token = n.page_token, updated_at = now()", [ctx.conn.id, token]);
}

/** Incremental sync from the saved Changes API page token. */
async function changesScan(ctx: Ctx, from: string) {
  let token: string | undefined = from;
  let rescan = false;
  while (token) {
    const page = await ctx.drive.listChanges(token);
    for (const ch of page.changes ?? []) {
      const f = ch.file;
      if (ch.removed || f?.trashed) {
        await removeByDriveId(ctx, ch.fileId, "Deleted or moved to the bin in Google Drive");
        if (ctx.mappings.has(ch.fileId)) {
          await ctx.app.db.query("update drive_folders set last_error = 'This folder was deleted or moved to the bin in Google Drive.' where connection_id = $1 and drive_folder_id = $2", [ctx.conn.id, ch.fileId]);
          rescan = true;
        }
        continue;
      }
      if (!f) continue;
      if (f.mimeType === FOLDER_MIME) {
        // A folder moved into, out of or within a connected folder: list everything again to be exact.
        // (A folder holding photos AJM imported, moved out of the connected folders, is caught by its files' recorded parents.)
        const holdsImports = await ctx.app.db.query("select 1 from drive_files where connection_id = $1 and status <> 'removed' and json_contains(drive_meta->'$.parents', json_quote($2)) limit 1", [ctx.conn.id, f.id]);
        if (ctx.mappings.has(f.id) || holdsImports.length || (await resolveMapping(ctx, f.parents ?? []))) rescan = true;
        continue;
      }
      if (!looksLikeImage(f.mimeType, f.name)) continue;
      const m = await resolveMapping(ctx, f.parents ?? []);
      if (m) await considerFile(ctx, f, m);
      else await removeByDriveId(ctx, f.id, "Moved out of the connected Drive folders");
    }
    // Save progress after every page, so a restart resumes here instead of from the beginning.
    if (page.newStartPageToken) { await saveCursor(ctx, page.newStartPageToken); token = undefined; }
    else if (page.nextPageToken) { await saveCursor(ctx, page.nextPageToken); token = page.nextPageToken; }
    else token = undefined;
  }
  if (rescan) await enqueueSync(ctx.app, "full", "reconcile");
}

/** The drive_sync job. */
export async function runSync(app: App, payload: { mode?: "changes" | "full"; trigger?: string }) {
  const { conn, drive } = await driveFor(app);
  const settings = await getSettings(app.db, true);
  const mode = payload.mode === "full" ? "full" : "changes";
  const trigger = (["manual", "schedule", "reconcile", "initial"].includes(payload.trigger ?? "") ? payload.trigger : "manual") as string;
  const [cursor] = await app.db.query<{ page_token: string }>("select page_token from drive_sync_cursors where connection_id = $1", [conn.id]);
  const effective = cursor ? mode : "full";
  const ins = await app.db.run("insert into drive_sync_jobs (connection_id, mode, `trigger`) values ($1, $2, $3)", [conn.id, effective, cursor ? trigger : "initial"]);
  const run = { id: ins.insertId };
  const ctx: Ctx = { app, drive, conn, runId: run.id, settings, counts: { seen: 0, new: 0, updated: 0, removed: 0, skipped: 0 }, mappings: new Map(), memo: new Map() };
  const t0 = performance.now();
  const finish = (status: "done" | "failed", error: string | null) =>
    app.db.query(
      "update drive_sync_jobs set status = $2, error = $3, files_seen = $4, files_new = $5, files_updated = $6, files_removed = $7, files_skipped = $8, api_calls = $9, finished_at = now(), duration_ms = $10 where id = $1",
      [run.id, status, error, ctx.counts.seen, ctx.counts.new, ctx.counts.updated, ctx.counts.removed, ctx.counts.skipped, drive.calls, Math.round(performance.now() - t0)]
    );
  try {
    const maps = await app.db.query<Mapping>("select id, drive_folder_id, album_id, include_subfolders, name from drive_folders where connection_id = $1 and enabled and album_id is not null", [conn.id]);
    for (const m of maps) ctx.mappings.set(m.drive_folder_id, m);
    if (!cursor) {
      // Take the page token first: changes made while the folders are listed are picked up next time.
      const { startPageToken } = await drive.startPageToken();
      if (maps.length) await fullScan(ctx);
      await saveCursor(ctx, startPageToken);
    } else if (!maps.length) {
      // Nothing connected: just move the cursor forward so old changes are not replayed later.
      const { startPageToken } = await drive.startPageToken();
      await saveCursor(ctx, startPageToken);
    } else if (effective === "full") await fullScan(ctx);
    else await changesScan(ctx, cursor.page_token);
    await finish("done", null);
    await syncLog(app.db, { level: "info", event: "sync.done", message: `${effective === "full" ? "Full check" : "Change check"} finished: ${ctx.counts.new} new, ${ctx.counts.updated} updated, ${ctx.counts.removed} removed.`, syncJobId: run.id, detail: { ...ctx.counts, apiCalls: drive.calls } });
    app.worker.poke();
    return ctx.counts;
  } catch (e) {
    await finish("failed", (e as Error).message);
    await syncLog(app.db, { level: "error", event: "sync.failed", message: (e as Error).message, syncJobId: run.id, detail: { code: (e as GoogleError).code } });
    throw e;
  }
}

/** Scheduler tick: queues a change check when one is due, and a full reconciliation every reconcileHours. */
export async function maybeScheduleSync(app: App) {
  const conn = await liveConnection(app);
  if (!conn || conn.status !== "connected") return null;
  const s = await getSettings(app.db);
  if (!s.autoSync) return null;
  const [{ n }] = await app.db.query<{ n: number }>("select count(*) as n from drive_folders where connection_id = $1 and enabled", [conn.id]);
  if (!n) return null;
  const [last] = await app.db.query<{ any_age: number | null; full_age: number | null }>(
    `select timestampdiff(microsecond, max(started_at), now(3)) / 1e6 as any_age,
            timestampdiff(microsecond, max(case when mode = 'full' and status = 'done' then started_at end), now(3)) / 1e6 as full_age
     from drive_sync_jobs where connection_id = $1`, [conn.id]
  );
  const out: string[] = [];
  if (last.any_age === null || last.any_age > s.intervalMinutes * 60) { await enqueueSync(app, "changes", "schedule"); out.push("changes"); }
  if (last.full_age === null ? last.any_age !== null : last.full_age > s.reconcileHours * 3600) { await enqueueSync(app, "full", "reconcile"); out.push("full"); }
  return out;
}
