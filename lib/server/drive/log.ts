import type { Db } from "../db";

export type LogEntry = { level: "info" | "warn" | "error"; event: string; message: string; syncJobId?: number | null; driveFileId?: string | null; photoId?: string | null; detail?: Record<string, unknown> };

/**
 * Structured pipeline log: one row in photo_sync_logs per event, and errors also as one JSON line on stderr.
 * Callers pass file ids and plain messages only; tokens, secrets and file contents never reach this function.
 */
export async function syncLog(db: Db, e: LogEntry) {
  await db.query(
    "insert into photo_sync_logs (sync_job_id, drive_file_id, photo_id, level, event, message, detail) values ($1, $2, $3, $4, $5, $6, $7)",
    [e.syncJobId ?? null, e.driveFileId ?? null, e.photoId ?? null, e.level, e.event, e.message.slice(0, 500), JSON.stringify(e.detail ?? {})]
  ).catch(() => {});
  if (e.level === "error") console.error(JSON.stringify({ at: new Date().toISOString(), component: "drive", event: e.event, message: e.message, driveFileId: e.driveFileId ?? undefined, syncJobId: e.syncJobId ?? undefined }));
}
