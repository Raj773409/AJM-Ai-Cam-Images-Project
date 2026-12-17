import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import sharp from "sharp";
import * as rawIntegrations from "../lib/server/handlers/integrations";
import * as rawPublic from "../lib/server/handlers/public";
import * as rawAdmin from "../lib/server/handlers/admin";
import { errorResponse } from "../lib/server/http";
import { adminCookieValue, COOKIE } from "../lib/server/auth";
import { decryptSecret } from "../lib/server/crypto";
import { DRIVE_SCOPES, qstr, timing } from "../lib/server/google/client";
import { parseDriveTime } from "../lib/server/drive/importer";
import { recoverAfterRestart } from "../lib/server/app";
import { readVariant } from "../lib/server/storage";
import { Browser, selfieForm, testApp } from "./helpers";
import { createFakeGoogle, type FakeGoogle } from "./support/fake-google.mjs";

/**
 * Phase 3: Google Drive integration, end to end through the real handlers, the real Google client
 * (HTTP, OAuth, PKCE, token refresh, retries) and the real worker, against a local stand-in for Google's API.
 */

const bodies: string[] = []; // every response body the tests saw, scanned for secrets at the end
function routed<T extends Record<string, unknown>>(mod: T): T {
  return Object.fromEntries(Object.entries(mod).map(([k, fn]) => [k, typeof fn === "function"
    ? async (...args: unknown[]) => {
        const res = await Promise.resolve().then(() => (fn as (...a: unknown[]) => Promise<Response>)(...args)).catch(errorResponse);
        if (!(res.headers.get("content-type") || "").startsWith("image/") && !(res.headers.get("content-type") || "").includes("zip")) bodies.push(await res.clone().text());
        return res;
      }
    : fn])) as T;
}
const integ = routed(rawIntegrations);
const pub = routed(rawPublic);
const adm = routed(rawAdmin);

const CLIENT_ID = "123456789012-ajmtestclientabcdefghij.apps.googleusercontent.com";
const SECRET = "GOCSPX-ajm-test-secret-0123456789";
const REDIRECT = "http://localhost/api/admin/integrations/google/callback";
const fx = (n: string) => readFile(`tests/fixtures/events/${n}.jpg`);
const md5 = (b: Buffer) => createHash("md5").update(b).digest("hex");

type T = Awaited<ReturnType<typeof testApp>>;
let app: T;
let fake: FakeGoogle;
let admin: Browser;
const ids: Record<string, string> = {}; // fake Drive ids by name
const logs: string[] = [];

const endpoints = (url: string) => ({ overridden: true, authUrl: `${url}/o/oauth2/v2/auth`, tokenUrl: `${url}/token`, revokeUrl: `${url}/revoke`, driveApi: `${url}/drive/v3` });

async function call(b: Browser, path: string, method = "GET", body?: unknown, a: T = app) {
  const req = body === undefined ? b.req(`/api/admin/integrations/google/${path}`, { method }) : b.json(`/api/admin/integrations/google/${path}`, method, body);
  const res = await integ.google(a, req, { path: path.split("?")[0] });
  return { status: res.status, body: res.status === 303 ? null : await res.json().catch(() => null), location: res.headers.get("location") };
}

/** Clicks "Connect Google Drive", lets the stand-in consent screen answer, and follows Google's redirect back. */
async function connect(b: Browser, a: T = app, body: unknown = {}) {
  const start = await call(b, "connect", "POST", body, a);
  expect(start.status).toBe(200);
  const res = await fetch(start.body.url, { redirect: "manual" });
  const loc = res.headers.get("location");
  if (!loc) return { status: res.status, page: await res.text(), back: null as URL | null };
  const back = new URL(loc);
  const cb = await integ.google(a, b.req(`${back.pathname}${back.search}`), { path: "callback" });
  return { status: cb.status, back: new URL(cb.headers.get("location")!, "http://localhost"), page: "" };
}

const sync = async (mode: "changes" | "full" = "changes", a: T = app) => { await call(admin, "sync", "POST", { mode }, a); await a.worker.drain(); };
const fileRow = async (name: string) => (await app.db.query<{ id: string; status: string; photo_id: string | null; error: string | null; attempts: number; duplicate_of: string | null }>("select id, status, photo_id, error, attempts, duplicate_of from drive_files where name = $1 order by discovered_at desc limit 1", [name]))[0];

