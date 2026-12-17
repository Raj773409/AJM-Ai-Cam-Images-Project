import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { readFile } from "node:fs/promises";
import * as rawPublic from "../lib/server/handlers/public";
import * as rawAdmin from "../lib/server/handlers/admin";
import { errorResponse } from "../lib/server/http";
import { decryptEmbedding } from "../lib/server/crypto";
import { purgeExpired } from "../lib/server/retention";
import { Browser, selfieForm, testApp } from "./helpers";

/** Same error-to-response mapping the Next.js route wrapper applies. */
function routed<T extends Record<string, unknown>>(mod: T): T {
  return Object.fromEntries(Object.entries(mod).map(([k, fn]) => [k, typeof fn === "function" ? (...args: unknown[]) => Promise.resolve().then(() => (fn as (...a: unknown[]) => Promise<Response>)(...args)).catch(errorResponse) : fn])) as T;
}
const h = routed(rawPublic);
const admin = routed(rawAdmin);
type TestApp = Awaited<ReturnType<typeof testApp>>;
let app: TestApp;
const selfieA = () => readFile("tests/fixtures/selfie-a.jpg");
const fixtureIds = new Map<string, string>(); // fixture name -> photo id

async function consent(b: Browser) {
  const res = b.keep(await h.grantConsent(app, b.json("/api/consent", "POST", { agree: true, ageConfirmed: true, policyVersion: app.cfg.policyVersion })));
  expect(res.status).toBe(201);
}

/** Runs a full visitor search and returns its id and final status. */
async function search(b: Browser, bytes: Uint8Array, type = "image/jpeg") {
  const res = b.keep(await h.startSearch(app, b.req("/api/search", { method: "POST", body: selfieForm(bytes, type) })));
  const body = await res.json();
  if (res.status >= 400) return { res, body };
  await app.worker.drain();
  const status = await (await h.searchStatus(app, b.req(`/api/search/${body.id}`), { id: body.id })).json();
  return { res, body, status };
}

async function results(b: Browser, id: string, query = "") {
  return (await h.searchResults(app, b.req(`/api/search/${id}/results${query}`), { id })).json();
}

beforeAll(async () => {
  app = await testApp({ rateLimit: { searchPerWindow: 40, consentPerWindow: 100, zipPerWindow: 20, windowMs: 900_000 } });
  const rows = await app.db.query<{ id: string; original_name: string }>("select id, original_name from photos");
  rows.forEach((r) => fixtureIds.set(r.original_name.replace(/\.(jpg|webp)$/, "").replace(/-1920$/, ""), r.id));
});
afterAll(async () => { await app?.dispose(); });

describe("indexing event photos", () => {
  test("every demo photo is processed, people photos have faces, decorations have none", async () => {
    const rows = await app.db.query<{ original_name: string; status: string; face_count: number }>("select original_name, status, face_count from photos order by original_name");
    expect(rows.length).toBe(20);
    expect(rows.filter((r) => r.status === "failed")).toEqual([]);
    for (const r of rows) {
      // a-02 is a 165 px wide crop whose subject is 22 px tall: below INDEX_MIN_FACE_PX (24), so it is deliberately not indexed.
      if (r.original_name === "a-02.jpg") { expect(r.status).toBe("no_faces"); continue; }
      if (/^[ab]-/.test(r.original_name)) { expect(r.status, r.original_name).toBe("indexed"); expect(r.face_count).toBeGreaterThan(0); }
      if (/^(n-|m-)/.test(r.original_name)) { expect(r.status, r.original_name).toBe("no_faces"); }
    }
  });
  test("group photos produce one face record per person", async () => {
    const [b02] = await app.db.query<{ face_count: number }>("select face_count from photos where original_name = 'b-02.jpg'");
    expect(b02.face_count).toBeGreaterThanOrEqual(3);
  });
  test("templates are stored encrypted, bound to their row, and only in the biometric schema", async () => {
    const faces = await app.db.query<{ id: string; photo_id: string; embedding_enc: Uint8Array }>("select id, photo_id, embedding_enc from bio_faces limit 5");
    for (const f of faces) {
      expect(f.embedding_enc.length).toBe(540);
      const v = decryptEmbedding(f.embedding_enc, app.secrets.biometricKey, `${f.id}:${f.photo_id}`);
      expect(Math.hypot(...v)).toBeCloseTo(1, 4);
      expect(() => decryptEmbedding(f.embedding_enc, app.secrets.biometricKey, `${faces[faces.length - 1 === 0 ? 0 : 1].id}:x`)).toThrow();
    }
    // Biometric columns live only in bio_* tables (MySQL has no schemas inside a database: the prefix stands in for one).
    const publicCols = await app.db.query<{ table_name: string; column_name: string }>("select table_name, column_name from information_schema.columns where table_schema = database() and table_name not like 'bio\\_%' and (column_name like '%embedding%' or column_name = 'score')");
    expect(publicCols).toEqual([]);
    const plain = await app.db.query("select 1 from information_schema.columns where table_schema = database() and column_name = 'embedding'");
    expect(plain).toEqual([]); // no plaintext vector column anywhere
  });
  test("an exact duplicate upload is detected", async () => {
    const [album] = await app.db.query<{ id: string }>("select id from albums where slug = 'fellowship'");
    const { ingestPhoto } = await import("../lib/server/photos");
    const r = await ingestPhoto(app, album.id, "again.jpg", await readFile("tests/fixtures/events/b-02.jpg"));
    expect(r.status).toBe("duplicate");
  });
  test("a corrupt upload is rejected without a database row", async () => {
    const [album] = await app.db.query<{ id: string }>("select id from albums limit 1");
    const { ingestPhoto } = await import("../lib/server/photos");
    const r = await ingestPhoto(app, album.id, "broken.jpg", Buffer.from("not an image at all"));
    expect(r.status).toBe("invalid");
    expect(await app.db.query("select 1 from photos where original_name = 'broken.jpg'")).toEqual([]);
  });
});

