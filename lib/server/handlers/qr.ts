import { randomUUID } from "node:crypto";
import { networkInterfaces } from "node:os";
import type { App } from "../app";
import { requireAdmin } from "../auth";
import { hmac, safeEqual } from "../crypto";
import { clearCookie, cookie, getCookie, HttpError, json, rateLimit, readJson, sameOrigin, UUID, uuidParam } from "../http";
import { ingestPhoto } from "../photos";

/**
 * QR codes for phones.
 *   selfie: /find?qr=<id>  opens the photo finder straight at the consent step; one tap then opens the camera.
 *   upload: /contribute#<token>  "connects" a phone: it can take event photos and upload them into one album.
 * The upload token is HMAC(session secret, 'qr:' + id): never stored, and the row's revoked_at switches it off.
 * Connected phones get their own signed cookie, so each phone can be seen and disconnected separately.
 */
const DEVICE_COOKIE = "ajm_device";
const DEVICE_TTL_S = 7 * 24 * 3600;

type Link = {
  id: string; kind: "selfie" | "upload"; label: string; album_id: string | null; require_review: boolean; show_on_site: boolean;
  max_uploads: number | null; uploads: number; scans: number; expires_at: Date | null; revoked_at: Date | null; created_at: Date;
};

const sig = (app: App, what: string, id: string) => hmac(app.secrets.sessionSecret, `${what}:${id}`).slice(0, 32);
export const uploadToken = (app: App, id: string) => `${id}.${sig(app, "qr", id)}`;

function parseSigned(app: App, what: string, value: string | null | undefined) {
  if (!value) return null;
  const [id, s] = String(value).split(".");
  return id && s && UUID.test(id) && safeEqual(s, sig(app, what, id.toLowerCase())) ? id.toLowerCase() : null;
}

const isLocal = (host: string) => /^(localhost|127\.|\[::1\]|::1)/i.test(host);
function lanAddress() {
  const all = Object.values(networkInterfaces()).flat().filter((n) => n && n.family === "IPv4" && !n.internal) as { address: string }[];
  return (all.find((n) => /^192\.168\./.test(n.address)) ?? all.find((n) => /^10\./.test(n.address)) ?? all[0])?.address ?? null;
}

/**
 * The address phones should open. PUBLIC_BASE_URL wins (set it on Render). Otherwise the address the
 * request came in on; if that is localhost, this computer's network address, so phones on the same Wi-Fi can reach it.
 */
export function publicBase(req: Request) {
  // RENDER_EXTERNAL_URL is set by Render itself (https://<service>.onrender.com).
  const fixed = process.env.PUBLIC_BASE_URL || process.env.RENDER_EXTERNAL_URL;
  if (fixed) return fixed.replace(/\/+$/, "");
  const url = new URL(req.url);
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || url.host;
  const proto = (req.headers.get("x-forwarded-proto") || url.protocol.replace(":", "")).split(",")[0].trim();
  if (isLocal(host)) {
    const lan = lanAddress();
    const port = host.includes("]:") ? host.split("]:")[1] : host.split(":")[1];
    if (lan) return `${proto}://${lan}${port ? `:${port}` : ""}`;
  }
  return `${proto}://${host}`;
}

const linkUrl = (app: App, base: string, l: Pick<Link, "id" | "kind">) => (l.kind === "selfie" ? `${base}/find?qr=${l.id}` : `${base}/contribute#${uploadToken(app, l.id)}`);
const active = (l: Link) => !l.revoked_at && (!l.expires_at || new Date(l.expires_at) > new Date()) && (l.max_uploads == null || l.uploads < l.max_uploads);

async function audit(app: App, action: string, target: string | null, detail: Record<string, unknown> = {}) {
  await app.db.query("insert into audit_log (actor, action, target, detail) values ('admin', $1, $2, $3)", [action, target, JSON.stringify(detail)]);
}

// ---------------------------------------------------------------- admin