beforeAll(async () => {
  timing.retryBaseMs = 5;
  vi.spyOn(console, "log").mockImplementation((...a) => { logs.push(a.join(" ")); });
  vi.spyOn(console, "error").mockImplementation((...a) => { logs.push(a.join(" ")); });
  vi.spyOn(console, "warn").mockImplementation((...a) => { logs.push(a.join(" ")); });
  fake = createFakeGoogle();
  await fake.listen();
  fake.addClient(CLIENT_ID, SECRET, [REDIRECT]);
  // AJM Drive/Events/Christmas 2026/{Original Photos/{…, Day 2/…}, Processed Photos/…}, Christmas 2025/Original Photos/…
  ids.ajm = fake.addFolder("AJM Drive");
  ids.events = fake.addFolder("Events", ids.ajm);
  ids.ev26 = fake.addFolder("Christmas 2026", ids.events);
  ids.orig26 = fake.addFolder("Original Photos", ids.ev26);
  ids.day2 = fake.addFolder("Day 2", ids.orig26);
  ids.proc26 = fake.addFolder("Processed Photos", ids.ev26);
  ids.ev25 = fake.addFolder("Christmas 2025", ids.events);
  ids.orig25 = fake.addFolder("Original Photos", ids.ev25);
  ids.elsewhere = fake.addFolder("Personal");
  ids["a-01.jpg"] = fake.addFile("a-01.jpg", ids.orig26, await fx("a-01"), "image/jpeg", { width: 300, height: 400, time: "2026:12:25 18:30:00", cameraMake: "Canon", cameraModel: "EOS R6", location: { latitude: 17.4, longitude: 78.5 } });
  ids["a-03.jpg"] = fake.addFile("a-03.jpg", ids.orig26, await fx("a-03"));
  ids["b-02.jpg"] = fake.addFile("b-02.jpg", ids.orig26, await fx("b-02"));
  ids["b-05.jpg"] = fake.addFile("b-05.jpg", ids.orig26, await fx("b-05"));
  ids["n-cross.jpg"] = fake.addFile("n-cross.jpg", ids.orig26, await fx("n-cross"));
  ids["a-01 copy.jpg"] = fake.addFile("a-01 copy.jpg", ids.orig26, await fx("a-01"));
  ids["IMG_0001.HEIC"] = fake.addFile("IMG_0001.HEIC", ids.orig26, Buffer.from("not really heic"), "image/heic");
  ids["broken.jpg"] = fake.addFile("broken.jpg", ids.orig26, (await fx("a-06")).subarray(0, 1500));
  ids["notes.txt"] = fake.addFile("notes.txt", ids.orig26, Buffer.from("hello"), "text/plain");
  ids["a-04.jpg"] = fake.addFile("a-04.jpg", ids.day2, await fx("a-04"));
  ids["a-05.jpg"] = fake.addFile("a-05.jpg", ids.proc26, await fx("a-05"));
  ids["a-07.jpg"] = fake.addFile("a-07.jpg", ids.orig25, await fx("a-07"));
  ids["a-08.jpg"] = fake.addFile("a-08.jpg", ids.orig25, await fx("a-08"));
  ids["holiday.jpg"] = fake.addFile("holiday.jpg", ids.elsewhere, await fx("b-01"));

  app = await testApp({ google: endpoints(fake.url), jobBackoffSeconds: 0, rateLimit: { searchPerWindow: 50, consentPerWindow: 100, zipPerWindow: 50, windowMs: 900_000 } }, false);
  admin = new Browser("10.9.0.1");
  admin.cookies.set(COOKIE.admin, adminCookieValue(app).value);
}, 120_000);

afterAll(async () => {
  await app?.dispose();
  await fake?.close();
  vi.restoreAllMocks();
});

describe("Google client helpers", () => {
  test("Drive query strings are escaped", () => {
    expect(qstr("St John's \\ hall")).toBe("'St John\\'s \\\\ hall'");
  });
  test("Drive capture times (EXIF style) are parsed, nonsense is ignored", () => {
    expect(parseDriveTime("2026:12:25 18:30:00")?.toISOString()).toBe("2026-12-25T18:30:00.000Z");
    expect(parseDriveTime("0000:00:00 00:00:00")).toBeNull();
    expect(parseDriveTime(undefined)).toBeNull();
  });
});

describe("administrator-only access", () => {
  test("every integration endpoint refuses a visitor without the admin session", async () => {
    const anon = new Browser("10.9.9.9");
    for (const [path, method, body] of [["", "GET"], ["credentials", "PUT", { clientId: CLIENT_ID }], ["connect", "POST", {}], ["folders", "GET"], ["sync", "POST", {}], ["settings", "PUT", { autoSync: false }], ["logs", "GET"], ["disconnect", "POST", {}]] as const) {
      const r = await call(anon, path, method, body);
      expect(r.status, `${method} ${path}`).toBe(401);
    }
    const cb = await call(anon, "callback?state=x&code=y");
    expect(cb.status).toBe(303);
    expect(cb.location).toContain("drive_error=admin_required");
  });
});

