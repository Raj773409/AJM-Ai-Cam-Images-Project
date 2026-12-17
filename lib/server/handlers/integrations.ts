import type { App } from "../app";
import { isAdmin, requireAdmin } from "../auth";
import { HttpError, json, readJson, sameOrigin, uuidParam } from "../http";
import { DRIVE_SCOPES, GoogleError } from "../google/client";
import {
  CALLBACK_PATH, clearCredentials, disconnect, finishConnect, liveConnection, maskedCredentials, refreshConnection, saveCredentials, startConnect, testConnection, testCredentials
} from "../drive/connection";
import { addMapping, autoMap, browse, createStructure, inspectFolder, listMappings, removeMapping, selectRoot, updateMapping } from "../drive/folders";
import { enqueueImport, enqueueSync } from "../drive/sync";
import { getSettings, saveSettings } from "../drive/settings";
import { enqueueIndex } from "../indexer";

/**
 * Admin → Integrations → Google Drive. Every route needs the admin session; state changes also need a
 * same-origin request. Responses never contain the client secret, tokens or the PKCE verifier.
 */

async function audit(app: App, action: string, target: string | null, detail: Record<string, unknown> = {}) {
  await app.db.query("insert into audit_log (actor, action, target, detail) values ('admin', $1, $2, $3)", [action, target, JSON.stringify(detail)]);
}

const STATUS_FOR: Partial<Record<GoogleError["code"], number>> = {
  not_configured: 400, authorization_required: 409, revoked: 409, invalid_grant: 400, insufficient_scope: 403, api_disabled: 424,
  not_found: 404, quota: 429, rate_limited: 429, network: 502, server: 502, bad_response: 502, invalid_client_id: 400, invalid_client_secret: 400,
  redirect_uri_mismatch: 400, unauthorized_client: 400, too_large: 413
};
const asHttp = (e: unknown) => (e instanceof GoogleError ? new HttpError(STATUS_FOR[e.code] ?? 400, e.code, e.message) : e);

/** The public origin the browser used (behind a proxy too), for the suggested redirect URI. */
export function publicOrigin(req: Request) {
  const url = new URL(req.url);
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || url.host;
  const proto = req.headers.get("x-forwarded-proto") || url.protocol.replace(":", "");
  return `${proto.split(",")[0].trim()}://${host.split(",")[0].trim()}`;
}

async function status(app: App, req: Request) {
  const [creds, conn, settings] = await Promise.all([maskedCredentials(app), liveConnection(app), getSettings(app.db)]);
  const suggested = `${publicOrigin(req)}${CALLBACK_PATH}`;
  const [stats] = await app.db.query<Record<string, number>>(
    `select
       count(case when d.status <> 'removed' then 1 end) as total,
       count(case when d.status = 'imported' then 1 end) as imported,
       count(case when d.status in ('queued', 'downloading', 'processing') then 1 end) as pending,
       count(case when d.status in ('failed', 'invalid') then 1 end) as failed,
       count(case when d.status in ('unsupported', 'too_large') then 1 end) as unsupported,
       count(case when d.status = 'duplicate' then 1 end) as duplicates,
       count(case when d.status = 'removed' then 1 end) as removed
     from drive_files d join drive_connections c on c.id = d.connection_id and c.status <> 'disconnected'`
  );
  const [photos] = await app.db.query<Record<string, number>>(
    `select count(*) as photos,
       count(case when status in ('indexed', 'no_faces') then 1 end) as indexed,
       count(case when status in ('pending', 'processing') then 1 end) as awaiting_index,
       count(case when published then 1 end) as published,
       coalesce(sum(face_count), 0) as faces
     from photos where source = 'drive'`
  );
  const [folders] = await app.db.query<{ n: number }>("select count(*) as n from drive_folders f join drive_connections c on c.id = f.connection_id and c.status <> 'disconnected' where f.enabled");
  const [last] = await app.db.query("select id, mode, `trigger`, status, files_seen, files_new, files_updated, files_removed, files_skipped, api_calls, error, started_at, finished_at, duration_ms from drive_sync_jobs order by started_at desc limit 1");
  const [lastOk] = await app.db.query<{ finished_at: Date }>("select finished_at from drive_sync_jobs where status = 'done' order by finished_at desc limit 1");
  const [queue] = await app.db.query<Record<string, number>>("select count(case when status = 'queued' and type = 'drive_import' then 1 end) as imports_queued, count(case when status = 'running' and lane = 'io' then 1 end) as running, count(case when type = 'drive_sync' and status in ('queued', 'running') then 1 end) as syncing, count(case when status = 'failed' and lane = 'io' then 1 end) as dead from jobs");
  return json({
    configured: !!creds,
    credentials: creds,
    suggestedRedirectUri: suggested,
    redirectMatches: creds ? creds.redirectUri === suggested : null,
    testEndpoints: app.cfg.google.overridden,
    connection: conn && {
      status: conn.status, email: conn.account_email, name: conn.account_name, scopes: conn.scopes, connectedAt: conn.connected_at, lastCheckedAt: conn.last_checked_at, lastError: conn.last_error,
      root: conn.root_folder_id ? { id: conn.root_folder_id, name: conn.root_folder_name } : null,
      canCreateFolders: conn.scopes.includes(DRIVE_SCOPES.file)
    },
    stats: { ...stats, ...photos, albums: folders.n },
    lastSync: last ?? null,
    lastSuccessfulSync: lastOk?.finished_at ?? null,
    queue,
    settings
  });
}

