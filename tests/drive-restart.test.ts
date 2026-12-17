import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { readFile, rm } from "node:fs/promises";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { google } from "../lib/server/handlers/integrations";
import { errorResponse } from "../lib/server/http";
import { adminCookieValue, COOKIE } from "../lib/server/auth";
import { timing } from "../lib/server/google/client";
import { Browser, testApp } from "./helpers";
import { createFakeGoogle, type FakeGoogle } from "./support/fake-google.mjs";

/**
 * Recovery after a real restart: the backend runs on its own MySQL database, is closed in the middle of an
 * import (with one job left 'running', as a crash would leave it), and a new backend is opened on the same
 * database and photo store. Everything must finish, nothing may be imported twice, and the sync must resume from the
 * saved Changes API position.
 */

const CLIENT_ID = "123456789012-ajmrestartclientabcdefg.apps.googleusercontent.com";
const SECRET = "GOCSPX-ajm-restart-secret-0123456";
const REDIRECT = "http://localhost/api/admin/integrations/google/callback";
let fake: FakeGoogle;
let dir: string;
const endpoints = (url: string) => ({ overridden: true, authUrl: `${url}/o/oauth2/v2/auth`, tokenUrl: `${url}/token`, revokeUrl: `${url}/revoke`, driveApi: `${url}/drive/v3` });

beforeAll(async () => {
  timing.retryBaseMs = 5;
  vi.spyOn(console, "log").mockImplementation(() => {});
  fake = createFakeGoogle();
  await fake.listen();
  fake.addClient(CLIENT_ID, SECRET, [REDIRECT]);
  dir = await mkdtemp(path.join(tmpdir(), "ajm-restart-"));
});
afterAll(async () => {
  await fake?.close();
  await rm(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

async function call(app: Awaited<ReturnType<typeof testApp>>, b: Browser, p: string, method = "GET", body?: unknown) {
  const req = body === undefined ? b.req(`/api/admin/integrations/google/${p}`, { method }) : b.json(`/api/admin/integrations/google/${p}`, method, body);
  const res = await google(app, req, { path: p.split("?")[0] }).catch(errorResponse);
  return { status: res.status, location: res.headers.get("location"), body: res.status === 303 ? null : await res.json() };
}

test("imports interrupted by a server restart finish after it, once each", async () => {
  const folder = fake.addFolder("Original Photos", fake.addFolder("Christmas 2026"));
  const names = ["a-01", "a-03", "a-04", "a-05", "a-06", "b-01", "b-02", "b-03", "b-04", "b-05"];
  for (const n of names) fake.addFile(`${n}.jpg`, folder, await readFile(`tests/fixtures/events/${n}.jpg`));

  const cfg = { google: endpoints(fake.url), jobBackoffSeconds: 0 };
  const first = await testApp(cfg, false, { dir });
  const b = new Browser("10.7.0.1");
  b.cookies.set(COOKIE.admin, adminCookieValue(first).value);
  await call(first, b, "credentials", "PUT", { clientId: CLIENT_ID, clientSecret: SECRET, redirectUri: REDIRECT });
  const start = await call(first, b, "connect", "POST", {});
  const back = new URL((await fetch(start.body.url, { redirect: "manual" })).headers.get("location")!);
  expect((await call(first, b, `callback${back.search}`)).location).toContain("drive=connected");
  await call(first, b, "mappings", "POST", { driveFolderId: folder, eventTitle: "Christmas 2026" });

  // Run the discovery and three imports, then "crash" with a fourth import mid-way.
  for (let i = 0; i < 4; i++) await first.worker.tick();
  const [mid] = await first.db.query<{ id: number; file_id: string }>("select id, payload->>'$.fileId' as file_id from jobs where type = 'drive_import' and status = 'queued' order by id limit 1");
  await first.db.query("update jobs set status = 'running', attempts = 1 where id = $1", [mid.id]);
  await first.db.query("update drive_files set status = 'downloading' where id = $1", [mid.file_id]);
  const before = await first.db.query<{ status: string; n: number }>("select status, count(*) as n from drive_files group by status order by status");
  expect(before.find((r) => r.status === "imported")?.n ?? 0).toBeLessThan(names.length);
  await first.close(); // the process goes away; the database and photo store stay

  const second = await testApp(cfg, false, { dir, dbName: first.dbName }); // createApp runs the start-up recovery
  await second.worker.drain();
  const rows = await second.db.query<{ status: string; n: number }>("select status, count(*) as n from drive_files group by status");
  expect(rows).toEqual([{ status: "imported", n: names.length }]);
  const [{ photos }] = await second.db.query<{ photos: number }>("select count(*) as photos from photos where source = 'drive'");
  expect(photos).toBe(names.length);
  const [{ dupJobs }] = await second.db.query<{ dupJobs: number }>("select count(*) as \"dupJobs\" from (select payload->>'$.fileId' from jobs where type = 'drive_import' and status = 'done' group by 1 having count(*) > 1) x");
  expect(dupJobs).toBe(0);
  const [{ indexed }] = await second.db.query<{ indexed: number }>("select count(*) as indexed from photos where status in ('indexed', 'no_faces')");
  expect(indexed).toBe(names.length);

  // The saved Changes position survived: a new photo after the restart is found incrementally.
  fake.addFile("a-07.jpg", folder, await readFile("tests/fixtures/events/a-07.jpg"));
  const b2 = new Browser("10.7.0.2");
  b2.cookies.set(COOKIE.admin, adminCookieValue(second).value);
  await call(second, b2, "sync", "POST", { mode: "changes" });
  await second.worker.drain();
  const [last] = await second.db.query<{ mode: string; files_new: number }>("select mode, files_new from drive_sync_jobs where status = 'done' order by id desc limit 1");
  expect(last).toMatchObject({ mode: "changes", files_new: 1 });
  await second.dispose();
}, 300_000);
