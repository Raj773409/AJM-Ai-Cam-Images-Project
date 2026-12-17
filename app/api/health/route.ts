import { getApp } from "@/lib/server/app";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/health: for the host's health check. 200 when the database answers; no details are exposed. */
export async function GET() {
  try {
    const app = await getApp();
    await app.db.query("select 1");
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[health] failed:", (e as Error).message);
    return Response.json({ ok: false }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
