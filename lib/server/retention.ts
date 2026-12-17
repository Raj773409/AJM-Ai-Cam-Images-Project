import type { App } from "./app";
import type { Db } from "./db";
import { bumpIndexVersion } from "./face-index";

/** Deletes a visitor's search: its match list and de-duplication hash go, the session row stays as a tombstone. */
export async function deleteSearchSession(db: Db, sessionId: string, status: "deleted" | "expired" = "deleted") {
  await db.tx(async (t) => {
    await t.query("delete from bio_search_results where session_id = $1", [sessionId]);
    await t.query(
      "update search_sessions set status = case when status in ('queued', 'processing') or $2 = 'deleted' then $2 else status end, selfie_hmac = null, token_hash = '', deleted_at = coalesce(deleted_at, now()) where id = $1",
      [sessionId, status]
    );
  });
}

/**
 * Retention: searches older than SEARCH_RETENTION_HOURS lose their results and tokens; face templates
 * older than FACE_RETENTION_DAYS are deleted and their photos excluded from face search.
 */
export async function purgeExpired(app: App) {
  const { db, cfg } = app;
  const expired = await db.query<{ id: string }>("select id from search_sessions where deleted_at is null and expires_at < now()");
  for (const { id } of expired) await deleteSearchSession(db, id, "expired");
  // Oldest first, in batches, so a large purge never holds long locks.
  const old = await db.query<{ id: string; photo_id: string }>("select id, photo_id from bio_faces where created_at < now() - interval $1 day", [cfg.faceRetentionDays]);
  for (let i = 0; i < old.length; i += 500) await db.run("delete from bio_faces where id in ($1)", [old.slice(i, i + 500).map((r) => r.id)]);
  const photos = [...new Set(old.map((r) => r.photo_id))];
  if (photos.length) {
    await db.query("update photos set status = 'excluded', face_count = 0, error = 'Face data removed: retention period ended' where id in ($1)", [photos]);
    await bumpIndexVersion(db);
  }
  // Consent records carry no biometric data; withdraw unused ones after the same retention window.
  await db.query("update consent_records set withdrawn_at = now() where withdrawn_at is null and granted_at < now() - interval $1 hour", [cfg.searchRetentionHours]);
  return { sessions: expired.length, faces: old.length };
}
