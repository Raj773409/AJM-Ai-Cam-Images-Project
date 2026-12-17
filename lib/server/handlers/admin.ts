import { randomUUID } from "node:crypto";
import type { App } from "../app";
import { dailySeries, daysAgo } from "../stats";
import { adminCookieValue, checkAdminPassword, COOKIE, isAdmin, requireAdmin } from "../auth";
import { clearCookie, cookie, HttpError, json, rateLimit, readJson, sameOrigin, uuidParam } from "../http";
import { deleteFaces, deletePhoto, ingestPhoto, reindex, setPublished, type DeleteScope } from "../photos";
import { bumpIndexVersion } from "../face-index";
import { deleteSearchSession, purgeExpired } from "../retention";
import { photo } from "./public";

async function audit(app: App, action: string, target: string | null, detail: Record<string, unknown> = {}) {
  await app.db.query("insert into audit_log (actor, action, target, detail) values ('admin', $1, $2, $3)", [action, target, JSON.stringify(detail)]);
}

/** POST /api/admin/session { password } */
export async function login(app: App, req: Request) {
  sameOrigin(req);
  rateLimit(app, req, "admin-login", 10);
  const { password } = await readJson<{ password?: string }>(req);
  if (typeof password !== "string" || !checkAdminPassword(app, password)) throw new HttpError(401, "bad_password", "That password is not right.");
  const c = adminCookieValue(app);
  await audit(app, "login", null);
  return json({ ok: true }, { headers: { "Set-Cookie": cookie(app, COOKIE.admin, c.value, c.maxAge) } });
}
export const sessionInfo = async (app: App, req: Request) => json({ admin: isAdmin(app, req) });
export const logout = async (app: App) => json({ ok: true }, { headers: { "Set-Cookie": clearCookie(app, COOKIE.admin) } });