describe("consent enforcement", () => {
  test("search is refused without consent", async () => {
    const b = new Browser("10.1.0.1");
    const res = await h.startSearch(app, b.req("/api/search", { method: "POST", body: selfieForm(await selfieA()) }));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("consent_required");
  });
  test("consent must be explicit, adult and for the current policy", async () => {
    const b = new Browser("10.1.0.2");
    expect((await h.grantConsent(app, b.json("/api/consent", "POST", { agree: false, ageConfirmed: true, policyVersion: app.cfg.policyVersion }))).status).toBe(400);
    const minor = await h.grantConsent(app, b.json("/api/consent", "POST", { agree: true, ageConfirmed: false, policyVersion: app.cfg.policyVersion }));
    expect(minor.status).toBe(403);
    expect((await minor.json()).error).toBe("age_required");
    expect((await h.grantConsent(app, b.json("/api/consent", "POST", { agree: true, ageConfirmed: true, policyVersion: "old" }))).status).toBe(409);
  });
  test("a forged or withdrawn consent cookie does not work", async () => {
    const b = new Browser("10.1.0.3");
    await consent(b);
    const real = b.cookies.get("ajm_consent")!;
    b.cookies.set("ajm_consent", `${real.split(".")[0]}.forged-token`);
    expect((await h.startSearch(app, b.req("/api/search", { method: "POST", body: selfieForm(await selfieA()) }))).status).toBe(403);
    b.cookies.set("ajm_consent", real);
    b.keep(await h.withdrawConsent(app, b.req("/api/consent", { method: "DELETE" })));
    b.cookies.set("ajm_consent", real);
    expect((await h.startSearch(app, b.req("/api/search", { method: "POST", body: selfieForm(await selfieA()) }))).status).toBe(403);
  });
});

