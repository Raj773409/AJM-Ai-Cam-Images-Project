import type { Db } from "../db";
import { HttpError } from "../http";

/** Synchronization settings, edited in Admin → Integrations → Sync settings. Stored in app_settings (not secret). */
export type SyncSettings = {
  autoSync: boolean;            // check Drive for changes on a schedule
  intervalMinutes: number;      // how often (Changes API, incremental)
  reconcileHours: number;       // full folder listing to recover anything the Changes feed missed
  maxConcurrent: number;        // Drive downloads/processing in parallel
  retryFailed: boolean;         // retry failed downloads with exponential backoff
  maxAttempts: number;          // attempts before a file goes to the failed (dead-letter) list
  thumbnails: boolean;          // create preview + thumbnail at import (off: on first view)
  faceIndexing: boolean;        // send imported photos to the Phase 2 face index
  autoPublish: boolean;         // imported photos appear in the gallery without review
  newAlbumVisibility: "public" | "match_only" | "hidden";
  onDriveDelete: "delete" | "archive"; // photo deleted or trashed in Drive
};

export const DEFAULT_SETTINGS: SyncSettings = {
  autoSync: true,
  intervalMinutes: 1,
  reconcileHours: 6,
  maxConcurrent: 4,
  retryFailed: true,
  maxAttempts: 5,
  thumbnails: true,
  faceIndexing: true,
  autoPublish: true,
  newAlbumVisibility: "match_only",
  onDriveDelete: "delete"
};

const KEY = "drive_sync";
const cache = new WeakMap<Db, { at: number; value: SyncSettings }>();

export async function getSettings(db: Db, fresh = false): Promise<SyncSettings> {
  const hit = cache.get(db);
  if (!fresh && hit && Date.now() - hit.at < 3000) return hit.value;
  const [row] = await db.query<{ value: Partial<SyncSettings> }>("select value from app_settings where `key` = $1", [KEY]);
  const value = { ...DEFAULT_SETTINGS, ...(row?.value ?? {}) };
  cache.set(db, { at: Date.now(), value });
  return value;
}

const bool = (v: unknown, name: string) => {
  if (typeof v !== "boolean") throw new HttpError(400, "bad_setting", `${name} must be on or off.`);
  return v;
};
const int = (v: unknown, name: string, min: number, max: number) => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new HttpError(400, "bad_setting", `${name} must be a whole number from ${min} to ${max}.`);
  return v;
};

/** Validates and saves a partial update. Unknown keys are refused. */
export async function saveSettings(db: Db, patch: Record<string, unknown>) {
  const next = { ...(await getSettings(db, true)) };
  for (const [k, v] of Object.entries(patch)) {
    switch (k) {
      case "autoSync": case "retryFailed": case "thumbnails": case "faceIndexing": case "autoPublish":
        next[k] = bool(v, k); break;
      case "intervalMinutes": next.intervalMinutes = int(v, "Sync interval", 1, 1440); break;
      case "reconcileHours": next.reconcileHours = int(v, "Full check interval", 1, 168); break;
      case "maxConcurrent": next.maxConcurrent = int(v, "Parallel imports", 1, 8); break;
      case "maxAttempts": next.maxAttempts = int(v, "Attempts", 1, 10); break;
      case "newAlbumVisibility":
        if (!["public", "match_only", "hidden"].includes(v as string)) throw new HttpError(400, "bad_setting", "Unknown visibility.");
        next.newAlbumVisibility = v as SyncSettings["newAlbumVisibility"]; break;
      case "onDriveDelete":
        if (!["delete", "archive"].includes(v as string)) throw new HttpError(400, "bad_setting", "Choose delete or archive.");
        next.onDriveDelete = v as SyncSettings["onDriveDelete"]; break;
      default:
        throw new HttpError(400, "bad_setting", `Unknown setting ${k}.`);
    }
  }
  await db.query("insert into app_settings (`key`, value, updated_at) values ($1, $2, now()) as n on duplicate key update value = n.value, updated_at = now()", [KEY, JSON.stringify(next)]);
  cache.delete(db);
  return next;
}