describe("credential configuration", () => {
  test("submitted values are validated field by field", async () => {
    const r = await call(admin, "credentials", "PUT", { projectId: "X", clientId: "abc", clientSecret: "short", redirectUri: "http://ajm.example.org/api/admin/integrations/google/callback", rootFolderId: "../etc" });
    expect(r.status).toBe(400);
    expect(Object.keys(r.body.fields).sort()).toEqual(["clientId", "clientSecret", "projectId", "redirectUri", "rootFolderId"]);
    const wrongPath = await call(admin, "credentials", "PUT", { clientId: CLIENT_ID, clientSecret: SECRET, redirectUri: "https://ajm.example.org/oauth" });
    expect(wrongPath.body.fields.redirectUri).toMatch(/must end with/);
  });

  test("credentials are stored encrypted and only ever shown masked", async () => {
    const r = await call(admin, "credentials", "PUT", { projectId: "ajm-photos-2026", clientId: CLIENT_ID, clientSecret: SECRET, redirectUri: REDIRECT });
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).not.toContain(SECRET);
    expect(r.body.credentials.clientSecret).toBe(`••••••••${SECRET.slice(-4)}`);
    const [row] = await app.db.query<{ client_secret_enc: Uint8Array }>("select client_secret_enc from sec_integration_credentials");
    expect(Buffer.from(row.client_secret_enc).includes(Buffer.from(SECRET))).toBe(false);
    expect(decryptSecret(row.client_secret_enc, app.secrets.integrationKey, "google:client_secret")).toBe(SECRET);
    const s = await call(admin, "");
    expect(s.body.configured).toBe(true);
    expect(s.body.redirectMatches).toBe(true);
    expect(JSON.stringify(s.body)).not.toContain(SECRET);
  });

  test("updating without retyping the secret keeps it", async () => {
    const r = await call(admin, "credentials", "PUT", { projectId: "ajm-photos-2026", clientId: CLIENT_ID, clientSecret: "", redirectUri: REDIRECT });
    expect(r.status).toBe(200);
    expect(r.body.secretUpdated).toBe(false);
    expect((await call(admin, "credentials/test", "POST")).body.ok).toBe(true);
  });

  test("Test Credentials reports an invalid Client ID and an invalid Client Secret from Google's real answers", async () => {
    await call(admin, "credentials", "PUT", { clientId: CLIENT_ID, clientSecret: "GOCSPX-wrong-secret-000000000", redirectUri: REDIRECT });
    let t = await call(admin, "credentials/test", "POST");
    expect(t.body).toMatchObject({ ok: false, code: "invalid_client_secret" });
    await call(admin, "credentials", "PUT", { clientId: "999999999999-unknownclientzzzzzzzzz.apps.googleusercontent.com", clientSecret: SECRET, redirectUri: REDIRECT });
    t = await call(admin, "credentials/test", "POST");
    expect(t.body).toMatchObject({ ok: false, code: "invalid_client_id" });
    await call(admin, "credentials", "PUT", { projectId: "ajm-photos-2026", clientId: CLIENT_ID, clientSecret: SECRET, redirectUri: REDIRECT });
    t = await call(admin, "credentials/test", "POST");
    expect(t.body.ok).toBe(true);
  });
});

describe("OAuth connection", () => {
  test("Connect sends the browser to Google with the minimum scope, offline access and PKCE", async () => {
    const r = await call(admin, "connect", "POST", {});
    const u = new URL(r.body.url);
    expect(u.origin + u.pathname).toBe(`${fake.url}/o/oauth2/v2/auth`);
    expect(u.searchParams.get("scope")).toBe(DRIVE_SCOPES.readonly);
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(u.searchParams.get("redirect_uri")).toBe(REDIRECT);
    expect(u.searchParams.get("client_secret")).toBeNull();
  });

  test("a forged state is refused", async () => {
    const r = await call(admin, "callback?state=forged&code=4/0abc");
    expect(r.location).toContain("drive_error=invalid_grant");
  });

  test("declining on Google's consent screen is reported", async () => {
    fake.state.consent = "deny";
    const r = await connect(admin);
    fake.state.consent = "allow";
    expect(r.back!.searchParams.get("drive_error")).toBe("access_denied");
    expect((await call(admin, "")).body.connection).toBeNull();
  });

  test("granting too little (no Drive read access) is refused and the grant revoked", async () => {
    fake.state.grantScopes = ["openid"];
    const r = await connect(admin);
    fake.state.grantScopes = null;
    expect(r.back!.searchParams.get("drive_error")).toBe("insufficient_scope");
    expect([...fake.state.refresh.values()].every((t) => t.revoked)).toBe(true);
  });

  test("a successful sign-in stores encrypted tokens and shows the account", async () => {
    const r = await connect(admin);
    expect(r.back!.searchParams.get("drive")).toBe("connected");
    const s = await call(admin, "");
    expect(s.body.connection).toMatchObject({ status: "connected", email: "ajm.events@example.org", canCreateFolders: false });
    const [tok] = await app.db.query<{ refresh_token_enc: Uint8Array; access_token_enc: Uint8Array }>("select refresh_token_enc, access_token_enc from sec_drive_tokens");
    const refresh = [...fake.state.refresh.entries()].find(([, v]) => !v.revoked)![0];
    expect(Buffer.from(tok.refresh_token_enc).includes(Buffer.from(refresh))).toBe(false);
    const audit = await app.db.query<{ action: string }>("select action from audit_log where action = 'integration.connected'");
    expect(audit.length).toBe(1);
  });

  test("a sign-in link cannot be used twice", async () => {
    const start = await call(admin, "connect", "POST", {});
    const loc = new URL((await fetch(start.body.url, { redirect: "manual" })).headers.get("location")!);
    const first = await integ.google(app, admin.req(`${loc.pathname}${loc.search}`), { path: "callback" });
    const second = await integ.google(app, admin.req(`${loc.pathname}${loc.search}`), { path: "callback" });
    expect(first.headers.get("location")).toContain("drive=connected");
    expect(second.headers.get("location")).toContain("drive_error=invalid_grant");
  });

  test("a redirect URI not registered with Google is stopped on Google's side, and Test Connection points at it", async () => {
    await call(admin, "credentials", "PUT", { projectId: "ajm-photos-2026", clientId: CLIENT_ID, clientSecret: "", redirectUri: "https://ajm.example.org/api/admin/integrations/google/callback" });
    const start = await call(admin, "connect", "POST", {});
    const page = await fetch(start.body.url, { redirect: "manual" });
    expect(page.status).toBe(400);
    expect(await page.text()).toContain("redirect_uri_mismatch");
    const t = await call(admin, "test", "POST");
    expect(t.body.checks.find((c: { id: string }) => c.id === "redirect")?.code).toBe("redirect_uri_check");
    await call(admin, "credentials", "PUT", { projectId: "ajm-photos-2026", clientId: CLIENT_ID, clientSecret: "", redirectUri: REDIRECT });
  });
});

