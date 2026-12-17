import { randomUUID } from "node:crypto";
import type { App } from "../app";
import { clearCookie, cookie, HttpError, ipHash, json, rateLimit, readJson, sameOrigin, uuidParam } from "../http";
import { COOKIE, requireConsent, requireSearchSession, searchSessionFromCookie, tokenHash } from "../auth";
import { hmac, newToken } from "../crypto";
import { hasVariant, readVariant, VARIANTS, variantPath, variantSize, type Variant } from "../storage";
import { deleteSearchSession } from "../retention";
import { zipSize, zipStream, type ZipEntry } from "../zip";

const PAGE = 24;
const photoUrls = (id: string) => ({ thumb: `/api/photos/${id}/thumb`, preview: `/api/photos/${id}/preview`, full: `/api/photos/${id}/full` });

/** GET /api/events: events with their browsable albums. Match-only albums are listed by count only. */
export async function listEvents(app: App) {
  const events = await app.db.query<{ id: string; slug: string; title: string; event_date: string | null; description: string }>(
    "select e.id, e.slug, e.title, e.event_date, e.description from events e order by e.event_date is null, e.event_date desc"
  );
  const albums = await app.db.query<{ id: string; event_id: string; title: string; visibility: string; photos: number }>(
    `select a.id, a.event_id, a.title, a.visibility, (select count(*) from photos p where p.album_id = a.id and p.status <> 'failed' and p.published) as photos
     from albums a where a.visibility <> 'hidden' order by a.sort`
  );
  const rows = events.map((e) => ({ ...e, albums: albums.filter((a) => a.event_id === e.id).map(({ id, title, visibility, photos }) => ({ id, title, visibility, photos })) }));
  return json({
    events: rows.map((e) => ({
      ...e,
      albums: e.albums.filter((a) => a.visibility === "public" && Number(a.photos) > 0).map(({ id, title, photos }) => ({ id, title, photos })),
      privatePhotos: e.albums.filter((a) => a.visibility === "match_only").reduce((s, a) => s + Number(a.photos), 0)
    }))
  }, { headers: { "Cache-Control": "public, max-age=60" } });
}

/** GET /api/gallery?event=&album=&cursor=: manual browsing of published photos in public albums, no face recognition involved. */
export async function gallery(app: App, req: Request) {
  const url = new URL(req.url);
  const album = url.searchParams.get("album");
  const event = url.searchParams.get("event");
  const cursor = url.searchParams.get("cursor");
  const limit = Math.min(60, Math.max(1, Number(url.searchParams.get("limit")) || PAGE));
  const params: unknown[] = [limit + 1];
  let where = "a.visibility = 'public' and p.status <> 'failed' and p.published";
  if (album) { params.push(uuidParam(album, "album")); where += ` and a.id = $${params.length}`; }
  if (event) { params.push(uuidParam(event, "event")); where += ` and a.event_id = $${params.length}`; }
  if (cursor) {
    const [ts, id] = Buffer.from(cursor, "base64url").toString().split("|");
    const at = new Date(ts);
    if (Number.isNaN(at.getTime())) throw new HttpError(400, "bad_cursor", "Invalid cursor.");
    params.push(at, uuidParam(id, "cursor"));
    where += ` and (p.created_at, p.id) > ($${params.length - 1}, $${params.length})`;
  }
  const rows = await app.db.query<{ id: string; width: number; height: number; caption: string; album: string; album_id: string; created_at: Date }>(
    `select p.id, p.width, p.height, p.caption, a.title as album, a.id as album_id, p.created_at from photos p join albums a on a.id = p.album_id where ${where} order by p.created_at, p.id limit $1`,
    params
  );
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return json({
    photos: page.map((p) => ({ id: p.id, width: p.width, height: p.height, caption: p.caption, album: p.album, albumId: p.album_id, urls: photoUrls(p.id) })),
    nextCursor: more && last ? Buffer.from(`${new Date(last.created_at).toISOString()}|${last.id}`).toString("base64url") : null
  });
}