async function monitor(app: App) {
  const [runs, recent, failed, stages] = await Promise.all([
    app.db.query("select id, mode, `trigger`, status, files_seen, files_new, files_updated, files_removed, files_skipped, api_calls, error, started_at, finished_at, duration_ms from drive_sync_jobs order by started_at desc limit 20"),
    app.db.query(
      `select d.id, d.name, d.status, d.stage, d.error, d.updated_at, d.imported_at, d.photo_id, d.size, p.status as index_status, p.face_count, p.published, f.name as folder
       from drive_files d left join photos p on p.id = d.photo_id left join drive_folders f on f.id = d.folder_id order by d.updated_at desc limit 40`
    ),
    app.db.query("select d.id, d.name, d.status, d.error, d.attempts, d.updated_at, f.name as folder from drive_files d left join drive_folders f on f.id = d.folder_id where d.status in ('failed', 'invalid', 'unsupported', 'too_large') order by d.updated_at desc limit 100"),
    app.db.query<Record<string, number>>(
      `select count(case when d.status <> 'removed' then 1 end) as discovered,
         count(case when d.status in ('downloading', 'processing') or d.status = 'imported' then 1 end) as downloaded,
         count(case when d.status = 'imported' then 1 end) as processed,
         count(case when p.status in ('indexed', 'no_faces') then 1 end) as indexed,
         count(case when p.published and d.status = 'imported' then 1 end) as published,
         count(case when d.status in ('queued', 'downloading', 'processing') then 1 end) as in_flight,
         count(case when d.status in ('imported', 'duplicate', 'unsupported', 'too_large', 'invalid', 'failed') then 1 end) as settled
       from drive_files d left join photos p on p.id = d.photo_id`
    )
  ]);
  const active = await app.db.query("select type, stage, count(*) as n from jobs where status in ('queued', 'running') and (lane = 'io' or type = 'index_photo') group by type, stage order by type");
  return json({ runs, recent, failed, pipeline: stages[0], active, workers: { activeImports: app.worker.activeImports } });
}

async function logs(app: App, req: Request) {
  const url = new URL(req.url);
  const level = url.searchParams.get("level");
  const limit = Math.min(1000, Math.max(20, Number(url.searchParams.get("limit")) || 300));
  const before = Number(url.searchParams.get("before")) || 0;
  const params: unknown[] = [];
  const where: string[] = [];
  if (level && ["info", "warn", "error"].includes(level)) { params.push(level); where.push(`level = $${params.length}`); }
  if (before > 0) { params.push(before); where.push(`id < $${params.length}`); }
  const [sync, auditRows] = await Promise.all([
    app.db.query(`select id, level, event, message, drive_file_id, photo_id, sync_job_id, created_at from photo_sync_logs ${where.length ? `where ${where.join(" and ")}` : ""} order by id desc limit ${limit}`, params),
    app.db.query("select id, action, target, detail, created_at from audit_log where action like 'integration.%' or action like 'drive.%' order by created_at desc limit 100")
  ]);
  return json({ sync, audit: auditRows });
}