const pct = (list: number[], p: number) => {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

/** GET /api/admin/overview: index, queue, search and download health. Contains no biometric data. */
export async function overview(app: App, req: Request) {
  requireAdmin(app, req);
  const { db, cfg } = app;
  const [photos, faces, jobs, failed, searches, recent, downloads, consent, daily] = await Promise.all([
    db.query<{ status: string; n: number }>("select status, count(*) as n from photos group by status"),
    db.query<{ n: number }>("select count(*) as n from bio_faces"),
    db.query<{ status: string; n: number }>("select status, count(*) as n from jobs where type = 'index_photo' group by status"),
    db.query("select j.id, j.type, j.payload->>'$.photoId' as photo_id, coalesce(p.original_name, d.name) as original_name, j.attempts, j.error, j.finished_at from jobs j left join photos p on p.id = j.payload->>'$.photoId' left join drive_files d on d.id = j.payload->>'$.fileId' where j.status = 'failed' order by j.finished_at desc limit 20"),
    db.query<{ status: string; n: number }>("select status, count(*) as n from search_sessions where created_at > now() - interval 7 day group by status"),
    db.query<{ id: string; status: string; result_count: number; possible_count: number; timings: Record<string, number>; created_at: Date; error_code: string | null; issues: string[] }>(
      "select id, status, result_count, possible_count, timings, created_at, error_code, issues from search_sessions order by created_at desc limit 200"
    ),
    db.query<{ kind: string; n: number; photos: number; bytes: string }>("select kind, count(*) as n, coalesce(sum(photo_count), 0) as photos, coalesce(sum(bytes), 0) as bytes from download_events where created_at > now() - interval 7 day group by kind"),
    db.query<{ n: number }>("select count(*) as n from consent_records where granted_at > now() - interval 7 day"),
    dailySeries(db, "select date_format(created_at, '%Y-%m-%d') as day, count(*) as n from search_sessions where created_at >= $1 group by day", [daysAgo(7)], daysAgo(7), new Date(), ["n"])
  ]);
  const [library, dlDaily, recentPhotos, drive, indexQueue] = await Promise.all([
    db.query<Record<string, number>>(
      `select (select count(*) from events) as events, (select count(*) from albums) as albums,
         count(*) as photos, count(case when source = 'drive' then 1 end) as drive, count(case when source = 'upload' then 1 end) as uploads,
         count(case when published then 1 end) as published, count(case when created_at > now() - interval 7 day then 1 end) as new7d from photos`
    ),
    dailySeries(db, "select date_format(created_at, '%Y-%m-%d') as day, count(*) as n, coalesce(sum(photo_count), 0) as photos from download_events where created_at >= $1 group by day", [daysAgo(7)], daysAgo(7), new Date(), ["n", "photos"]),
    db.query("select p.id, p.original_name, p.source, a.title as album from photos p join albums a on a.id = p.album_id order by p.created_at desc limit 6"),
    db.query("select c.status, c.account_email, c.root_folder_name, (select max(finished_at) from drive_sync_jobs where status = 'done') as last_sync from drive_connections c where c.status <> 'disconnected' limit 1"),
    db.query<{ stage: string | null; n: number }>("select stage, count(*) as n from jobs where type = 'index_photo' and status in ('queued', 'running') group by stage")
  ]);
  const totals = recent.filter((s) => s.timings?.total).map((s) => s.timings.total);
  const finished = recent.filter((s) => ["completed", "no_match", "no_face", "rejected", "failed"].includes(s.status) || s.result_count > 0);
  const by = (rows: { status: string; n: number }[]) => Object.fromEntries(rows.map((r) => [r.status, r.n]));
  return json({
    photos: by(photos),
    faces: faces[0].n,
    queue: { ...by(jobs), searchesWaiting: app.worker.pendingSearches },
    failedJobs: failed,
    searches: {
      last7Days: by(searches),
      daily,
      latencyMs: { p50: pct(totals, 50), p95: pct(totals, 95), samples: totals.length },
      avgMatches: finished.length ? Math.round((finished.reduce((s, x) => s + x.result_count, 0) / finished.length) * 10) / 10 : null,
      recent: recent.slice(0, 15).map((s) => ({ id: s.id, status: s.status, matches: s.result_count, possible: s.possible_count, ms: s.timings?.total ?? null, at: s.created_at, issues: s.issues, error: s.error_code }))
    },
    downloads: downloads.map((d) => ({ ...d, bytes: Number(d.bytes) })),
    downloadsDaily: dlDaily,
    library: library[0],
    recentPhotos,
    drive: drive[0] ?? null,
    indexQueue: indexQueue.reduce((s, r) => s + r.n, 0),
    consents7d: consent[0].n,
    settings: { mode: cfg.faceIndexMode, thresholds: cfg.thresholds, minIndexFace: cfg.minIndexFace, searchRetentionHours: cfg.searchRetentionHours, faceRetentionDays: cfg.faceRetentionDays, rateLimit: cfg.rateLimit, policyVersion: cfg.policyVersion, model: "YuNet 2023mar + SFace 2021dec" }
  });
}

/** GET /api/admin/events: events and albums with photo/face counts. */
export async function events(app: App, req: Request) {
  requireAdmin(app, req);
  const events = await app.db.query<{ id: string; title: string; event_date: string | null }>("select e.id, e.title, e.event_date from events e order by e.event_date is null, e.event_date desc");
  const albums = await app.db.query<{ id: string; event_id: string; title: string; visibility: string; faceSearch: boolean; photos: number; indexed: number; faces: number }>(
    `select a.id, a.event_id, a.title, a.visibility, a.face_search as faceSearch,
       (select count(*) from photos p where p.album_id = a.id) as photos,
       (select count(*) from photos p where p.album_id = a.id and p.status in ('indexed', 'no_faces')) as indexed,
       (select count(*) from bio_faces f join photos p on p.id = f.photo_id where p.album_id = a.id) as faces
     from albums a order by a.sort`
  );
  const rows = events.map((e) => ({ ...e, albums: albums.filter((a) => a.event_id === e.id).map(({ event_id: _e, ...a }) => a) }));
  return json({ events: rows });
}

/** POST /api/admin/events { title, date } or { eventId, album: { title, visibility, faceSearch } } */
export async function createEventOrAlbum(app: App, req: Request) {
  sameOrigin(req);
  requireAdmin(app, req);
  const body = await readJson<{ title?: string; date?: string; eventId?: string; album?: { title?: string; visibility?: string; faceSearch?: boolean } }>(req);
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "untitled";
  if (body.album) {
    const eventId = uuidParam(body.eventId, "event");
    const title = (body.album.title || "").trim();
    if (!title) throw new HttpError(400, "title_required", "Give the album a title.");
    const visibility = body.album.visibility ?? "match_only";
    if (!["public", "match_only", "hidden"].includes(visibility)) throw new HttpError(400, "bad_visibility", "Unknown visibility.");
    const [ev] = await app.db.query("select id from events where id = $1", [eventId]);
    if (!ev) throw new HttpError(404, "not_found", "Unknown event.");
    const row = { id: randomUUID() };
    const [{ next }] = await app.db.query<{ next: number }>("select coalesce(max(sort), 0) + 1 as next from albums where event_id = $1", [eventId]);
    await app.db.run("insert into albums (id, event_id, slug, title, visibility, face_search, sort) values ($1, $2, $3, $4, $5, $6, $7)", [row.id, eventId, `${slug(title)}-${Date.now().toString(36)}`, title, visibility, body.album.faceSearch !== false, next]);
    await audit(app, "album.create", row.id, { title, visibility });
    return json(row, { status: 201 });
  }
  const title = (body.title || "").trim();
  if (!title) throw new HttpError(400, "title_required", "Give the event a title.");
  const row = { id: randomUUID() };
  await app.db.run("insert into events (id, slug, title, event_date) values ($1, $2, $3, $4)", [row.id, `${slug(title)}-${Date.now().toString(36)}`, title, body.date || null]);
  await audit(app, "event.create", row.id, { title });
  return json(row, { status: 201 });
}

/** PATCH /api/admin/events { albumId, visibility?, faceSearch? } */
export async function updateAlbum(app: App, req: Request) {
  sameOrigin(req);
  requireAdmin(app, req);
  const body = await readJson<{ albumId?: string; visibility?: string; faceSearch?: boolean }>(req);
  const id = uuidParam(body.albumId, "album");
  if (body.visibility && !["public", "match_only", "hidden"].includes(body.visibility)) throw new HttpError(400, "bad_visibility", "Unknown visibility.");
  await app.db.query("update albums set visibility = coalesce($2, visibility), face_search = coalesce($3, face_search) where id = $1", [id, body.visibility ?? null, typeof body.faceSearch === "boolean" ? body.faceSearch : null]);
  await bumpIndexVersion(app.db);
  await audit(app, "album.update", id, body);
  return json({ ok: true });
}

const PHOTO_STATUSES = ["pending", "processing", "indexed", "no_faces", "failed", "excluded"];

/** GET /api/admin/photos?q=&event=&album=&status=&source=&published=&page= (photo management grid) */
export async function listPhotos(app: App, req: Request) {
  requireAdmin(app, req);
  const url = new URL(req.url);
  const params: unknown[] = [];
  const where: string[] = [];
  const s = (k: string) => url.searchParams.get(k);
  if (s("album")) { params.push(uuidParam(s("album"), "album")); where.push(`p.album_id = $${params.length}`); }
  if (s("event")) { params.push(uuidParam(s("event"), "event")); where.push(`a.event_id = $${params.length}`); }
  if (s("status")) {
    if (!PHOTO_STATUSES.includes(s("status")!)) throw new HttpError(400, "bad_status", "Unknown status.");
    params.push(s("status")); where.push(`p.status = $${params.length}`);
  }
  if (s("source") === "drive" || s("source") === "upload" || s("source") === "mobile") { params.push(s("source")); where.push(`p.source = $${params.length}`); }
  if (s("published") === "1") where.push("p.published");
  if (s("published") === "0") where.push("not p.published");
  const q = (s("q") || "").trim().slice(0, 100);
  if (q) { params.push(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`); where.push(`(p.original_name like $${params.length} or p.caption like $${params.length})`); }
  const page = Math.max(0, Number(s("page")) || 0);
  const size = Math.min(96, Math.max(12, Number(s("size")) || 48));
  const filter = where.length ? `where ${where.join(" and ")}` : "";
  const [{ n }] = await app.db.query<{ n: number }>(`select count(*) as n from photos p join albums a on a.id = p.album_id ${filter}`, params);
  const rows = await app.db.query(
    `select p.id, p.original_name, p.status, p.face_count, p.error, p.width, p.height, p.source, p.published, p.archived_at, p.mime_type, p.original_bytes, p.taken_at,
       a.title as album, a.id as album_id, e.title as event, p.created_at, p.indexed_at,
       (select d.status from drive_files d where d.photo_id = p.id limit 1) as drive_status
     from photos p join albums a on a.id = p.album_id join events e on e.id = a.event_id ${filter} order by p.created_at desc, p.id limit ${size + 1} offset ${page * size}`,
    params
  );
  return json({ photos: rows.slice(0, size), more: rows.length > size, total: n, page, size });
}

/** PATCH /api/admin/photos { ids, action: publish | unpublish | archive | restore | reindex | exclude | delete } (bulk) */
export async function bulkPhotos(app: App, req: Request) {
  sameOrigin(req);
  requireAdmin(app, req);
  const { ids, action, confirm } = await readJson<{ ids?: unknown; action?: string; confirm?: boolean }>(req);
  if (!Array.isArray(ids) || !ids.length || ids.length > 500) throw new HttpError(400, "bad_ids", "Choose between 1 and 500 photos.");
  const list = [...new Set(ids.map((i) => uuidParam(String(i), "photo")))];
  let changed = 0;
  switch (action) {
    case "publish": changed = await setPublished(app, list, true); break;
    case "unpublish": changed = await setPublished(app, list, false); break;
    case "archive": changed = await setPublished(app, list, false, true); break;
    case "restore": changed = await setPublished(app, list, true); break;
    case "reindex": changed = await reindex(app, list); break;
    case "exclude": for (const id of list) changed += (await deleteFaces(app, "photo", id)).photos; break;
    case "delete":
      if (confirm !== true) throw new HttpError(400, "confirm_required", "Confirm the deletion first.");
      for (const id of list) { await deletePhoto(app, id); changed++; }
      break;
    default: throw new HttpError(400, "bad_action", "Unknown action.");
  }
  await audit(app, `photos.${action}`, null, { count: changed, ids: list.slice(0, 50) });
  return json({ changed });
}

/** POST /api/admin/photos (multipart: albumId, files[]) */
export async function uploadPhotos(app: App, req: Request) {
  sameOrigin(req);
  requireAdmin(app, req);
  const form = await req.formData();
  const albumId = uuidParam(String(form.get("albumId") || ""), "album");
  const [album] = await app.db.query("select id from albums where id = $1", [albumId]);
  if (!album) throw new HttpError(404, "not_found", "Unknown album.");
  const files = form.getAll("files").filter((f): f is File => f instanceof Blob);
  if (!files.length) throw new HttpError(400, "no_files", "Choose at least one photo.");
  const results = [];
  for (const f of files) {
    if (f.size > app.cfg.maxUploadBytes) { results.push({ name: f.name, status: "invalid", error: "File is too large" }); continue; }
    results.push(await ingestPhoto(app, albumId, f.name || "photo", Buffer.from(await f.arrayBuffer())));
  }
  await audit(app, "photos.upload", albumId, { count: files.length });
  return json({ results }, { status: 201 });
}

/** POST /api/admin/photos/:id { action: reindex | exclude } and DELETE /api/admin/photos/:id */
export async function photoAction(app: App, req: Request, p: { id?: string }) {
  sameOrigin(req);
  requireAdmin(app, req);
  const id = uuidParam(p.id, "photo");
  if (req.method === "DELETE") {
    await deletePhoto(app, id);
    await audit(app, "photo.delete", id);
    return json({ ok: true });
  }
  const { action } = await readJson<{ action?: string }>(req);
  if (action === "reindex") await reindex(app, [id]);
  else if (action === "exclude") await deleteFaces(app, "photo", id);
  else if (action === "publish" || action === "restore") await setPublished(app, [id], true);
  else if (action === "unpublish") await setPublished(app, [id], false);
  else if (action === "archive") await setPublished(app, [id], false, true);
  else throw new HttpError(400, "bad_action", "Unknown action.");
  await audit(app, `photo.${action}`, id);
  return json({ ok: true });
}

/** Admin view of any photo (including hidden and match-only albums). */
export async function adminPhoto(app: App, req: Request, p: { id?: string; variant?: string }) {
  requireAdmin(app, req);
  return photo(app, req, p, true);
}

/** POST /api/admin/jobs { action: retry, id? } re-queues one failed job or all of them. */
export async function jobs(app: App, req: Request) {
  sameOrigin(req);
  requireAdmin(app, req);
  const { action, id } = await readJson<{ action?: string; id?: number }>(req);
  if (action !== "retry") throw new HttpError(400, "bad_action", "Unknown action.");
  const failed = await app.db.query<{ id: number; photo_id: string | null; file_id: string | null }>(
    `select id, payload->>'$.photoId' as photo_id, payload->>'$.fileId' as file_id from jobs where status = 'failed' ${id ? "and id = $1" : ""}`,
    id ? [id] : []
  );
  const rows: typeof failed = [];
  for (const j of failed) {
    try {
      await app.db.run("update jobs set status = 'queued', attempts = 0, error = null, run_after = now(), finished_at = null where id = $1 and status = 'failed'", [j.id]);
      rows.push(j);
    } catch (e) {
      // The same work is already queued again (jobs_dedupe_uq): that job covers it.
      if ((e as { errno?: number }).errno !== 1062) throw e;
    }
  }
  const photoIds = rows.map((r) => r.photo_id).filter((x): x is string => !!x);
  if (photoIds.length) await app.db.query("update photos set status = 'pending', error = null where id in ($1) and status = 'failed'", [photoIds]);
  const fileIds = rows.map((r) => r.file_id).filter((x): x is string => !!x);
  if (fileIds.length) await app.db.query("update drive_files set status = 'queued', error = null where id in ($1) and status = 'failed'", [fileIds]);
  app.worker.poke();
  await audit(app, "jobs.retry", id ? String(id) : "all", { count: rows.length });
  return json({ retried: rows.length });
}

/** POST /api/admin/biometric: delete face data or searches. */
export async function biometric(app: App, req: Request) {
  sameOrigin(req);
  requireAdmin(app, req);
  const body = await readJson<{ action?: string; scope?: DeleteScope; id?: string; confirm?: string }>(req);
  if (body.action === "delete_faces") {
    const scope = body.scope;
    if (!scope || !["photo", "album", "event", "all"].includes(scope)) throw new HttpError(400, "bad_scope", "Unknown scope.");
    if (scope === "all" && body.confirm !== "DELETE ALL FACE DATA") throw new HttpError(400, "confirm_required", "Type DELETE ALL FACE DATA to confirm.");
    const r = await deleteFaces(app, scope, scope === "all" ? undefined : uuidParam(body.id, scope));
    await audit(app, "biometric.delete_faces", body.id ?? "all", { scope, ...r });
    return json(r);
  }
  if (body.action === "reindex_excluded") {
    const rows = await app.db.query<{ id: string }>("select id from photos where status in ('excluded', 'failed')");
    const n = await reindex(app, rows.map((r) => r.id));
    await audit(app, "biometric.reindex_excluded", null, { count: n });
    return json({ queued: n });
  }
  if (body.action === "delete_search") {
    const id = uuidParam(body.id, "search");
    await deleteSearchSession(app.db, id);
    await audit(app, "biometric.delete_search", id);
    return json({ ok: true });
  }
  if (body.action === "purge_searches") {
    const rows = await app.db.query<{ id: string }>("select id from search_sessions where deleted_at is null");
    for (const r of rows) await deleteSearchSession(app.db, r.id);
    await audit(app, "biometric.purge_searches", null, { count: rows.length });
    return json({ deleted: rows.length });
  }
  if (body.action === "run_retention") {
    const r = await purgeExpired(app);
    await audit(app, "biometric.run_retention", null, r);
    return json(r);
  }
  throw new HttpError(400, "bad_action", "Unknown action.");
}