/** POST /api/consent { agree, ageConfirmed }: records explicit consent and gives the browser a short-lived token. */
export async function grantConsent(app: App, req: Request) {
  sameOrigin(req);
  rateLimit(app, req, "consent", app.cfg.rateLimit.consentPerWindow);
  const body = await readJson<{ agree?: unknown; ageConfirmed?: unknown; policyVersion?: unknown }>(req);
  if (body.agree !== true) throw new HttpError(400, "consent_required", "Consent must be given explicitly.");
  if (body.ageConfirmed !== true) throw new HttpError(403, "age_required", "Face search is only for people aged 18 or over. You can still browse the gallery.");
  if (body.policyVersion !== app.cfg.policyVersion) throw new HttpError(409, "policy_changed", "Our privacy notice has changed. Please reload the page and read it again.");
  const token = newToken();
  const row = { id: randomUUID() };
  await app.db.run(
    "insert into consent_records (id, token_hash, policy_version, age_confirmed, ip_hash) values ($1, $2, $3, true, $4)",
    [row.id, tokenHash(app, token), app.cfg.policyVersion, ipHash(app, req)]
  );
  return json({ ok: true, expiresInMinutes: app.cfg.consentWindowMinutes }, { status: 201, headers: { "Set-Cookie": cookie(app, COOKIE.consent, `${row.id}.${token}`, app.cfg.consentWindowMinutes * 60) } });
}

/** GET /api/consent: the policy version the client must show, and whether consent is currently on file. */
export async function consentStatus(app: App, req: Request) {
  let active = false;
  try { await requireConsent(app, req); active = true; } catch { /* none */ }
  return json({ policyVersion: app.cfg.policyVersion, active, retentionHours: app.cfg.searchRetentionHours });
}

/** DELETE /api/consent: withdraws consent and deletes the visitor's current search. */
export async function withdrawConsent(app: App, req: Request) {
  sameOrigin(req);
  try {
    const id = await requireConsent(app, req);
    await app.db.query("update consent_records set withdrawn_at = now() where id = $1", [id]);
  } catch { /* nothing to withdraw */ }
  const sid = await searchSessionFromCookie(app, req);
  if (sid) await deleteSearchSession(app.db, sid);
  const headers = new Headers();
  headers.append("Set-Cookie", clearCookie(app, COOKIE.consent));
  headers.append("Set-Cookie", clearCookie(app, COOKIE.search));
  return json({ ok: true }, { headers });
}

const SELFIE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/avif", ""];

/** POST /api/search (multipart: selfie): starts a face search. Returns at once; poll GET /api/search/:id. */
export async function startSearch(app: App, req: Request) {
  sameOrigin(req);
  const consentId = await requireConsent(app, req);
  rateLimit(app, req, "search", app.cfg.rateLimit.searchPerWindow);
  let form: FormData;
  try { form = await req.formData(); } catch { throw new HttpError(400, "bad_form", "Send the photo as multipart form data."); }
  const file = form.get("selfie");
  if (!(file instanceof Blob) || file.size === 0) throw new HttpError(400, "selfie_required", "Add a photo of your face.");
  if (file.size > app.cfg.maxSelfieBytes) throw new HttpError(413, "too_large", `Photos must be smaller than ${Math.round(app.cfg.maxSelfieBytes / 1048576)} MB.`);
  if (!SELFIE_TYPES.includes(file.type)) throw new HttpError(415, "unsupported_type", "Use a JPG, PNG or WebP photo.");
  const selfie = Buffer.from(await file.arrayBuffer());

  // De-duplicate double submits: the same photo under the same consent within two minutes reuses the search.
  const selfieKey = hmac(app.secrets.sessionSecret, Buffer.concat([Buffer.from(`${consentId}:`), selfie]));
  const [dup] = await app.db.query<{ id: string }>(
    "select id from search_sessions where selfie_hmac = $1 and consent_id = $2 and created_at > now() - interval 2 minute and deleted_at is null and status in ('queued', 'processing', 'completed', 'no_match')",
    [selfieKey, consentId]
  );
  const token = newToken();
  if (dup) {
    selfie.fill(0);
    await app.db.query("update search_sessions set token_hash = $2 where id = $1", [dup.id, tokenHash(app, token)]);
    return json({ id: dup.id, deduplicated: true }, { status: 200, headers: { "Set-Cookie": cookie(app, COOKIE.search, `${dup.id}.${token}`, app.cfg.searchRetentionHours * 3600) } });
  }
  const row = { id: randomUUID() };
  await app.db.run(
    "insert into search_sessions (id, token_hash, consent_id, selfie_hmac, ip_hash, expires_at) values ($1, $2, $3, $4, $5, now() + interval $6 hour)",
    [row.id, tokenHash(app, token), consentId, selfieKey, ipHash(app, req), app.cfg.searchRetentionHours]
  );
  app.worker.enqueueSearch(row.id, selfie);
  return json({ id: row.id }, { status: 202, headers: { "Set-Cookie": cookie(app, COOKIE.search, `${row.id}.${token}`, app.cfg.searchRetentionHours * 3600) } });
}