/** GET /api/admin/qr: QR codes, connected phones and the latest phone uploads. */
export async function adminList(app: App, req: Request) {
  requireAdmin(app, req);
  const base = publicBase(req);
  const links = await app.db.query<Link & { album: string | null; event: string | null }>(
    `select l.*, a.title as album, e.title as event from qr_links l left join albums a on a.id = l.album_id left join events e on e.id = a.event_id
     where l.revoked_at is null or l.revoked_at > now() - interval 7 day order by l.created_at desc`
  );
  const devices = await app.db.query(
    "select d.id, d.link_id, d.name, d.device, d.uploads, d.bytes, d.first_seen, d.last_seen, d.revoked_at, (d.last_seen > now() - interval 2 minute) as online from qr_devices d join qr_links l on l.id = d.link_id where l.revoked_at is null order by d.last_seen desc limit 200"
  );
  const recent = await app.db.query(
    "select p.id, p.original_name, p.width, p.height, p.status, p.published, p.created_at, p.device_id, a.title as album from photos p join albums a on a.id = p.album_id where p.source = 'mobile' order by p.created_at desc limit 24"
  );
  return json({
    base,
    https: base.startsWith("https://"),
    links: links.map((l) => ({ ...l, url: linkUrl(app, base, l), active: active(l) })),
    devices,
    recent
  });
}

/** POST /api/admin/qr { kind, label, albumId?, requireReview?, showOnSite?, expiresHours?, maxUploads? } */
export async function adminCreate(app: App, req: Request) {
  sameOrigin(req);
  requireAdmin(app, req);
  const b = await readJson<{ kind?: string; label?: string; albumId?: string; requireReview?: boolean; showOnSite?: boolean; expiresHours?: number; maxUploads?: number }>(req);
  if (b.kind !== "selfie" && b.kind !== "upload") throw new HttpError(400, "bad_kind", "Choose a QR type.");
  const label = String(b.label ?? "").trim().slice(0, 200) || (b.kind === "selfie" ? "Find your photos" : "Event photographers");
  let albumId: string | null = null;
  if (b.kind === "upload") {
    albumId = uuidParam(b.albumId, "album");
    const [a] = await app.db.query("select id from albums where id = $1", [albumId]);
    if (!a) throw new HttpError(404, "not_found", "Choose the album the phones upload into.");
  }
  const hours = Number(b.expiresHours);
  if (b.expiresHours != null && (!Number.isFinite(hours) || hours < 1 || hours > 24 * 90)) throw new HttpError(400, "bad_expiry", "Expiry must be between 1 hour and 90 days.");
  const max = b.maxUploads == null ? null : Math.floor(Number(b.maxUploads));
  if (max != null && (!Number.isFinite(max) || max < 1 || max > 100000)) throw new HttpError(400, "bad_max", "Upload limit must be between 1 and 100,000.");
  const id = randomUUID();
  await app.db.run(
    `insert into qr_links (id, kind, label, album_id, require_review, show_on_site, max_uploads, expires_at) values ($1, $2, $3, $4, $5, $6, $7, ${b.expiresHours != null ? "now() + interval $8 hour" : "null"})`,
    [id, b.kind, label, albumId, b.requireReview !== false, b.showOnSite === true, max, hours]
  );
  await audit(app, "qr.create", id, { kind: b.kind, albumId, showOnSite: b.showOnSite === true });
  return json({ id, url: linkUrl(app, publicBase(req), { id, kind: b.kind }) }, { status: 201 });
}

/** PATCH /api/admin/qr { id, showOnSite?, requireReview?, revoke? } or { deviceId, revoke: true } */
export async function adminUpdate(app: App, req: Request) {
  sameOrigin(req);
  requireAdmin(app, req);
  const b = await readJson<{ id?: string; deviceId?: string; showOnSite?: boolean; requireReview?: boolean; revoke?: boolean }>(req);
  if (b.deviceId) {
    const id = uuidParam(b.deviceId, "phone");
    await app.db.run("update qr_devices set revoked_at = coalesce(revoked_at, now()) where id = $1", [id]);
    await audit(app, "qr.device.disconnect", id);
    return json({ ok: true });
  }
  const id = uuidParam(b.id, "QR code");
  const r = await app.db.run(
    "update qr_links set show_on_site = coalesce($2, show_on_site), require_review = coalesce($3, require_review), revoked_at = case when $4 then coalesce(revoked_at, now()) else revoked_at end where id = $1",
    [id, typeof b.showOnSite === "boolean" ? b.showOnSite : null, typeof b.requireReview === "boolean" ? b.requireReview : null, b.revoke === true]
  );
  if (!r.affectedRows) throw new HttpError(404, "not_found", "Unknown QR code.");
  await audit(app, b.revoke ? "qr.revoke" : "qr.update", id, b);
  return json({ ok: true });
}

// ---------------------------------------------------------------- public: QR codes on the website

/** GET /api/qr: the QR codes the team chose to show on the website. */
export async function siteList(app: App, req: Request) {
  const base = publicBase(req);
  const rows = await app.db.query<Link>("select * from qr_links where show_on_site and revoked_at is null and (expires_at is null or expires_at > now()) order by kind, created_at desc limit 4");
  return json({ links: rows.filter(active).map((l) => ({ id: l.id, kind: l.kind, label: l.label, url: linkUrl(app, base, l) })) });
}