describe("folders", () => {
  test("the folder browser lists, searches and opens folders", async () => {
    const root = await call(admin, "folders?parent=root");
    expect(root.body.folders.map((f: { name: string }) => f.name)).toEqual(expect.arrayContaining(["AJM Drive", "Personal"]));
    const search = await call(admin, "folders?q=Original");
    expect(search.body.folders.length).toBe(2);
    const inside = await call(admin, `folders?parent=${ids.ev26}`);
    expect(inside.body.current.path).toBe("My Drive / AJM Drive / Events / Christmas 2026");
    expect(inside.body.folders.find((f: { name: string }) => f.name === "Processed Photos").skipped).toBe(true);
    const bad = await call(admin, "folders?parent=..%2F..%2Fetc");
    expect(bad.status).toBe(400);
  });

  test("Test folder access counts what AJM can import", async () => {
    const r = await call(admin, `folders/inspect?id=${ids.orig26}`);
    expect(r.body).toMatchObject({ accessible: true, photos: 8, supported: 7, subfolders: 1 });
  });

  test("the root folder is selected and saved", async () => {
    const r = await call(admin, "root", "PUT", { folderId: ids.ajm });
    expect(r.body).toMatchObject({ id: ids.ajm, name: "AJM Drive" });
    expect((await call(admin, "")).body.connection.root.name).toBe("AJM Drive");
  });

  test("Test Connection checks every step for real and reports success", async () => {
    const r = await call(admin, "test", "POST");
    expect(r.body.ok).toBe(true);
    expect(r.body.checks.filter((c: { ok: boolean | null }) => c.ok === true).map((c: { id: string }) => c.id)).toEqual(["config", "client", "refresh", "drive", "scopes", "root"]);
  });

  test("auto-map connects each event's Original Photos folder to a new event and album", async () => {
    const r = await call(admin, "mappings/auto", "POST", {});
    expect(r.body.created.map((c: { event: string }) => c.event).sort()).toEqual(["Christmas 2025", "Christmas 2026"]);
    const m = await call(admin, "mappings");
    expect(m.body.mappings.map((x: { drive_folder_id: string }) => x.drive_folder_id).sort()).toEqual([ids.orig25, ids.orig26].sort());
    expect(m.body.mappings.every((x: { visibility: string }) => x.visibility === "match_only")).toBe(true);
    const again = await call(admin, "mappings/auto", "POST", {});
    expect(again.body.created).toEqual([]);
  });

  test("a Processed Photos folder cannot be connected", async () => {
    const r = await call(admin, "mappings", "POST", { driveFolderId: ids.proc26, eventTitle: "X" });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("skipped_folder");
  });

  test("creating the folder structure needs the extra permission", async () => {
    const r = await call(admin, "structure", "POST", { title: "Carol Night 2026" });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe("insufficient_scope");
  });
});