describe("matching", () => {
  let b: Browser;
  let id: string;
  beforeAll(async () => {
    b = new Browser("10.2.0.1");
    await consent(b);
    const r = await search(b, await selfieA());
    expect(r.res.status).toBe(202);
    id = r.body.id;
  });

  test("returns ranked matches across albums, including group photos", async () => {
    const s = await (await h.searchStatus(app, b.req(`/api/search/${id}`), { id })).json();
    expect(s.status).toBe("completed");
    expect(s.matches).toBeGreaterThanOrEqual(5);
    const r = await results(b, id);
    const names = new Map([...fixtureIds].map(([k, v]) => [v, k]));
    const found = r.photos.map((p: { id: string }) => names.get(p.id));
    for (const expected of ["a-santa", "a-lightbox", "b-01", "b-05", "b-02"]) expect(found).toContain(expected);
    expect(found.filter((n: string) => n.startsWith("n-") || n.startsWith("m-"))).toEqual([]);
    const order = { strong: 0, likely: 1, possible: 2 } as Record<string, number>;
    const tiers = r.photos.map((p: { tier: string }) => order[p.tier]);
    expect([...tiers].sort()).toEqual(tiers); // strong before likely
    expect(r.albums.length).toBeGreaterThanOrEqual(2);
  });
  test("responses never contain scores or templates", async () => {
    const text = JSON.stringify(await results(b, id, "?include=possible")) + JSON.stringify(await (await h.searchStatus(app, b.req(`/api/search/${id}`), { id })).json());
    expect(text).not.toMatch(/score|embedding|token_hash|selfie/i);
  });
  test("possible matches are only included on request", async () => {
    const strict = await results(b, id);
    const all = await results(b, id, "?include=possible");
    expect(all.photos.length).toBeGreaterThanOrEqual(strict.photos.length);
    expect(strict.photos.every((p: { tier: string }) => p.tier !== "possible")).toBe(true);
  });
  test("pagination returns every result exactly once", async () => {
    const all = await results(b, id, "?include=possible");
    const seen: string[] = [];
    let cursor: string | null = "";
    while (cursor !== null) {
      const page: { photos: { id: string }[]; nextCursor: string | null } = await results(b, id, `?include=possible&limit=2${cursor ? `&cursor=${cursor}` : ""}`);
      seen.push(...page.photos.map((p) => p.id));
      cursor = page.nextCursor;
    }
    expect(seen).toEqual(all.photos.map((p: { id: string }) => p.id));
  });
  test("a double submit of the same selfie reuses the search", async () => {
    const res = b.keep(await h.startSearch(app, b.req("/api/search", { method: "POST", body: selfieForm(await selfieA()) })));
    expect(await res.json()).toMatchObject({ id, deduplicated: true });
  });
  test("results belong to the browser that ran the search", async () => {
    const other = new Browser("10.2.0.9");
    expect((await h.searchResults(app, other.req(`/api/search/${id}/results`), { id })).status).toBe(404);
    expect((await h.searchStatus(app, other.req(`/api/search/${id}`), { id })).status).toBe(404);
  });

  test("ZIP download contains only photos the visitor may see", async () => {
    const r = await results(b, id);
    const allowed = r.photos.slice(0, 3).map((p: { id: string }) => p.id);
    const [hidden] = await app.db.query<{ id: string }>("select p.id from photos p join albums a on a.id = p.album_id where a.visibility = 'match_only' and p.id not in ($1) and p.id not in (select photo_id from bio_search_results where session_id = $2) limit 1", [allowed, id]);
    const ids = hidden ? [...allowed, hidden.id] : allowed;
    const res = await h.downloadZip(app, b.json("/api/download", "POST", { photoIds: ids }));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-photo-count")).toBe(String(allowed.length));
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.length).toBe(Number(res.headers.get("content-length")));
    expect(buf.readUInt32LE(0)).toBe(0x04034b50);
    expect(buf.readUInt16LE(buf.length - 22 + 10)).toBe(allowed.length);
  });
  test("single download sends the full-size JPEG as an attachment and is logged", async () => {
    const r = await results(b, id);
    const pid = r.photos[0].id;
    const res = await h.photo(app, b.req(`/api/photos/${pid}/full?download=1`), { id: pid, variant: "full" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment/);
    const [{ n }] = await app.db.query<{ n: number }>("select count(*) as n from download_events where kind = 'single'");
    expect(n).toBeGreaterThan(0);
  });
});

describe("photo authorization", () => {
  test("public photos are open, match-only photos are not", async () => {
    const anon = new Browser("10.3.0.1");
    const pub = fixtureIds.get("a-01")!;
    const priv = fixtureIds.get("b-02")!;
    expect((await h.photo(app, anon.req(`/api/photos/${pub}/thumb`), { id: pub, variant: "thumb" })).status).toBe(200);
    expect((await h.photo(app, anon.req(`/api/photos/${priv}/thumb`), { id: priv, variant: "thumb" })).status).toBe(404);
    expect((await h.photo(app, anon.req(`/api/photos/${priv}/full`), { id: priv, variant: "full" })).status).toBe(404);
    expect((await h.photo(app, anon.req(`/api/photos/x/thumb`), { id: "../../etc/passwd", variant: "thumb" })).status).toBe(404);
    expect((await h.photo(app, anon.req(`/api/photos/${pub}/raw`), { id: pub, variant: "raw" })).status).toBe(404);
    // Phase 3: the unchanged original is a real variant, under the same authorization as every other size.
    expect((await h.photo(app, anon.req(`/api/photos/${pub}/original`), { id: pub, variant: "original" })).status).toBe(200);
    expect((await h.photo(app, anon.req(`/api/photos/${priv}/original`), { id: priv, variant: "original" })).status).toBe(404);
  });
  test("manual gallery lists only public albums", async () => {
    const res = await (await h.gallery(app, new Browser().req("/api/gallery?limit=60"))).json();
    const privateIds = (await app.db.query<{ id: string }>("select p.id from photos p join albums a on a.id = p.album_id where a.visibility <> 'public'")).map((r) => r.id);
    expect(res.photos.length).toBe(14);
    expect(res.photos.filter((p: { id: string }) => privateIds.includes(p.id))).toEqual([]);
    const ev = await (await h.listEvents(app)).json();
    expect(ev.events[0].albums.map((a: { title: string }) => a.title)).toEqual(["Christmas Service", "Decorations"]);
  });
  test("admin endpoints require the admin session", async () => {
    const anon = new Browser("10.3.0.2");
    expect((await admin.overview(app, anon.req("/api/admin/overview"))).status).toBe(401);
    expect((await admin.biometric(app, anon.json("/api/admin/biometric", "POST", { action: "purge_searches" }))).status).toBe(401);
  });
});