/** GET /api/search/:id: progress and outcome. No scores, no biometric data. */
export async function searchStatus(app: App, req: Request, p: { id?: string }) {
  const id = await requireSearchSession(app, req, uuidParam(p.id));
  const [s] = await app.db.query<{ status: string; stage: string; progress: number; error_code: string | null; issues: string[]; result_count: number; possible_count: number; expires_at: Date }>(
    "select status, stage, progress, error_code, issues, result_count, possible_count, expires_at from search_sessions where id = $1",
    [id]
  );
  return json({ id, status: s.status, stage: s.stage, progress: s.progress, error: s.error_code, issues: s.issues, matches: s.result_count, possible: s.possible_count, expiresAt: s.expires_at, queued: app.worker.pendingSearches });
}

/** GET /api/search/:id/results?cursor=&limit=&include=possible&album=: the visitor's matched photos, best first. */
export async function searchResults(app: App, req: Request, p: { id?: string }) {
  const id = await requireSearchSession(app, req, uuidParam(p.id));
  const url = new URL(req.url);
  const limit = Math.min(60, Math.max(1, Number(url.searchParams.get("limit")) || PAGE));
  const after = Math.max(0, Number(url.searchParams.get("cursor")) || 0);
  const includePossible = url.searchParams.get("include") === "possible";
  const album = url.searchParams.get("album");
  const params: unknown[] = [id, after, limit + 1];
  let where = "r.session_id = $1 and r.rank > $2 and p.status <> 'excluded' and p.published";
  if (!includePossible) where += " and r.tier <> 'possible'";
  if (album) { params.push(uuidParam(album, "album")); where += ` and a.id = $${params.length}`; }
  const rows = await app.db.query<{ photo_id: string; rank: number; tier: string; duplicates: number; width: number; height: number; caption: string; album: string; album_id: string }>(
    `select r.photo_id, r.rank, r.tier, r.duplicates, p.width, p.height, p.caption, a.title as album, a.id as album_id
     from bio_search_results r join photos p on p.id = r.photo_id join albums a on a.id = p.album_id where ${where} order by r.rank limit $3`,
    params
  );
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  let albums: { id: string; title: string; count: number }[] | undefined;
  if (!after) {
    albums = await app.db.query<{ id: string; title: string; count: number }>(
      `select a.id, a.title, count(*) as count from bio_search_results r join photos p on p.id = r.photo_id join albums a on a.id = p.album_id
       where r.session_id = $1 and p.status <> 'excluded' and p.published ${includePossible ? "" : "and r.tier <> 'possible'"} group by a.id, a.title, a.sort order by a.sort`,
      [id]
    );
  }
  return json({
    photos: page.map((r) => ({ id: r.photo_id, tier: r.tier, duplicates: r.duplicates, width: r.width, height: r.height, caption: r.caption, album: r.album, albumId: r.album_id, urls: photoUrls(r.photo_id) })),
    nextCursor: more ? String(page[page.length - 1].rank) : null,
    albums
  });
}

/** DELETE /api/search/:id: the visitor deletes their search and match list now. */
export async function deleteSearch(app: App, req: Request, p: { id?: string }) {
  sameOrigin(req);
  const id = await requireSearchSession(app, req, uuidParam(p.id));
  await deleteSearchSession(app.db, id);
  return json({ ok: true, deleted: id }, { headers: { "Set-Cookie": clearCookie(app, COOKIE.search) } });
}

/** Server-side authorization for one photo: published in a public album, or matched in the visitor's own live search. */
async function canSee(app: App, req: Request, photoId: string, admin: boolean) {
  const [row] = await app.db.query<{ visibility: string; status: string; album_slug: string; published: boolean; mime_type: string | null }>(
    "select a.visibility, p.status, a.slug as album_slug, p.published, p.mime_type from photos p join albums a on a.id = p.album_id where p.id = $1",
    [photoId]
  );
  if (!row) return null;
  if (admin) return { ...row, via: "admin" as const };
  if (!row.published) return null; // unpublished or archived: administrators only
  if (row.visibility === "public" && row.status !== "failed") return { ...row, via: "public" as const };
  const sid = await searchSessionFromCookie(app, req);
  if (sid) {
    const [hit] = await app.db.query("select 1 from bio_search_results where session_id = $1 and photo_id = $2", [sid, photoId]);
    if (hit) return { ...row, via: "match" as const, sessionId: sid };
  }
  return null;
}

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

