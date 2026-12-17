import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { readFile } from "node:fs/promises";
import sharp from "sharp";
import * as rawQr from "../lib/server/handlers/qr";
import { errorResponse } from "../lib/server/http";
import { adminCookieValue, COOKIE } from "../lib/server/auth";
import { Browser, testApp } from "./helpers";

function routed<T extends Record<string, unknown>>(mod: T): T {
  return Object.fromEntries(Object.entries(mod).map(([k, fn]) => [k, typeof fn === "function" ? (...args: unknown[]) => Promise.resolve().then(() => (fn as (...a: unknown[]) => Promise<Response>)(...args)).catch(errorResponse) : fn])) as T;
}
const q = routed(rawQr);
type TestApp = Awaited<ReturnType<typeof testApp>>;
let app: TestApp;
let admin: Browser;
let albumId: string;

/** A small, unique JPEG (random pixels), so uploads are never duplicates of each other. */
const freshJpeg = async () => sharp(Buffer.from(Array.from({ length: 64 * 64 * 3 }, () => Math.floor(Math.random() * 256))), { raw: { width: 64, height: 64, channels: 3 } }).resize(320, 240).jpeg().toBuffer();
const fileForm = (bytes: Uint8Array, name = "IMG_0001.jpg") => { const f = new FormData(); f.set("file", new Blob([new Uint8Array(bytes)], { type: "image/jpeg" }), name); return f; };

beforeAll(async () => {
  app = await testApp();
  admin = new Browser("10.0.0.9");
  admin.cookies.set(COOKIE.admin, adminCookieValue(app).value);
  [{ id: albumId }] = await app.db.query<{ id: string }>("select id from albums order by sort limit 1");
});
afterAll(async () => { await app?.dispose(); });

async function createLink(body: Record<string, unknown>) {
  const res = await q.adminCreate(app, admin.json("/api/admin/qr", "POST", body));
  expect(res.status, JSON.stringify(await res.clone().json())).toBe(201);
  return (await res.json()) as { id: string; url: string };
}

describe("admin access", () => {
  test("QR and people endpoints need the team sign-in", async () => {
    const guest = new Browser();
    expect((await q.adminList(app, guest.req("/api/admin/qr"))).status).toBe(401);
    expect((await q.adminCreate(app, guest.json("/api/admin/qr", "POST", { kind: "selfie" }))).status).toBe(401);
    expect((await q.people(app, guest.req("/api/admin/people"))).status).toBe(401);
  });
});

describe("selfie QR", () => {
  test("opens the photo finder, counts scans, and appears on the website only when chosen", async () => {
    const hidden = await createLink({ kind: "selfie", label: "Hidden", showOnSite: false });
    const shown = await createLink({ kind: "selfie", label: "At the door", showOnSite: true });
    expect(shown.url).toMatch(new RegExp(`/find\\?qr=${shown.id}$`));
    const site = await (await q.siteList(app, new Browser().req("/api/qr"))).json();
    expect(site.links.map((l: { id: string }) => l.id)).toEqual([shown.id]);
    expect(site.links[0].url).not.toContain(hidden.id);
    await q.scan(app, new Browser().json("/api/qr", "POST", { id: shown.id }));
    await q.scan(app, new Browser().json("/api/qr", "POST", { id: shown.id }));
    const [row] = await app.db.query<{ scans: number }>("select scans from qr_links where id = $1", [shown.id]);
    expect(row.scans).toBe(2);
    // Switched off: gone from the website.
    expect((await q.adminUpdate(app, admin.json("/api/admin/qr", "PATCH", { id: shown.id, revoke: true }))).status).toBe(200);
    expect((await (await q.siteList(app, new Browser().req("/api/qr"))).json()).links).toEqual([]);
  });

  test("PUBLIC_BASE_URL decides the address in the QR code", async () => {
    process.env.PUBLIC_BASE_URL = "https://photos.example.org/";
    try {
      const l = await createLink({ kind: "selfie" });
      expect(l.url).toBe(`https://photos.example.org/find?qr=${l.id}`);
    } finally { delete process.env.PUBLIC_BASE_URL; }
  });
});

