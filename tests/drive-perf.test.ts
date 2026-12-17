import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { cpus, tmpdir, totalmem } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { createApp, type App } from "../lib/server/app";
import { google } from "../lib/server/handlers/integrations";
import { errorResponse } from "../lib/server/http";
import { adminCookieValue, COOKIE } from "../lib/server/auth";
import { timing } from "../lib/server/google/client";
import { Browser, testDatabase } from "./helpers";
import { createFakeGoogle, type FakeGoogle } from "./support/fake-google.mjs";

/**
 * Drive synchronization performance, measured through the real backend: OAuth, discovery, the io worker lane at
 * different concurrency limits, the Changes API path and face indexing. Google is the local stand-in with an
 * artificial 30 ms delay on every Drive API request, so the figures include a network-like wait but not
 * Google's real latency, bandwidth or quotas. Results go to tests/results/drive-performance.json.
 */

const CLIENT_ID = "123456789012-ajmperfclientabcdefghij.apps.googleusercontent.com";
const SECRET = "GOCSPX-ajm-perf-secret-0123456789";
const REDIRECT = "http://localhost/api/admin/integrations/google/callback";
const N = Number(process.env.DRIVE_PERF_PHOTOS) || 60;
const LATENCY_MS = 30;
const results: Record<string, unknown> = {};
let photos: Buffer[] = [];
let fake: FakeGoogle;

beforeAll(async () => {
  timing.retryBaseMs = 5;
  vi.spyOn(console, "log").mockImplementation(() => {});
  // Synthetic event-sized JPEGs (3.8 MP, ~1 MB): gradients plus noise so they compress like photos.
  const make = async (i: number) => {
    const w = 2400, h = 1600;
    const noise = await sharp({ create: { width: w / 4, height: h / 4, channels: 3, background: "#000", noise: { type: "gaussian", mean: 128, sigma: 60 } } }).png().toBuffer();
    return sharp(noise).resize(w, h).modulate({ hue: (i * 37) % 360 }).jpeg({ quality: 88 }).withMetadata({ exif: { IFD0: { Make: "AJM perf", DateTime: "2026:12:24 19:30:00" } } }).toBuffer();
  };
  photos = await Promise.all(Array.from({ length: N + 1 }, (_, i) => make(i)));
}, 300_000);
afterAll(async () => {
  await fake?.close();
  vi.restoreAllMocks();
  await mkdir("tests/results", { recursive: true });
  await writeFile("tests/results/drive-performance.json", JSON.stringify({
    measuredAt: new Date().toISOString(),
    machine: { cpus: cpus().length, cpu: cpus()[0]?.model, memoryGb: Math.round(totalmem() / 2 ** 30), node: process.version, platform: process.platform },
    setup: { photos: N, photoBytesAvg: Math.round(photos.reduce((s, p) => s + p.length, 0) / photos.length), resolution: "2400x1600 JPEG", driveLatencyMsPerRequest: LATENCY_MS, google: "local stand-in (tests/support/fake-google.mjs)", database: "MySQL 8.4 (local server, one database per run)" },
    ...results
  }, null, 2));
});

async function call(app: App, b: Browser, p: string, method = "GET", body?: unknown) {
  const req = body === undefined ? b.req(`/api/admin/integrations/google/${p}`, { method }) : b.json(`/api/admin/integrations/google/${p}`, method, body);
  const res = await google(app, req, { path: p.split("?")[0] }).catch(errorResponse);
  return { status: res.status, location: res.headers.get("location"), body: res.status === 303 ? null : await res.json() };
}

async function until(app: App, sql: string, want: (n: number) => boolean, timeoutMs = 600_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const [{ n }] = await app.db.query<{ n: number }>(sql);
    if (want(n)) return;
    if (Date.now() > end) throw new Error(`timed out waiting for: ${sql} (last ${n})`);
    await new Promise((r) => setTimeout(r, 40));
  }
}