/** POST /api/qr { id }: counts a scan of a selfie QR. No visitor data is kept. */
export async function scan(app: App, req: Request) {
  sameOrigin(req);
  rateLimit(app, req, "qr-scan", 30);
  const { id } = await readJson<{ id?: string }>(req);
  if (!id || !UUID.test(id)) return json({ ok: false });
  await app.db.run("update qr_links set scans = scans + 1 where id = $1 and kind = 'selfie' and revoked_at is null", [id.toLowerCase()]);
  return json({ ok: true });
}

// ---------------------------------------------------------------- public: connected phones

async function linkFor(app: App, id: string) {
  const [l] = await app.db.query<Link & { album: string; event: string }>(
    "select l.*, a.title as album, e.title as event from qr_links l join albums a on a.id = l.album_id join events e on e.id = a.event_id where l.id = $1 and l.kind = 'upload'", [id]
  );
  return l ?? null;
}
const gone = () => new HttpError(410, "link_closed", "This upload QR code has been switched off or has expired. Ask the team for a new one.");

async function deviceFrom(app: App, req: Request) {
  const id = parseSigned(app, "device", getCookie(req, DEVICE_COOKIE));
  if (!id) throw new HttpError(401, "not_connected", "Scan the team's upload QR code to connect this phone.");
  const [d] = await app.db.query<{ id: string; link_id: string; name: string; uploads: number; revoked_at: Date | null }>("select id, link_id, name, uploads, revoked_at from qr_devices where id = $1", [id]);
  if (!d || d.revoked_at) throw new HttpError(401, "not_connected", "This phone was disconnected by the team. Scan the upload QR code again.");
  const link = await linkFor(app, d.link_id);
  if (!link || !active(link)) throw gone();
  return { device: d, link };
}

const shape = (link: Link & { album: string; event: string }, d: { id: string; name: string; uploads: number }) => ({
  phone: { id: d.id, name: d.name, uploads: d.uploads },
  link: { label: link.label, album: link.album, event: link.event, requireReview: link.require_review, remaining: link.max_uploads == null ? null : Math.max(0, link.max_uploads - link.uploads), expiresAt: link.expires_at }
});

function deviceLabel(ua: string) {
  const os = /iPhone|iPad/.test(ua) ? "iPhone" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "Mac" : "Phone";
  const br = /SamsungBrowser/.test(ua) ? "Samsung Internet" : /CriOS|Chrome/.test(ua) ? "Chrome" : /FxiOS|Firefox/.test(ua) ? "Firefox" : /Safari/.test(ua) ? "Safari" : "Browser";
  return `${os} · ${br}`;
}