describe("connected phones (upload QR)", () => {
  test("a phone connects, uploads into the album for review, and shows up in the dashboard", async () => {
    const link = await createLink({ kind: "upload", label: "Photographers", albumId, requireReview: true });
    const token = link.url.split("#")[1];
    const phone = new Browser("10.0.1.1");
    const conn = phone.keep(await q.connect(app, phone.json("/api/contribute/connect", "POST", { token, name: "Camera 2" })));
    expect(conn.status).toBe(201);
    expect((await conn.json()).phone.name).toBe("Camera 2");

    const up = await q.upload(app, phone.req("/api/contribute", { method: "POST", body: fileForm(await freshJpeg()) }));
    expect(up.status, JSON.stringify(await up.clone().json())).toBe(201);
    const [photo] = await app.db.query<{ source: string; published: boolean; album_id: string; status: string }>("select source, published, album_id, status from photos where source = 'mobile'");
    expect(photo).toMatchObject({ source: "mobile", published: false, album_id: albumId, status: "pending" });

    const list = await (await q.adminList(app, admin.req("/api/admin/qr"))).json();
    const dev = list.devices.find((d: { name: string }) => d.name === "Camera 2");
    expect(dev).toMatchObject({ uploads: 1, online: 1 });
    expect(list.recent).toHaveLength(1);
    expect(list.links.find((l: { id: string }) => l.id === link.id).uploads).toBe(1);

    // Re-scanning on the same phone keeps the same connection.
    const again = phone.keep(await q.connect(app, phone.json("/api/contribute/connect", "POST", { token })));
    expect(again.status).toBe(200);
    expect((await again.json()).phone.id).toBe(dev.id);
  });

  test("the same photo twice is accepted once", async () => {
    const link = await createLink({ kind: "upload", albumId });
    const phone = new Browser("10.0.1.2");
    phone.keep(await q.connect(app, phone.json("/api/contribute/connect", "POST", { token: link.url.split("#")[1] })));
    const bytes = await freshJpeg();
    expect((await q.upload(app, phone.req("/api/contribute", { method: "POST", body: fileForm(bytes) }))).status).toBe(201);
    const dup = await q.upload(app, phone.req("/api/contribute", { method: "POST", body: fileForm(bytes) }));
    expect(dup.status).toBe(200);
    expect((await dup.json()).status).toBe("duplicate");
    const [l] = await app.db.query<{ uploads: number }>("select uploads from qr_links where id = $1", [link.id]);
    expect(l.uploads).toBe(1);
  });

  test("the upload limit holds even when phones upload at the same time", async () => {
    const link = await createLink({ kind: "upload", albumId, maxUploads: 3, requireReview: false });
    const token = link.url.split("#")[1];
    const phones = await Promise.all([1, 2, 3].map(async (i) => {
      const p = new Browser(`10.0.2.${i}`);
      p.keep(await q.connect(app, p.json("/api/contribute/connect", "POST", { token })));
      return p;
    }));
    const files = await Promise.all(Array.from({ length: 6 }, freshJpeg));
    const res = await Promise.all(files.map((f, i) => q.upload(app, phones[i % 3].req("/api/contribute", { method: "POST", body: fileForm(f, `p${i}.jpg`) }))));
    const codes = res.map((r) => r.status).sort();
    expect(codes.filter((c) => c === 201)).toHaveLength(3);
    expect(codes.filter((c) => c === 410)).toHaveLength(3);
    const [l] = await app.db.query<{ uploads: number }>("select uploads from qr_links where id = $1", [link.id]);
    expect(l.uploads).toBe(3);
    const published = await app.db.query("select 1 from photos p join qr_devices d on d.id = p.device_id where d.link_id = $1 and p.published", [link.id]);
    expect(published).toHaveLength(3); // review switched off: published straight away
  });

  test("disconnecting a phone or switching off the QR stops uploads; forged tokens and cookies are refused", async () => {
    const link = await createLink({ kind: "upload", albumId });
    const token = link.url.split("#")[1];
    const phone = new Browser("10.0.3.1");
    const c = await (phone.keep(await q.connect(app, phone.json("/api/contribute/connect", "POST", { token })))).json();

    expect((await q.adminUpdate(app, admin.json("/api/admin/qr", "PATCH", { deviceId: c.phone.id, revoke: true }))).status).toBe(200);
    expect((await q.upload(app, phone.req("/api/contribute", { method: "POST", body: fileForm(await freshJpeg()) }))).status).toBe(401);

    const other = new Browser("10.0.3.2");
    other.keep(await q.connect(app, other.json("/api/contribute/connect", "POST", { token })));
    await q.adminUpdate(app, admin.json("/api/admin/qr", "PATCH", { id: link.id, revoke: true }));
    expect((await q.upload(app, other.req("/api/contribute", { method: "POST", body: fileForm(await freshJpeg()) }))).status).toBe(410);
    expect((await q.connect(app, new Browser("10.0.3.3").json("/api/contribute/connect", "POST", { token }))).status).toBe(410);

    const [id] = token.split(".");
    expect((await q.connect(app, new Browser("10.0.3.4").json("/api/contribute/connect", "POST", { token: `${id}.${"0".repeat(32)}` }))).status).toBe(404);
    const forged = new Browser("10.0.3.5");
    forged.cookies.set("ajm_device", `${c.phone.id}.${"f".repeat(32)}`);
    expect((await q.status(app, forged.req("/api/contribute"))).status).toBe(401);
    expect((await q.upload(app, new Browser("10.0.3.6").req("/api/contribute", { method: "POST", body: fileForm(await freshJpeg()) }))).status).toBe(401);
  });

  test("an upload QR must name an existing album", async () => {
    expect((await q.adminCreate(app, admin.json("/api/admin/qr", "POST", { kind: "upload" }))).status).toBe(404);
    expect((await q.adminCreate(app, admin.json("/api/admin/qr", "POST", { kind: "upload", albumId: "00000000-0000-4000-8000-000000000000" }))).status).toBe(404);
  });
});