describe("selfie validation", () => {
  let b: Browser;
  beforeAll(async () => { b = new Browser("10.4.0.1"); await consent(b); });
  test("a photo without a face reports no_face", async () => {
    const r = await search(b, await readFile("tests/fixtures/events/n-m-lights.jpg"));
    expect(r.status.status).toBe("no_face");
  });
  test("an invalid image is rejected, not crashed on", async () => {
    const r = await search(b, Buffer.from("GIF89a this is not really an image"));
    expect(r.status.status).toBe("rejected");
    expect(r.status.error).toBe("invalid_image");
  });
  test("a tiny, blurred face is rejected with guidance", async () => {
    const sharp = (await import("sharp")).default;
    const tiny = await sharp(await selfieA()).resize(90).blur(2).jpeg().toBuffer();
    const r = await search(b, tiny);
    expect(r.status.status).toBe("rejected");
    expect(r.status.issues.length).toBeGreaterThan(0);
  });
  test("wrong type and oversize uploads are refused before processing", async () => {
    const big = Buffer.alloc(app.cfg.maxSelfieBytes + 1);
    expect((await search(b, big)).res.status).toBe(413);
    expect((await search(b, Buffer.from("hello"), "text/plain")).res.status).toBe(415);
  });
});

describe("deletion and retention", () => {
  test("a visitor can delete their search; results and access disappear", async () => {
    const b = new Browser("10.5.0.1");
    await consent(b);
    const { body } = await search(b, await selfieA());
    const r = await results(b, body.id);
    const priv = r.photos.find((p: { albumId: string; album: string }) => p.album === "Fellowship" || p.album === "Family & Friends").id;
    expect((await h.photo(app, b.req(`/api/photos/${priv}/thumb`), { id: priv, variant: "thumb" })).status).toBe(200);
    const del = b.keep(await h.deleteSearch(app, b.req(`/api/search/${body.id}`, { method: "DELETE" }), { id: body.id }));
    expect(del.status).toBe(200);
    expect(await app.db.query("select 1 from bio_search_results where session_id = $1", [body.id])).toEqual([]);
    const [row] = await app.db.query<{ status: string; selfie_hmac: string | null; token_hash: string }>("select status, selfie_hmac, token_hash from search_sessions where id = $1", [body.id]);
    expect(row).toEqual({ status: "deleted", selfie_hmac: null, token_hash: "" });
    expect((await h.photo(app, b.req(`/api/photos/${priv}/thumb`), { id: priv, variant: "thumb" })).status).toBe(404);
  });
  test("expired searches are purged by the retention job", async () => {
    const b = new Browser("10.5.0.2");
    await consent(b);
    const { body } = await search(b, await selfieA());
    await app.db.query("update search_sessions set expires_at = now() - interval 1 minute where id = $1", [body.id]);
    await purgeExpired(app);
    expect(await app.db.query("select 1 from bio_search_results where session_id = $1", [body.id])).toEqual([]);
    const [row] = await app.db.query<{ status: string }>("select status from search_sessions where id = $1", [body.id]);
    expect(row.status).toBe("completed"); // outcome kept for statistics, data gone
    expect((await h.searchResults(app, b.req(`/api/search/${body.id}/results`), { id: body.id })).status).toBe(404);
  });
});