describe("first synchronization", () => {
  beforeAll(async () => { await app.worker.drain(); }, 300_000);

  test("every supported photo is imported once; copies, unsupported and damaged files are recorded, not imported", async () => {
    const rows = await app.db.query<{ name: string; status: string }>("select name, status from drive_files order by name");
    const by = Object.fromEntries(rows.map((r) => [r.name, r.status]));
    expect(by).toEqual({
      "a-01.jpg": "imported", "a-03.jpg": "imported", "b-02.jpg": "imported", "b-05.jpg": "imported", "n-cross.jpg": "imported", "a-04.jpg": "imported",
      "a-07.jpg": "imported", "a-08.jpg": "imported", "a-01 copy.jpg": "duplicate", "IMG_0001.HEIC": "unsupported", "broken.jpg": "invalid"
    });
    // Not seen at all: the Processed Photos folder, a folder that is not connected, and a text file.
    expect(by["a-05.jpg"]).toBeUndefined();
    expect(by["holiday.jpg"]).toBeUndefined();
    expect(by["notes.txt"]).toBeUndefined();
    const [{ n }] = await app.db.query<{ n: number }>("select count(*) as n from photos where source = 'drive'");
    expect(n).toBe(8);
  });

  test("originals are kept byte-for-byte; thumbnails and previews are generated; metadata is extracted without location", async () => {
    const r = await fileRow("a-01.jpg");
    const original = await readVariant(app.cfg.storageDir, r.photo_id!, "original");
    expect(md5(original)).toBe(md5(await fx("a-01")));
    const thumb = await sharp(await readVariant(app.cfg.storageDir, r.photo_id!, "thumb")).metadata();
    const preview = await sharp(await readVariant(app.cfg.storageDir, r.photo_id!, "preview")).metadata();
    expect(thumb.format).toBe("webp");
    expect(Math.max(thumb.width!, thumb.height!)).toBeLessThanOrEqual(480);
    expect(preview.format).toBe("webp");
    const [p] = await app.db.query<{ mime_type: string; original_bytes: string; taken_at: Date; metadata: Record<string, unknown>; width: number; published: boolean }>("select mime_type, original_bytes, taken_at, metadata, width, published from photos where id = $1", [r.photo_id]);
    expect(p.mime_type).toBe("image/jpeg");
    expect(Number(p.original_bytes)).toBe(original.length);
    expect(new Date(p.taken_at).toISOString()).toBe("2026-12-25T18:30:00.000Z");
    expect(p.metadata).toMatchObject({ cameraMake: "Canon", cameraModel: "EOS R6", format: "jpeg" });
    expect(JSON.stringify(p.metadata)).not.toMatch(/latitude|longitude|location/);
    expect(p.published).toBe(true);
  });

  test("imported photos are indexed by the Phase 2 face engine, including every person in a group photo", async () => {
    const b02 = await fileRow("b-02.jpg");
    const [p] = await app.db.query<{ status: string; face_count: number }>("select status, face_count from photos where id = $1", [b02.photo_id]);
    expect(p.status).toBe("indexed");
    expect(p.face_count).toBeGreaterThanOrEqual(3);
    const [{ n }] = await app.db.query<{ n: number }>("select count(*) as n from bio_faces f join photos p on p.id = f.photo_id where p.source = 'drive'");
    expect(n).toBeGreaterThanOrEqual(8);
    const [{ jobs }] = await app.db.query<{ jobs: number }>("select count(*) as jobs from jobs where type = 'index_photo'");
    expect(jobs).toBe(8); // one indexing job per imported photo, no more
  });

  test("a visitor's face search finds Drive photos (consent still required)", async () => {
    const v = new Browser("10.9.1.1");
    const noConsent = await pub.startSearch(app, v.req("/api/search", { method: "POST", body: selfieForm(await readFile("tests/fixtures/selfie-b.jpg")) }));
    expect(noConsent.status).toBe(403);
    v.keep(await pub.grantConsent(app, v.json("/api/consent", "POST", { agree: true, ageConfirmed: true, policyVersion: app.cfg.policyVersion })));
    const start = v.keep(await pub.startSearch(app, v.req("/api/search", { method: "POST", body: selfieForm(await readFile("tests/fixtures/selfie-b.jpg")) })));
    const { id } = await start.json();
    await app.worker.drain();
    const res = await (await pub.searchResults(app, v.req(`/api/search/${id}/results`), { id })).json();
    const driveIds = new Set((await app.db.query<{ photo_id: string }>("select photo_id from drive_files where photo_id is not null")).map((r) => r.photo_id));
    expect(res.photos.length).toBeGreaterThan(0);
    expect(res.photos.every((p: { id: string }) => driveIds.has(p.id))).toBe(true);
    // The matched visitor may download the original; nobody else may.
    const one = res.photos[0].id;
    expect((await pub.photo(app, v.req(`/api/photos/${one}/full?download=1`), { id: one, variant: "full" })).status).toBe(200);
    expect((await pub.photo(app, new Browser("10.9.1.2").req(`/api/photos/${one}/full?download=1`), { id: one, variant: "full" })).status).toBe(404);
  });

  test("a second sync imports nothing again", async () => {
    const before = await app.db.query("select id from jobs where type = 'drive_import'");
    await sync("full");
    await sync("changes");
    const after = await app.db.query("select id from jobs where type = 'drive_import'");
    expect(after.length).toBe(before.length);
    const [{ n }] = await app.db.query<{ n: number }>("select count(*) as n from photos where source = 'drive'");
    expect(n).toBe(8);
  });
});

