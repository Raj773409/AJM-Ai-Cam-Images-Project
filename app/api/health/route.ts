import { getApp } from "@/lib/server/app";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Turns a startup failure into a short, non-secret code so a misconfigured deploy can be diagnosed from
 * the browser (the full message is in the server log).
 */
function reason(e: unknown): string {
  const err = e as { message?: string; code?: string };
  const m = err.message || "";
  if (/DATABASE_URL is not set/.test(m)) return "database_not_configured: set DATABASE_URL, or DB_HOST + DB_PASSWORD";
  if (/must be set in production/.test(m)) return "secrets_missing: set BIOMETRIC_KEY, SESSION_SECRET and ADMIN_PASSWORD";
  if (/BIOMETRIC_KEY must be 32 bytes|INTEGRATION_KEY must be 32 bytes/.test(m)) return "bad_key: BIOMETRIC_KEY / INTEGRATION_KEY must be 32 random bytes in base64";
  if (/DATABASE_URL must start with mysql/.test(m)) return "database_url_not_mysql: DATABASE_URL must start with mysql://";
  if (/DB_SSL must be/.test(m)) return "bad_db_ssl: DB_SSL must be verify, require or off";
  if (err.code === "ENOTFOUND" || err.code === "EAI_AGAIN") return "database_host_not_found";
  if (err.code === "ECONNREFUSED" || err.code === "ETIMEDOUT" || err.code === "ECONNRESET") return "database_unreachable";
  if (err.code === "ER_ACCESS_DENIED_ERROR") return "database_access_denied: wrong database user or password";
  if (err.code === "ER_BAD_DB_ERROR") return "database_missing: the database named in the URL does not exist";
  if (/certificate|self[- ]signed|SSL|TLS/i.test(m)) return "database_tls: try DB_SSL=require";
  return "startup_failed: see the server log";
}

/** GET /api/health: for the host's health check. 200 when the database answers. */
export async function GET() {
  try {
    const app = await getApp();
    await app.db.query("select 1");
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[health] failed:", (e as Error).message);
    return Response.json({ ok: false, reason: reason(e) }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