/** GET /api/admin/integrations/google/callback: Google sends the browser back here after consent. */
async function callback(app: App, req: Request) {
  const url = new URL(req.url);
  const back = (q: Record<string, string>) => new Response(null, { status: 303, headers: { Location: `/admin?${new URLSearchParams({ view: "drive", ...q })}`, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
  if (!isAdmin(app, req)) return back({ drive_error: "admin_required" });
  const error = url.searchParams.get("error");
  const state = url.searchParams.get("state") || "";
  const code = url.searchParams.get("code") || "";
  if (error) {
    await audit(app, "integration.connect.failed", null, { error: error.slice(0, 60) });
    return back({ drive_error: error === "access_denied" ? "access_denied" : "google_error" });
  }
  if (!state || !code) return back({ drive_error: "invalid_grant" });
  try {
    const r = await finishConnect(app, state, code);
    await audit(app, "integration.connected", r.id, { email: r.email, scopes: r.scopes });
    await enqueueSync(app, "changes", "initial");
    return back({ drive: "connected" });
  } catch (e) {
    const code2 = e instanceof GoogleError ? e.code : "server_error";
    await audit(app, "integration.connect.failed", null, { error: code2 });
    if (!(e instanceof GoogleError)) console.error("[drive] connect failed", (e as Error).message);
    return back({ drive_error: code2 });
  }
}

/** Dispatcher for /api/admin/integrations/google/[...path]. */
export async function google(app: App, req: Request, p: { path?: string }) {
  const path = (p.path || "").replace(/\/+$/, "");
  const m = req.method;
  if (path === "callback" && m === "GET") return callback(app, req);
  requireAdmin(app, req);
  if (m !== "GET") sameOrigin(req);
  try {
    const seg = path.split("/");
    switch (`${m} ${seg[0]}${seg[1] && seg[0] !== "mappings" ? `/${seg[1]}` : ""}`) {
      case "GET ": return await status(app, req);

      case "PUT credentials": {
        const r = await saveCredentials(app, await readJson(req));
        await audit(app, "integration.credentials.save", "google", r);
        return json({ ok: true, ...r, credentials: await maskedCredentials(app) });
      }
      case "DELETE credentials": {
        await clearCredentials(app);
        await audit(app, "integration.credentials.clear", "google");
        return json({ ok: true });
      }
      case "POST credentials/test": {
        const r = await testCredentials(app);
        await audit(app, "integration.credentials.test", "google", { ok: r.ok, code: r.code });
        return json(r);
      }

      case "POST connect": {
        const body = await readJson<{ allowFolderCreation?: boolean }>(req).catch(() => ({} as { allowFolderCreation?: boolean }));
        const url = await startConnect(app, { allowFolderCreation: body.allowFolderCreation === true });
        await audit(app, "integration.connect.start", "google", { folderCreation: body.allowFolderCreation === true });
        return json({ url });
      }
      case "POST disconnect": {
        const r = await disconnect(app);
        await audit(app, "integration.disconnect", "google", r);
        return json({ ok: true, ...r });
      }
      case "POST test": {
        const r = await testConnection(app, `${publicOrigin(req)}${CALLBACK_PATH}`);
        await audit(app, "integration.test", "google", { ok: r.ok, failed: r.checks.filter((c) => c.ok === false).map((c) => c.code) });
        return json(r);
      }
      case "POST refresh": {
        const r = await refreshConnection(app);
        await audit(app, "integration.refresh", "google");
        return json(r);
      }

      case "GET folders": {
        const u = new URL(req.url);
        return json(await browse(app, { parent: u.searchParams.get("parent"), q: u.searchParams.get("q"), pageToken: u.searchParams.get("pageToken") }));
      }
      case "GET folders/inspect": return json(await inspectFolder(app, new URL(req.url).searchParams.get("id") || ""));
      case "PUT root": {
        const { folderId } = await readJson<{ folderId?: string }>(req);
        const r = await selectRoot(app, folderId || "");
        await audit(app, "drive.root.select", r.id, { name: r.name });
        return json(r);
      }

      case "GET mappings": return json({ mappings: await listMappings(app) });
      case "POST mappings": {
        if (seg[1] === "auto") {
          const r = await autoMap(app);
          await audit(app, "drive.mapping.auto", null, { created: r.created.length });
          return json(r);
        }
        const r = await addMapping(app, await readJson(req));
        await audit(app, "drive.mapping.add", r.id, { name: r.name, albumId: r.albumId });
        return json(r, { status: 201 });
      }
      case "PATCH mappings": {
        const body = await readJson<Record<string, unknown>>(req);
        await updateMapping(app, seg[1], body);
        await audit(app, "drive.mapping.update", seg[1], body);
        return json({ ok: true });
      }
      case "DELETE mappings": {
        const del = new URL(req.url).searchParams.get("deletePhotos") === "1";
        const r = await removeMapping(app, seg[1], del);
        await audit(app, "drive.mapping.remove", seg[1], r);
        return json(r);
      }
      case "POST structure": {
        const { title } = await readJson<{ title?: string }>(req);
        const r = await createStructure(app, title || "");
        await audit(app, "drive.structure.create", r.eventFolderId, { title });
        return json(r, { status: 201 });
      }

      case "GET sync": return await monitor(app);
      case "POST sync": {
        const { mode } = await readJson<{ mode?: string }>(req).catch(() => ({ mode: "changes" }));
        const conn = await liveConnection(app);
        if (!conn || conn.status !== "connected") throw new HttpError(409, "authorization_required", "Connect Google Drive first.");
        const r = await enqueueSync(app, mode === "full" ? "full" : "changes", "manual");
        await audit(app, "drive.sync.manual", null, { mode, queued: r.queued });
        return json({ ...r, message: r.queued ? "Synchronization started." : "A synchronization is already running." }, { status: r.queued ? 202 : 200 });
      }
      case "POST files/retry": {
        const { id } = await readJson<{ id?: string }>(req).catch(() => ({ id: undefined }));
        const rows = await app.db.query<{ id: string }>(
          `select id from drive_files where status in ('failed', 'invalid') ${id ? "and id = $1" : ""}`,
          id ? [uuidParam(id, "file")] : []
        );
        if (rows.length) await app.db.run("update drive_files set status = 'queued', error = null, attempts = 0, updated_at = now() where id in ($1)", [rows.map((r) => r.id)]);
        const s = await getSettings(app.db);
        for (const r of rows) await enqueueImport(app, r.id, s, 2);
        app.worker.poke();
        await audit(app, "drive.files.retry", id ?? "all", { count: rows.length });
        return json({ retried: rows.length });
      }

      case "GET settings": return json(await getSettings(app.db, true));
      case "PUT settings": {
        const before = await getSettings(app.db, true);
        const body = await readJson<Record<string, unknown>>(req);
        const next = await saveSettings(app.db, body);
        // Face indexing switched back on: index the Drive photos that waited.
        if (!before.faceIndexing && next.faceIndexing) {
          const waiting = await app.db.query<{ id: string }>("select p.id from photos p join albums a on a.id = p.album_id where p.source = 'drive' and p.status = 'pending' and a.face_search");
          for (const w of waiting) await enqueueIndex(app, w.id);
        }
        app.worker.poke();
        await audit(app, "drive.settings.update", null, body);
        return json(next);
      }

      case "GET logs": return await logs(app, req);
    }
    throw new HttpError(404, "not_found", "Unknown integration endpoint.");
  } catch (e) {
    throw asHttp(e);
  }
}