describe("public gallery", () => {
  test("match-only albums stay out of the gallery; a public album shows its published photos with the event filter", async () => {
    const anon = new Browser("10.9.2.1");
    let g = await (await pub.gallery(app, anon.req("/api/gallery"))).json();
    expect(g.photos.length).toBe(0);
    const [m] = await app.db.query<{ album_id: string; event_id: string }>("select f.album_id, a.event_id from drive_folders f join albums a on a.id = f.album_id where f.drive_folder_id = $1", [ids.orig26]);
    await adm.updateAlbum(app, admin.json("/api/admin/events", "PATCH", { albumId: m.album_id, visibility: "public" }));
    g = await (await pub.gallery(app, anon.req(`/api/gallery?event=${m.event_id}`))).json();
    expect(g.photos.length).toBe(6);
    expect(g.photos[0].urls.thumb).toMatch(/\/thumb$/);
  });

  test("full-size downloads are the unchanged original; ZIP downloads too", async () => {
    const anon = new Browser("10.9.2.2");
    const r = await fileRow("a-03.jpg");
    const res = await pub.photo(app, anon.req(`/api/photos/${r.photo_id}/full?download=1`), { id: r.photo_id!, variant: "full" });
    expect(res.status).toBe(200);
    expect(md5(Buffer.from(await res.arrayBuffer()))).toBe(md5(await fx("a-03")));
    expect(res.headers.get("content-disposition")).toMatch(/\.jpg"$/);
    const zip = await pub.downloadZip(app, anon.json("/api/download", "POST", { photoIds: [r.photo_id] }));
    const buf = Buffer.from(await zip.arrayBuffer());
    expect(buf.includes(await fx("a-03"))).toBe(true);
  });

  test("unpublished photos disappear from the gallery, downloads and search results; archived ones too", async () => {
    const anon = new Browser("10.9.2.3");
    const r = await fileRow("n-cross.jpg");
    await adm.bulkPhotos(app, admin.json("/api/admin/photos", "PATCH", { ids: [r.photo_id], action: "unpublish" }));
    expect((await pub.photo(app, anon.req(`/api/photos/${r.photo_id}/thumb`), { id: r.photo_id!, variant: "thumb" })).status).toBe(404);
    expect((await adm.adminPhoto(app, admin.req(`/api/admin/photos/${r.photo_id}/thumb`), { id: r.photo_id!, variant: "thumb" })).status).toBe(200);
    const g = await (await pub.gallery(app, anon.req("/api/gallery"))).json();
    expect(g.photos.find((p: { id: string }) => p.id === r.photo_id)).toBeUndefined();
    await adm.bulkPhotos(app, admin.json("/api/admin/photos", "PATCH", { ids: [r.photo_id], action: "publish" }));
    expect((await pub.photo(app, anon.req(`/api/photos/${r.photo_id}/thumb`), { id: r.photo_id!, variant: "thumb" })).status).toBe(200);
  });

  test("photo management lists Drive photos with filters and search", async () => {
    const res = await (await adm.listPhotos(app, admin.req("/api/admin/photos?source=drive&q=a-0"))).json();
    expect(res.total).toBe(5); // a-01, a-03, a-04, a-07, a-08
    expect(res.photos.every((p: { source: string; drive_status: string }) => p.source === "drive" && p.drive_status === "imported")).toBe(true);
    const anon = await adm.listPhotos(app, new Browser().req("/api/admin/photos"));
    expect(anon.status).toBe(401);
  });
});

describe("incremental synchronization", () => {
  test("a new photo is found through the Changes API without listing the folders again", async () => {
    ids["a-06.jpg"] = fake.addFile("a-06.jpg", ids.orig26, await fx("a-06"));
    const lists = () => fake.countRequests((r) => r.path === "/drive/v3/files");
    const before = lists();
    await sync("changes");
    expect(lists()).toBe(before);
    expect((await fileRow("a-06.jpg")).status).toBe("imported");
    const [run] = await app.db.query<{ mode: string; files_new: number }>("select mode, files_new from drive_sync_jobs where mode = 'changes' and status = 'done' order by id desc limit 1");
    expect(run).toMatchObject({ mode: "changes", files_new: 1 });
  });

  test("a copy of an imported photo, added later, is recognised by Drive's checksum without downloading it", async () => {
    const id = fake.addFile("b-02 (1).jpg", ids.orig25, await fx("b-02"));
    const downloads = () => fake.countRequests((r) => r.path === `/drive/v3/files/${id}`);
    await sync("changes");
    const r = await fileRow("b-02 (1).jpg");
    expect(r.status).toBe("duplicate");
    expect(r.duplicate_of).toBe((await fileRow("b-02.jpg")).photo_id);
    expect(downloads()).toBe(0);
  });

  test("a photo replaced in Drive is processed again under the same photo id", async () => {
    const before = await fileRow("a-03.jpg");
    const flipped = await sharp(await fx("a-03")).flop().jpeg({ quality: 92 }).toBuffer();
    fake.updateFile(ids["a-03.jpg"], flipped);
    await sync("changes");
    const after = await fileRow("a-03.jpg");
    expect(after.photo_id).toBe(before.photo_id);
    expect(md5(await readVariant(app.cfg.storageDir, after.photo_id!, "original"))).toBe(md5(flipped));
    const [p] = await app.db.query<{ status: string; face_count: number }>("select status, face_count from photos where id = $1", [after.photo_id]);
    expect(p.status).toBe("indexed");
    expect(p.face_count).toBeGreaterThan(0);
  });

  test("a photo moved to another connected folder changes album; moved out of every connected folder it is removed", async () => {
    const b05 = await fileRow("b-05.jpg");
    fake.move(ids["b-05.jpg"], ids.orig25);
    fake.move(ids["a-04.jpg"], ids.elsewhere);
    await sync("changes");
    const [p] = await app.db.query<{ album_id: string }>("select album_id from photos where id = $1", [b05.photo_id]);
    const [m] = await app.db.query<{ album_id: string }>("select album_id from drive_folders where drive_folder_id = $1", [ids.orig25]);
    expect(p.album_id).toBe(m.album_id);
    const a04 = await fileRow("a-04.jpg");
    expect(a04.status).toBe("removed");
    expect(a04.photo_id).toBeNull();
  });

  test("a photo deleted in Drive is deleted with its face data, and a copy skipped as its duplicate takes its place", async () => {
    const a01 = await fileRow("a-01.jpg");
    const faces = await app.db.query("select 1 from bio_faces where photo_id = $1", [a01.photo_id]);
    expect(faces.length).toBeGreaterThan(0);
    fake.trash(ids["a-01.jpg"]);
    await sync("changes");
    expect((await app.db.query("select 1 from photos where id = $1", [a01.photo_id])).length).toBe(0);
    expect((await app.db.query("select 1 from bio_faces where photo_id = $1", [a01.photo_id])).length).toBe(0);
    expect((await fileRow("a-01.jpg")).status).toBe("removed");
    const copy = await fileRow("a-01 copy.jpg");
    expect(copy.status).toBe("imported");
    expect(copy.photo_id).not.toBeNull();
  });

  test("a photo deleted by an administrator is not imported again by the next sync", async () => {
    const a08 = await fileRow("a-08.jpg");
    await adm.bulkPhotos(app, admin.json("/api/admin/photos", "PATCH", { ids: [a08.photo_id], action: "delete", confirm: true }));
    await sync("full");
    expect((await fileRow("a-08.jpg")).status).toBe("removed");
    expect((await app.db.query("select 1 from photos where original_name = 'a-08.jpg'")).length).toBe(0);
  });

  test("reconciliation finds a deletion the Changes feed never reported", async () => {
    fake.deleteSilently(ids["a-07.jpg"]);
    await sync("changes");
    expect((await fileRow("a-07.jpg")).status).toBe("imported");
    await sync("full");
    expect((await fileRow("a-07.jpg")).status).toBe("removed");
  });
});

describe("failures and recovery", () => {
  test("a temporary download failure is retried with backoff and succeeds", async () => {
    const id = fake.addFile("retry-me.jpg", ids.orig26, await fx("b-03"));
    fake.failDownloads(id, 4); // the client retries 3x per attempt; the 4th failure costs one job attempt
    await sync("changes");
    const r = await fileRow("retry-me.jpg");
    expect(r.status).toBe("imported");
    expect(r.attempts).toBe(2);
  });

  test("a persistent failure ends on the failed list (dead letter) and can be retried by an administrator", async () => {
    const id = fake.addFile("stuck.jpg", ids.orig26, await fx("b-04"));
    fake.failDownloads(id, 1000);
    await sync("changes");
    const r = await fileRow("stuck.jpg");
    expect(r.status).toBe("failed");
    expect(r.attempts).toBe(5);
    const dead = await app.db.query("select 1 from jobs where type = 'drive_import' and status = 'failed' and payload->>'$.fileId' = $1", [r.id]);
    expect(dead.length).toBe(1);
    const mon = await call(admin, "sync");
    expect(mon.body.failed.map((f: { name: string }) => f.name)).toContain("stuck.jpg");
    fake.state.faults.downloadFail.delete(id);
    const retry = await call(admin, "files/retry", "POST", { id: r.id });
    expect(retry.body.retried).toBe(1);
    await app.worker.drain();
    expect((await fileRow("stuck.jpg")).status).toBe("imported");
  });

  test("an expired access token is refreshed automatically", async () => {
    fake.expireAccessTokens();
    const refreshes = () => fake.countRequests((r) => r.path === "/token");
    const before = refreshes();
    fake.addFile("after-expiry.jpg", ids.orig26, await fx("a-02"));
    await sync("changes");
    expect(refreshes()).toBe(before + 1);
    expect((await fileRow("after-expiry.jpg")).status).toBe("imported");
  });

  test("API quota exhaustion is reported as such", async () => {
    fake.state.faults.quota = true;
    const t = await call(admin, "test", "POST");
    fake.state.faults.quota = false;
    const drive = t.body.checks.find((c: { id: string }) => c.id === "drive");
    expect(t.body.ok).toBe(false);
    expect(drive.message).toMatch(/^API quota exceeded/);
  });

  test("an inaccessible folder is reported, and its photos are not deleted because of it", async () => {
    fake.hide(ids.orig25);
    const t = await call(admin, "test", "POST");
    expect(t.body.checks.find((c: { id: string }) => c.id === "folders")).toMatchObject({ ok: false, code: "folder_inaccessible" });
    const before = (await app.db.query("select 1 from drive_files where status = 'imported'")).length;
    await sync("full");
    expect((await app.db.query("select 1 from drive_files where status = 'imported'")).length).toBe(before);
    delete fake.state.files.get(ids.orig25)!.hidden;
  });

  test("work interrupted by a restart is picked up again", async () => {
    // Simulates a crash mid-import: the job is 'running' and the file 'downloading' when the process dies.
    const id = fake.addFile("interrupted.jpg", ids.orig26, await fx("b-01"));
    await call(admin, "sync", "POST", { mode: "changes" });
    await app.worker.tick(); // the discovery runs; the import is queued
    const r = await fileRow("interrupted.jpg");
    await app.db.query("update jobs set status = 'running', attempts = 1 where payload->>'$.fileId' = $1", [r.id]);
    await app.db.query("update drive_files set status = 'downloading' where id = $1", [r.id]);
    await recoverAfterRestart(app.db); // what createApp runs on start-up
    await app.worker.drain();
    expect((await fileRow("interrupted.jpg")).status).toBe("imported");
    expect(fake.state.files.get(id)).toBeTruthy();
  });

  test("revoked access stops synchronization and asks for reconnection; Test says Access revoked", async () => {
    fake.revokeAll();
    const t = await call(admin, "test", "POST");
    expect(t.body.checks.find((c: { id: string }) => c.id === "refresh")).toMatchObject({ ok: false, code: "revoked" });
    expect(t.body.checks.find((c: { id: string }) => c.id === "refresh").message).toMatch(/^Access revoked/);
    const s = await call(admin, "");
    expect(s.body.connection.status).toBe("needs_reauth");
    const photos = (await app.db.query("select 1 from photos where source = 'drive'")).length;
    await call(admin, "sync", "POST", { mode: "changes" });
    await app.worker.drain();
    expect((await app.db.query("select 1 from photos where source = 'drive'")).length).toBe(photos);
  });

  test("reconnecting keeps folder mappings and import history", async () => {
    const r = await connect(admin);
    expect(r.back!.searchParams.get("drive")).toBe("connected");
    expect((await call(admin, "mappings")).body.mappings.length).toBe(2);
    await sync("changes");
    expect((await call(admin, "")).body.connection.status).toBe("connected");
  });
});

describe("settings, logs and disconnect", () => {
  test("synchronization settings are validated and saved", async () => {
    expect((await call(admin, "settings", "PUT", { intervalMinutes: 0 })).status).toBe(400);
    expect((await call(admin, "settings", "PUT", { surprise: true })).status).toBe(400);
    const r = await call(admin, "settings", "PUT", { intervalMinutes: 15, maxConcurrent: 3, autoPublish: false });
    expect(r.body).toMatchObject({ intervalMinutes: 15, maxConcurrent: 3, autoPublish: false });
    fake.addFile("review-me.jpg", ids.orig26, await fx("a-05")); // a-05 exists only in Processed Photos, never imported
    await sync("changes");
    const f = await fileRow("review-me.jpg");
    const [p] = await app.db.query<{ published: boolean }>("select published from photos where id = $1", [f.photo_id]);
    expect(p.published).toBe(false);
    await call(admin, "settings", "PUT", { autoPublish: true });
  });

  test("connection logs show pipeline events and configuration changes", async () => {
    const r = await call(admin, "logs?limit=1000");
    const events = new Set(r.body.sync.map((l: { event: string }) => l.event));
    for (const e of ["file.new", "import.done", "import.duplicate", "file.duplicate", "file.unsupported", "import.invalid", "file.removed", "import.failed", "sync.done"]) expect(events, e).toContain(e);
    const actions = new Set(r.body.audit.map((a: { action: string }) => a.action));
    for (const a of ["integration.credentials.save", "integration.connected", "integration.test", "drive.mapping.auto", "drive.settings.update"]) expect(actions, a).toContain(a);
  });

  test("Disconnect revokes the token at Google, deletes the stored tokens and keeps the photos", async () => {
    const photos = (await app.db.query("select 1 from photos where source = 'drive'")).length;
    const [tok] = await app.db.query<{ connection_id: string; refresh_token_enc: Uint8Array }>("select connection_id, refresh_token_enc from sec_drive_tokens");
    const stored = decryptSecret(tok.refresh_token_enc, app.secrets.integrationKey, `drive:refresh:${tok.connection_id}`);
    expect(fake.state.refresh.get(stored)?.revoked).toBe(false);
    const r = await call(admin, "disconnect", "POST", {});
    expect(r.body.revoked).toBe(true);
    expect(fake.state.refresh.get(stored)?.revoked).toBe(true);
    expect((await app.db.query("select 1 from sec_drive_tokens")).length).toBe(0);
    expect((await call(admin, "")).body.connection).toBeNull();
    expect((await app.db.query("select 1 from photos where source = 'drive'")).length).toBe(photos);
    expect((await call(admin, "sync", "POST", {})).status).toBe(409);
  });

  test("no secret or token ever appears in API responses, logs or readable tables", async () => {
    const tokens = [...fake.state.refresh.keys(), ...fake.state.access.keys()];
    expect(tokens.length).toBeGreaterThan(3);
    const secrets = [SECRET, ...tokens];
    const haystacks = [...bodies, ...logs];
    for (const table of ["audit_log", "photo_sync_logs", "drive_connections", "drive_files", "drive_folders", "drive_sync_jobs", "jobs", "app_settings"]) {
      haystacks.push(JSON.stringify(await app.db.query(`select * from ${table}`)));
    }
    for (const s of secrets) for (const h of haystacks) expect(h.includes(s)).toBe(false);
    expect(bodies.length).toBeGreaterThan(50);
  });

  test("Clear Configuration removes the saved credentials", async () => {
    const r = await call(admin, "credentials", "DELETE");
    expect(r.status).toBe(200);
    expect((await app.db.query("select 1 from sec_integration_credentials")).length).toBe(0);
    expect((await call(admin, "")).body.configured).toBe(false);
  });
});