describe("admin", () => {
  const a = new Browser("10.6.0.1");
  test("wrong password is refused, right password signs in", async () => {
    expect((await admin.login(app, a.json("/api/admin/session", "POST", { password: "nope" }))).status).toBe(401);
    expect(a.keep(await admin.login(app, a.json("/api/admin/session", "POST", { password: app.secrets.adminPassword }))).status).toBe(200);
  });
  test("overview reports index, queue and search health without biometric data", async () => {
    const o = await (await admin.overview(app, a.req("/api/admin/overview"))).json();
    expect(o.faces).toBeGreaterThan(20);
    expect(o.photos.indexed).toBe(14);
    expect(o.queue.done).toBeGreaterThanOrEqual(20);
    expect(o.searches.latencyMs.samples).toBeGreaterThan(0);
    expect(JSON.stringify(o)).not.toMatch(/embedding|selfie_hmac|token/);
  });
  test("a failed job can be retried", async () => {
    const [p] = await app.db.query<{ id: string }>("select id from photos where original_name = 'b-01.jpg'");
    await app.db.query("insert into jobs (type, payload, status, attempts, error, finished_at) values ('index_photo', $1, 'failed', 3, 'simulated failure', now())", [JSON.stringify({ photoId: p.id })]);
    const o = await (await admin.overview(app, a.req("/api/admin/overview"))).json();
    expect(o.failedJobs.some((j: { error: string }) => j.error === "simulated failure")).toBe(true);
    const r = await (await admin.jobs(app, a.json("/api/admin/jobs", "POST", { action: "retry" }))).json();
    expect(r.retried).toBe(1);
    await app.worker.drain();
    const [after] = await app.db.query<{ status: string }>("select status from photos where id = $1", [p.id]);
    expect(after.status).toBe("indexed");
  });
  test("deleting an album's face data removes it from search; re-indexing restores it", async () => {
    const [album] = await app.db.query<{ id: string }>("select id from albums where slug = 'family-friends'");
    const r = await (await admin.biometric(app, a.json("/api/admin/biometric", "POST", { action: "delete_faces", scope: "album", id: album.id }))).json();
    expect(r.photos).toBe(3);
    expect(r.faces).toBeGreaterThan(0);
    const [{ n }] = await app.db.query<{ n: number }>("select count(*) as n from bio_faces f join photos p on p.id = f.photo_id where p.album_id = $1", [album.id]);
    expect(n).toBe(0);
    const b = new Browser("10.6.0.2");
    await consent(b);
    const { body } = await search(b, await selfieA());
    const res = await results(b, body.id, "?include=possible");
    expect(res.photos.filter((p: { album: string }) => p.album === "Family & Friends")).toEqual([]);
    const re = await (await admin.biometric(app, a.json("/api/admin/biometric", "POST", { action: "reindex_excluded" }))).json();
    expect(re.queued).toBe(3);
    await app.worker.drain();
  });
  test("deleting all face data needs a typed confirmation and leads to no-match results", async () => {
    expect((await admin.biometric(app, a.json("/api/admin/biometric", "POST", { action: "delete_faces", scope: "all" }))).status).toBe(400);
    const r = await (await admin.biometric(app, a.json("/api/admin/biometric", "POST", { action: "delete_faces", scope: "all", confirm: "DELETE ALL FACE DATA" }))).json();
    expect(r.faces).toBeGreaterThan(0);
    expect(await app.db.query("select 1 from bio_faces")).toEqual([]);
    const b = new Browser("10.6.0.3");
    await consent(b);
    const s = await search(b, await selfieA());
    expect(s.status.status).toBe("no_match");
    expect(s.status.matches).toBe(0);
    const [{ n }] = await app.db.query<{ n: number }>("select count(*) as n from audit_log where action like 'biometric.%'");
    expect(n).toBeGreaterThanOrEqual(3);
  });
});

describe("abuse limits", () => {
  test("face searches are rate limited per address", async () => {
    const b = new Browser("10.9.9.9");
    await consent(b);
    let limited: Response | null = null;
    for (let i = 0; i < app.cfg.rateLimit.searchPerWindow + 2 && !limited; i++) {
      const res = await h.startSearch(app, b.req("/api/search", { method: "POST", body: selfieForm(Buffer.from(`not-an-image-${i}`)) }));
      if (res.status === 429) limited = res;
    }
    expect(limited).not.toBeNull();
    expect(Number(limited!.headers.get("retry-after"))).toBeGreaterThan(0);
    await app.worker.drain();
  });
});
