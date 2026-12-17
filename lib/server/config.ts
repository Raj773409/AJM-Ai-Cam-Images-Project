import path from "node:path";
import { validateThresholds, type Thresholds } from "../face/math";

const num = (name: string, fallback: number) => {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const v = Number(raw);
  if (!Number.isFinite(v)) throw new Error(`${name} must be a number`);
  return v;
};

/** Face templates stay AES-GCM encrypted in MySQL and are searched in memory ("pgvector" was a PostgreSQL-only option). */
export type FaceIndexMode = "encrypted";

/** DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME instead of DATABASE_URL (Render fills these in from the MySQL service). */
function databaseUrlFromParts() {
  const host = process.env.DB_HOST;
  if (!host) return "";
  const e = encodeURIComponent;
  return `mysql://${e(process.env.DB_USER || "ajm_app")}:${e(process.env.DB_PASSWORD || "")}@${host}:${process.env.DB_PORT || 3306}/${e(process.env.DB_NAME || "ajm")}`;
}

/** All runtime settings, read from the environment once per process. */
export function loadConfig() {
  const root = process.env.AJM_ROOT || process.cwd();
  const dataDir = path.resolve(root, process.env.AJM_DATA_DIR || ".data");
  const production = process.env.NODE_ENV === "production";
  const mode = (process.env.FACE_INDEX_MODE || "encrypted") as FaceIndexMode;
  if (mode !== "encrypted") throw new Error("FACE_INDEX_MODE must be 'encrypted' (pgvector needs PostgreSQL; AJM now runs on MySQL)");
  return {
    production,
    root,
    dataDir,
    /** mysql://user:password@host:3306/database (npm run db:setup writes it to .env.local). */
    databaseUrl: process.env.DATABASE_URL || databaseUrlFromParts(),
    storageDir: path.resolve(root, process.env.STORAGE_DIR || path.join(dataDir, "storage")),
    modelsDir: path.resolve(root, process.env.FACE_MODELS_DIR || "models"),
    faceIndexMode: mode,
    thresholds: validateThresholds({
      strong: num("MATCH_THRESHOLD_STRONG", 0.55),
      match: num("MATCH_THRESHOLD", 0.42),
      possible: num("MATCH_THRESHOLD_POSSIBLE", 0.36)
    } satisfies Thresholds),
    maxResults: num("MATCH_MAX_RESULTS", 500),
    /** Event-photo faces smaller than this (shorter side, px) are not indexed: their embeddings are unreliable. */
    minIndexFace: num("INDEX_MIN_FACE_PX", 24),
    searchRetentionHours: num("SEARCH_RETENTION_HOURS", 24),
    faceRetentionDays: num("FACE_RETENTION_DAYS", 365),
    consentWindowMinutes: num("CONSENT_WINDOW_MINUTES", 30),
    rateLimit: {
      searchPerWindow: num("RATE_SEARCH_MAX", 6),
      consentPerWindow: num("RATE_CONSENT_MAX", 20),
      zipPerWindow: num("RATE_ZIP_MAX", 10),
      windowMs: num("RATE_WINDOW_MINUTES", 15) * 60_000
    },
    maxSelfieBytes: num("MAX_SELFIE_MB", 10) * 1024 * 1024,
    maxUploadBytes: num("MAX_UPLOAD_MB", 40) * 1024 * 1024,
    maxZipPhotos: num("MAX_ZIP_PHOTOS", 200),
    policyVersion: process.env.CONSENT_POLICY_VERSION || "2026-12-v1",
    demoSeed: process.env.AJM_DEMO_SEED ? process.env.AJM_DEMO_SEED === "1" : !production,
    workerPollMs: num("WORKER_POLL_MS", 400),
    /** First retry delay for failed background jobs; doubles on each attempt (5 s, 10 s, 20 s, …). */
    jobBackoffSeconds: num("WORKER_BACKOFF_SECONDS", 5),
    /** Phase 3: Drive files larger than this are recorded as too large and not downloaded. */
    maxDriveFileBytes: num("MAX_DRIVE_FILE_MB", 50) * 1024 * 1024,
    /** How often the scheduler checks whether an automatic Drive sync is due. */
    driveSchedulerMs: num("DRIVE_SCHEDULER_SECONDS", 15) * 1000,
    google: googleEndpoints(production),
    secrets: {
      biometricKey: process.env.BIOMETRIC_KEY || "",
      biometricKeyId: num("BIOMETRIC_KEY_ID", 1),
      sessionSecret: process.env.SESSION_SECRET || "",
      /** First super-administrator, created on start when no admin account exists (Phase 4). */
      adminEmail: process.env.ADMIN_EMAIL || "",
      adminPassword: process.env.ADMIN_PASSWORD || "",
      /** Encrypts the Google client secret and OAuth tokens. Separate from BIOMETRIC_KEY. */
      integrationKey: process.env.INTEGRATION_KEY || "",
      integrationKeyId: num("INTEGRATION_KEY_ID", 1)
    }
  };
}

/**
 * Google's real OAuth and Drive endpoints. GOOGLE_ENDPOINTS_OVERRIDE points every endpoint at a local
 * stand-in for automated tests and is refused in production, so a production server can only ever talk to Google.
 */
function googleEndpoints(production: boolean) {
  const override = process.env.GOOGLE_ENDPOINTS_OVERRIDE || "";
  if (override && production) throw new Error("GOOGLE_ENDPOINTS_OVERRIDE is for local tests only and cannot be used in production.");
  const base = override.replace(/\/$/, "");
  return {
    overridden: !!base,
    authUrl: base ? `${base}/o/oauth2/v2/auth` : "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: base ? `${base}/token` : "https://oauth2.googleapis.com/token",
    revokeUrl: base ? `${base}/revoke` : "https://oauth2.googleapis.com/revoke",
    driveApi: base ? `${base}/drive/v3` : "https://www.googleapis.com/drive/v3"
  };
}

export type Config = ReturnType<typeof loadConfig>;