/** A fresh backend with the worker running, connected to a fresh fake Drive holding N photos in 3 event folders. */
async function setup(opts: { concurrency: number; faceIndexing: boolean; files?: Buffer[] }) {
  await fake?.close();
  fake = createFakeGoogle();
  await fake.listen();
  fake.addClient(CLIENT_ID, SECRET, [REDIRECT]);
  const root = fake.addFolder("AJM Drive");
  const events = fake.addFolder("Events", root);
  const files = opts.files ?? photos.slice(0, N);
  const folders = ["Christmas Celebration", "Carol Night", "New Year Prayer"].map((t) => fake.addFolder("Original Photos", fake.addFolder(t, events)));
  files.forEach((bytes, i) => fake.addFile(`IMG_${String(i).padStart(4, "0")}.jpg`, folders[i % 3], bytes));

  const dir = await mkdtemp(path.join(tmpdir(), "ajm-perf-"));
  const db = await testDatabase();
  const app = await createApp({
    startWorker: true, seed: false,
    cfg: { dataDir: dir, storageDir: path.join(dir, "storage"), databaseUrl: db.url, production: false, demoSeed: false, workerPollMs: 50, jobBackoffSeconds: 0,
      google: { overridden: true, authUrl: `${fake.url}/o/oauth2/v2/auth`, tokenUrl: `${fake.url}/token`, revokeUrl: `${fake.url}/revoke`, driveApi: `${fake.url}/drive/v3` } }
  });
  const b = new Browser("10.9.0.1");
  b.cookies.set(COOKIE.admin, adminCookieValue(app).value);
  await call(app, b, "settings", "PUT", { autoSync: false, maxConcurrent: opts.concurrency, faceIndexing: opts.faceIndexing, newAlbumVisibility: "public" });
  await call(app, b, "credentials", "PUT", { clientId: CLIENT_ID, clientSecret: SECRET, redirectUri: REDIRECT, rootFolderId: root });
  const start = await call(app, b, "connect", "POST", {});
  const back = new URL((await fetch(start.body.url, { redirect: "manual" })).headers.get("location")!);
  fake.state.faults.slowMs = LATENCY_MS;
  const t0 = performance.now();
  expect((await call(app, b, `callback${back.search}`)).location).toContain("drive=connected");
  const auto = await call(app, b, "mappings/auto", "POST", {});
  expect(auto.body.created).toHaveLength(3);
  return { app, b, dir, t0, files, folders, dispose: async () => { await app.close(); await db.drop(); await rm(dir, { recursive: true, force: true }); } };
}

const driveRequests = () => fake.countRequests((r: { path: string }) => r.path.startsWith("/drive/"));

test("import throughput at concurrency 1, 2 and 4 (face indexing off)", async () => {
  const runs: Record<string, unknown>[] = [];
  for (const concurrency of [1, 2, 4]) {
    const r = await setup({ concurrency, faceIndexing: false });
    const req0 = driveRequests();
    await until(r.app, "select count(*) as n from drive_files where status = 'imported'", (n) => n === N);
    const totalMs = performance.now() - r.t0;
    await r.app.worker.drain();
    const syncs = await r.app.db.query<{ mode: string; trigger: string; duration_ms: number; api_calls: number; files_seen: number }>("select mode, `trigger`, duration_ms, api_calls, files_seen from drive_sync_jobs where status = 'done' order by started_at");
    const [st] = await r.app.db.query<{ bytes: string }>("select coalesce(sum(size), 0) as bytes from drive_files where status = 'imported'");
    const stored = await readdir(path.join(r.dir, "storage"), { recursive: true });
    // The sync started by auto-mapping lists the three folders (the one at connect time ran before any mapping).
    const discovery = syncs.filter((s) => s.mode === "full").sort((a, b) => b.files_seen - a.files_seen)[0];
    runs.push({
      concurrency,
      photos: N,
      totalSeconds: +(totalMs / 1000).toFixed(2),
      photosPerMinute: Math.round((N / totalMs) * 60_000),
      megabytesPerSecond: +((Number(st.bytes) / 2 ** 20) / (totalMs / 1000)).toFixed(2),
      discovery: discovery && { seconds: +(discovery.duration_ms / 1000).toFixed(2), apiCalls: discovery.api_calls, filesSeen: discovery.files_seen },
      driveRequestsTotal: driveRequests() - req0,
      filesStored: stored.length
    });
    const [{ n }] = await r.app.db.query<{ n: number }>("select count(*) as n from photos where source = 'drive'");
    expect(n).toBe(N);
    await r.dispose();
  }
  results.importThroughput = runs;
  const [one, , four] = runs as { totalSeconds: number }[];
  expect(four.totalSeconds).toBeLessThan(one.totalSeconds); // parallel imports must help
}, 1_800_000);