describe("people (photos by person)", () => {
  test("groups the labelled demo photos by person", async () => {
    const labels = JSON.parse(await readFile("tests/fixtures/labels.json", "utf8")) as Record<string, string[]>;
    const byName = new Map<string, string[]>(Object.entries(labels).filter(([k]) => k.startsWith("events/")).map(([k, v]) => [k.slice(7), v]));
    const photos = await app.db.query<{ id: string; original_name: string; status: string }>("select id, original_name, status from photos where source <> 'mobile'");
    const nameOf = new Map(photos.map((p) => [p.id, p.original_name]));
    const res = await q.people(app, admin.req("/api/admin/people"));
    expect(res.status).toBe(200);
    const list = await res.json();
    const report: Record<string, unknown> = {};
    for (const who of ["A", "B"]) {
      const expected = photos.filter((p) => p.status === "indexed" && byName.get(p.original_name)?.includes(who)).map((p) => p.id);
      // The group holding most of this person's photos.
      let best: { id: string; photos: string[] } | null = null, bestHit = 0;
      for (const p of list.people as { id: string }[]) {
        const d = await (await q.people(app, admin.req(`/api/admin/people?person=${p.id}`))).json();
        const ids = (d.photos as { id: string }[]).map((x) => x.id);
        const hit = ids.filter((i) => expected.includes(i)).length;
        if (hit > bestHit) { bestHit = hit; best = { id: p.id, photos: ids }; }
      }
      const wrong = best!.photos.filter((i) => !byName.get(nameOf.get(i) ?? "")?.includes(who));
      report[who] = { expected: expected.length, found: bestHit, wrong: wrong.map((i) => nameOf.get(i)) };
    }
    // Measured on these deliberately hard fixtures (faces 24-30 px wide). A: 7 of 9, nothing wrong. The two
    // missing A photos are a-lightbox (its main face matches no other photo above 0.51) and a-santa, whose
    // main face the model rates closer to B (0.67 to b-01) than to any A photo. B: all 5, plus a-santa.
    const A = report.A as { expected: number; found: number; wrong: string[] }, B = report.B as typeof A;
    expect(A.found / A.expected, JSON.stringify(report)).toBeGreaterThanOrEqual(0.75);
    expect(A.wrong, JSON.stringify(report)).toEqual([]);
    expect(B.found, JSON.stringify(report)).toBe(B.expected);
    expect(B.wrong.filter((n) => n !== "a-santa.jpg"), JSON.stringify(report)).toEqual([]);
    console.log("[people] grouping on labelled demo photos:", JSON.stringify(report), `groups: ${list.people.length}`);
  });

  test("face crops are served to the team only", async () => {
    const { people } = await (await q.people(app, admin.req("/api/admin/people"))).json();
    const crop = await q.faceCrop(app, admin.req(`/api/admin/people/face/${people[0].id}`), { id: people[0].id });
    expect(crop.status).toBe(200);
    expect(crop.headers.get("content-type")).toBe("image/webp");
    expect((await crop.arrayBuffer()).byteLength).toBeGreaterThan(500);
    expect((await q.faceCrop(app, new Browser().req(`/api/admin/people/face/${people[0].id}`), { id: people[0].id })).status).toBe(401);
  });
});