/** The file a full-size download serves: the unchanged original when AJM has it (Phase 3), else full.jpg. */
async function downloadVariant(app: App, id: string, mime: string | null): Promise<{ v: Variant; type: string; ext: string }> {
  if (mime && EXT[mime] && (await hasVariant(app.cfg.storageDir, id, "original"))) return { v: "original", type: mime, ext: EXT[mime] };
  return { v: "full", type: "image/jpeg", ext: "jpg" };
}

/**
 * GET /api/photos/:id/:variant(thumb|preview|full|original)[?download=1]
 * `full?download=1` and `original` serve the original file at its original quality.
 */
export async function photo(app: App, req: Request, p: { id?: string; variant?: string }, admin = false) {
  const id = uuidParam(p.id, "photo");
  const requested = p.variant as Variant;
  if (!(requested in VARIANTS)) throw new HttpError(404, "not_found", "Unknown size.");
  const access = await canSee(app, req, id, admin);
  // 404 rather than 403: do not reveal that a private photo exists.
  if (!access) throw new HttpError(404, "not_found", "Photo not found.");
  const download = new URL(req.url).searchParams.get("download") === "1";
  let variant = requested;
  let type: string = VARIANTS[requested].type;
  let ext = requested === "full" ? "jpg" : "webp";
  if (requested === "original" || (requested === "full" && download)) {
    const d = await downloadVariant(app, id, access.mime_type);
    ({ v: variant, type, ext } = d);
  }
  let data: Buffer;
  try { data = await readVariant(app.cfg.storageDir, id, variant); } catch { throw new HttpError(404, "not_found", "Photo not found."); }
  const headers: Record<string, string> = {
    "Content-Type": type,
    "Content-Length": String(data.length),
    // Not immutable: a photo updated in Drive keeps its id, and an unpublished one must drop out of caches soon.
    "Cache-Control": access.via === "public" ? "public, max-age=3600" : "private, max-age=3600",
    "X-Content-Type-Options": "nosniff"
  };
  if (access.via !== "public") headers.Vary = "Cookie";
  if (download) {
    headers["Content-Disposition"] = `attachment; filename="ajm-${access.album_slug}-${id.slice(0, 8)}.${ext}"`;
    await app.db.query("insert into download_events (session_id, kind, photo_count, bytes, ip_hash) values ($1, 'single', 1, $2, $3)", [access.via === "match" ? access.sessionId : null, data.length, ipHash(app, req)]);
  }
  return new Response(new Uint8Array(data), { headers });
}

/** POST /api/download { photoIds }: a ZIP of full-size photos the visitor may see. */
export async function downloadZip(app: App, req: Request) {
  sameOrigin(req);
  rateLimit(app, req, "zip", app.cfg.rateLimit.zipPerWindow);
  let ids: string[];
  const type = req.headers.get("content-type") || "";
  if (type.includes("application/json")) ids = (await readJson<{ photoIds?: unknown }>(req)).photoIds as string[];
  else ids = String((await req.formData()).get("photoIds") || "").split(",");
  if (!Array.isArray(ids) || !ids.length) throw new HttpError(400, "no_photos", "Choose at least one photo.");
  if (ids.length > app.cfg.maxZipPhotos) throw new HttpError(400, "too_many", `Download at most ${app.cfg.maxZipPhotos} photos at a time.`);
  const unique = [...new Set(ids.map((i) => uuidParam(i, "photo")))];
  const entries: ZipEntry[] = [];
  let sessionId: string | null = null;
  for (const [n, id] of unique.entries()) {
    const access = await canSee(app, req, id, false);
    if (!access) continue; // silently skip anything the visitor may not have
    if (access.via === "match") sessionId = access.sessionId;
    const d = await downloadVariant(app, id, access.mime_type);
    entries.push({ name: `ajm-${access.album_slug}-${String(n + 1).padStart(3, "0")}.${d.ext}`, path: variantPath(app.cfg.storageDir, id, d.v), size: await variantSize(app.cfg.storageDir, id, d.v) });
  }
  if (!entries.length) throw new HttpError(404, "not_found", "None of those photos are available to you.");
  const size = zipSize(entries);
  await app.db.query("insert into download_events (session_id, kind, photo_count, bytes, ip_hash) values ($1, 'zip', $2, $3, $4)", [sessionId, entries.length, size, ipHash(app, req)]);
  return new Response(zipStream(entries), {
    headers: { "Content-Type": "application/zip", "Content-Length": String(size), "Content-Disposition": `attachment; filename="ajm-christmas-photos.zip"`, "Cache-Control": "no-store", "X-Photo-Count": String(entries.length) }
  });
}