test("incremental sync: Changes API cost versus a full reconcile, and a no-change check", async () => {
  const r = await setup({ concurrency: 2, faceIndexing: false });
  await until(r.app, "select count(*) as n from drive_files where status = 'imported'", (n) => n === N);
  await r.app.worker.drain();

  const run = async (mode: "changes" | "full") => {
    const before = driveRequests();
    const t = performance.now();
    const res = await call(r.app, r.b, "sync", "POST", { mode });
    expect(res.status).toBe(202);
    await until(r.app, "select count(*) as n from jobs where status in ('queued', 'running') and lane = 'io'", (n) => n === 0);
    await r.app.worker.drain();
    const [last] = await r.app.db.query<{ api_calls: number; files_new: number; duration_ms: number }>("select api_calls, files_new, duration_ms from drive_sync_jobs where status = 'done' order by finished_at desc limit 1");
    return { seconds: +((performance.now() - t) / 1000).toFixed(2), syncSeconds: +(last.duration_ms / 1000).toFixed(2), driveRequests: driveRequests() - before, apiCalls: last.api_calls, newFiles: last.files_new };
  };

  const noChange = await run("changes");
  fake.addFile("IMG_NEW.jpg", r.folders[0], photos[N]);
  const oneNew = await run("changes");
  const full = await run("full");
  expect(noChange.newFiles).toBe(0);
  expect(oneNew.newFiles).toBe(1);
  expect(oneNew.driveRequests).toBeLessThan(full.driveRequests);
  results.incremental = { photosInDrive: N + 1, noChangeCheck: noChange, oneNewPhotoViaChangesApi: oneNew, fullReconcile: full };
  await r.dispose();
}, 900_000);

test("end to end with face indexing: Drive → import → Phase 2 index → searchable", async () => {
  const dir = "tests/fixtures/events";
  const names = (await readdir(dir)).filter((f) => f.endsWith(".jpg")).sort();
  const files = await Promise.all(names.map((n) => readFile(path.join(dir, n))));
  const r = await setup({ concurrency: 2, faceIndexing: true, files });
  await until(r.app, "select count(*) as n from photos where source = 'drive' and status in ('indexed', 'no_faces', 'failed')", (n) => n === files.length, 900_000);
  const totalMs = performance.now() - r.t0;
  await r.app.worker.drain();
  const [s] = await r.app.db.query<{ indexed: number; failed: number; faces: number }>("select count(case when status in ('indexed', 'no_faces') then 1 end) as indexed, count(case when status = 'failed' then 1 end) as failed, coalesce(sum(face_count), 0) as faces from photos where source = 'drive'");
  expect(s.failed).toBe(0);
  results.endToEndWithFaceIndexing = { photos: files.length, source: "tests/fixtures/events (synthetic test set)", totalSeconds: +(totalMs / 1000).toFixed(2), secondsPerPhoto: +(totalMs / 1000 / files.length).toFixed(2), facesIndexed: s.faces, indexed: s.indexed };
  await r.dispose();
}, 1_200_000);