/** POST /api/contribute/connect { token, name? }: connects this phone to an upload QR. */
export async function connect(app: App, req: Request) {
  sameOrigin(req);
  rateLimit(app, req, "qr-connect", 20);
  const b = await readJson<{ token?: string; name?: string }>(req);
  const linkId = parseSigned(app, "qr", b.token);
  if (!linkId) throw new HttpError(404, "bad_token", "This QR code isn't valid. Scan it again, or ask the team for a new one.");
  const link = await linkFor(app, linkId);
  if (!link || !active(link)) throw gone();
  // Re-scanning on a phone that is already connected to this QR keeps the same connection.
  const existing = parseSigned(app, "device", getCookie(req, DEVICE_COOKIE));
  const name = String(b.name ?? "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 80);
  if (existing) {
    const [d] = await app.db.query<{ id: string; name: string; uploads: number }>("select id, name, uploads from qr_devices where id = $1 and link_id = $2 and revoked_at is null", [existing, linkId]);
    if (d) {
      if (name && name !== d.name) await app.db.run("update qr_devices set name = $2, last_seen = now() where id = $1", [d.id, name]);
      return json(shape(link, { ...d, name: name || d.name }));
    }
  }
  const id = randomUUID();
  await app.db.run("insert into qr_devices (id, link_id, name, device) values ($1, $2, $3, $4)", [id, linkId, name, deviceLabel(req.headers.get("user-agent") ?? "")]);
  const maxAge = link.expires_at ? Math.max(60, Math.min(DEVICE_TTL_S, Math.floor((new Date(link.expires_at).getTime() - Date.now()) / 1000))) : DEVICE_TTL_S;
  return json(shape(link, { id, name, uploads: 0 }), { status: 201, headers: { "Set-Cookie": cookie(app, DEVICE_COOKIE, `${id}.${sig(app, "device", id)}`, maxAge) } });
}

/** GET /api/contribute: this phone's connection. */
export async function status(app: App, req: Request) {
  const { device, link } = await deviceFrom(app, req);
  await app.db.run("update qr_devices set last_seen = now() where id = $1", [device.id]);
  return json(shape(link, device));
}

/** POST /api/contribute (multipart: file): one photo from a connected phone. */
export async function upload(app: App, req: Request) {
  sameOrigin(req);
  const { device, link } = await deviceFrom(app, req);
  const r = app.limiter.take(`qr-upload:${device.id}`, 300, 10 * 60_000);
  if (!r.ok) throw new HttpError(429, "rate_limited", "That's a lot of photos at once. Wait a minute, then carry on.", { "Retry-After": String(r.retryAfter) });
  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof Blob) || !file.size) throw new HttpError(400, "no_file", "Choose a photo.");
  if (file.size > app.cfg.maxUploadBytes) throw new HttpError(413, "too_large", `Photos must be under ${Math.round(app.cfg.maxUploadBytes / 1048576)} MB.`);
  // Reserve a slot first, so several phones uploading at once can't go past the QR's upload limit.
  const slot = await app.db.run("update qr_links set uploads = uploads + 1 where id = $1 and revoked_at is null and (max_uploads is null or uploads < max_uploads)", [link.id]);
  if (!slot.affectedRows) throw gone();
  const name = (file as File).name || `phone-${Date.now()}.jpg`;
  const result = await ingestPhoto(app, link.album_id!, name, Buffer.from(await file.arrayBuffer()), { source: "mobile", published: !link.require_review, deviceId: device.id });
  if (result.status === "queued") {
    await app.db.run("update qr_devices set uploads = uploads + 1, bytes = bytes + $2, last_seen = now() where id = $1", [device.id, file.size]);
  } else {
    await app.db.run("update qr_links set uploads = greatest(uploads - 1, 0) where id = $1", [link.id]);
    await app.db.run("update qr_devices set last_seen = now() where id = $1", [device.id]);
  }
  const status = result.status === "queued" ? 201 : result.status === "duplicate" ? 200 : 415;
  return json({ status: result.status, error: result.error ?? null, review: link.require_review }, { status });
}

/** DELETE /api/contribute: disconnects this phone. */
export async function disconnect(app: App, req: Request) {
  sameOrigin(req);
  const id = parseSigned(app, "device", getCookie(req, DEVICE_COOKIE));
  if (id) await app.db.run("update qr_devices set revoked_at = coalesce(revoked_at, now()) where id = $1", [id]);
  return json({ ok: true }, { headers: { "Set-Cookie": clearCookie(app, DEVICE_COOKIE) } });
}

// ---------------------------------------------------------------- admin: people

/** GET /api/admin/people[?person=<id>] */
export async function people(app: App, req: Request) {
  requireAdmin(app, req);
  const url = new URL(req.url);
  const list = await app.people.list();
  const person = url.searchParams.get("person");
  if (person) {
    const idx = list.findIndex((p) => p.id === person);
    if (idx < 0) throw new HttpError(404, "not_found", "The groups were refreshed. Pick the person again.");
    const p = list[idx];
    const photos = await app.db.query(
      `select p.id, p.original_name, p.width, p.height, p.published, p.source, p.created_at, a.title as album, e.title as event
       from photos p join albums a on a.id = p.album_id join events e on e.id = a.event_id where p.id in ($1) order by p.taken_at is null, p.taken_at, p.created_at`,
      [p.photoIds]
    );
    return json({ person: { id: p.id, number: idx + 1, faces: p.faces.length, photos: p.photoIds.length }, photos });
  }
  const [{ faces }] = await app.db.query<{ faces: number }>("select count(*) as faces from bio_faces");
  return json({
    people: list.map((p, i) => ({ id: p.id, number: i + 1, photos: p.photoIds.length, faces: p.faces.length })),
    faces,
    threshold: app.cfg.thresholds.match
  });
}

/** GET /api/admin/people/face/:id: a face crop for a person tile. */
export async function faceCrop(app: App, req: Request, p: { id?: string }) {
  requireAdmin(app, req);
  const id = uuidParam(p.id, "face");
  const img = await app.people.faceCrop(id);
  if (!img) throw new HttpError(404, "not_found", "Unknown face.");
  return new Response(new Uint8Array(img), { headers: { "Content-Type": "image/webp", "Cache-Control": "private, max-age=600" } });
}
