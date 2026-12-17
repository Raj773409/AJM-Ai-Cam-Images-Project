// Phase 3 end-to-end run through the real admin UI (not part of `npm test`; needs `npm i -D playwright-core` and Chrome).
// 1. node tests/e2e/fake-run.mjs <projectDir> http://localhost:3100      (local Google stand-in, test only)
// 2. GOOGLE_ENDPOINTS_OVERRIDE=http://127.0.0.1:4555 AJM_DATA_DIR=<empty dir> AJM_DEMO_SEED=0 ADMIN_PASSWORD=… npx next dev -p 3100
// 3. AJM_E2E_PASSWORD=… node tests/e2e/p3-e2e.mjs http://localhost:3100 <shotDir> <clientId> <secret>   (ids printed by step 1)
// Usage: node p3-e2e.mjs <base> <shotDir> <clientId> <secret>
// The admin password comes from the AJM_E2E_PASSWORD environment variable (never printed).
import { chromium } from "playwright-core";

const [base, shots, CLIENT_ID, SECRET] = process.argv.slice(2);
const PASSWORD = process.env.AJM_E2E_PASSWORD;
const ctl = (p) => fetch(`http://127.0.0.1:4556${p}`).then((r) => r.json());
const results = [];
const errors = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok, detail: String(detail) }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail !== "" ? `  (${detail})` : ""}`); };

const browser = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`); });
const shot = async (name, full = true) => { await page.waitForTimeout(700); await page.screenshot({ path: `${shots}/${name}.jpg`, type: "jpeg", quality: 82, fullPage: full }); };
const nav = (label) => page.locator(".ad-side nav button", { hasText: label }).click();
const api = (url, method = "GET", body) => page.evaluate(async ([u, m, b]) => {
  const r = await fetch(u, { method: m, headers: b ? { "Content-Type": "application/json" } : {}, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [url, method, body]);
const waitFor = async (fn, ms = 120000, what = "condition") => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`timed out: ${what}`); await page.waitForTimeout(500); }
};
const G = "/api/admin/integrations/google";

try {
  // 1. Sign-in gate
  await page.goto(`${base}/admin`, { waitUntil: "networkidle" });
  check("admin page asks for the team password", await page.getByRole("heading", { name: "Team sign-in", exact: true }).isVisible());
  check("integration API refuses without a session", (await api(G)).status === 401);
  await shot("p3-01-sign-in", false);
  await page.getByLabel("Password").fill("wrong-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  check("wrong password refused", await page.getByRole("alert").isVisible(), await page.getByRole("alert").textContent());
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.locator(".ad-side").waitFor();
  check("signed in; sidebar shows INTEGRATIONS group", await page.locator(".ad-group-label", { hasText: "Integrations" }).isVisible());
  await page.locator(".ad-stat").first().waitFor();
  await shot("p3-02-overview-before");

  // 2. Drive screen before configuration
  await nav("Google Drive");
  await page.getByRole("heading", { name: "Not configured", exact: true }).waitFor();
  check("Drive shows Not configured before credentials", true);

  // 3. API credentials: validation, wrong secret, correct secret
  await nav("API credentials");
  await page.getByLabel("OAuth Client ID").waitFor();
  await page.getByLabel("OAuth Client ID").fill("not-a-client-id");
  await page.getByLabel("OAuth Client Secret").fill("short");
  await page.getByRole("button", { name: "Save" }).click();
  await page.locator(".ai-field-error").first().waitFor();
  check("field errors shown for bad Client ID and secret", (await page.locator(".ai-field-error").count()) >= 2, await page.locator(".ai-field-error").first().textContent());
  await shot("p3-03-credentials-validation");
  await page.getByLabel("Google Cloud project ID").fill("ajm-photo-sync");
  await page.getByLabel("OAuth Client ID").fill(CLIENT_ID);
  await page.getByLabel("OAuth Client Secret").fill("GOCSPX-this-is-the-wrong-secret-x");
  await page.getByRole("button", { name: "Save" }).click();
  await page.locator(".ai-saved").waitFor();
  await page.getByRole("button", { name: "Test credentials" }).click();
  const bad = page.locator("form .af-error");
  await bad.waitFor();
  check("Test credentials reports Invalid Client Secret", /Invalid Client Secret/i.test(await bad.textContent()), await bad.textContent());
  await page.getByLabel("OAuth Client Secret").fill(SECRET);
  await page.getByRole("button", { name: "Update" }).click();
  await page.locator(".af-ok", { hasText: "Credentials updated" }).waitFor();
  await page.getByRole("button", { name: "Test credentials" }).click();
  const good = page.locator("form .af-ok");
  await good.waitFor();
  check("Test credentials succeeds with the right secret", /accepted/i.test(await good.textContent()), await good.textContent());
  const st0 = await api(G);
  check("status API never returns the secret", !JSON.stringify(st0.body).includes(SECRET) && st0.body.credentials.clientSecret.startsWith("••••"), st0.body.credentials.clientSecret);
  check("status API masks the client ID", !JSON.stringify(st0.body).includes(CLIENT_ID), st0.body.credentials.clientId);
  check("page HTML holds no secret", !(await page.content()).includes(SECRET));
  await shot("p3-04-credentials-saved");

  // 4. Connect (real OAuth redirect round trip through the local stand-in)
  await nav("Google Drive");
  await page.getByRole("heading", { name: "Not connected", exact: true }).waitFor();
  await page.getByRole("button", { name: "Test connection" }).click();
  await page.locator(".ai-checks").waitFor();
  check("Test connection before connecting says Authorization required", /Authorization required/i.test(await page.locator(".ai-checks").textContent()));
  await shot("p3-05-drive-not-connected");
  await page.getByRole("button", { name: "Connect Google Drive" }).click();
  await page.locator(".af-ok", { hasText: "Google Drive is connected" }).waitFor({ timeout: 60000 });
  await page.getByRole("heading", { name: "Connected", exact: true }).waitFor({ timeout: 60000 });
  check("OAuth round trip connected the account", await page.locator(".ai-facts").textContent().then((t) => t.includes("media.team@ajm-example.org")));
  check("success notice after Google redirect", true);
  await shot("p3-05b-drive-just-connected");

  // 5. Root folder picker
  await page.getByRole("button", { name: "Select Drive folder" }).click();
  await page.locator(".ai-folders li", { hasText: "AJM Drive" }).waitFor();
  await page.locator(".ai-folders li", { hasText: "AJM Drive" }).getByRole("button", { name: "Open AJM Drive" }).click();
  await page.locator(".ai-folders li", { hasText: "Events" }).waitFor();
  await page.getByLabel("Search folders").fill("Original");
  await page.locator(".ai-crumbs", { hasText: "Results for" }).waitFor();
  await page.locator(".ai-folders li").first().waitFor();
  check("folder search finds Original Photos folders", (await page.locator(".ai-folders li", { hasText: "Original Photos" }).count()) === 2);
  await page.getByLabel("Search folders").fill("");
  await page.locator(".ai-picker-tabs button", { hasText: "My Drive" }).click();
  await page.locator(".ai-folders li", { hasText: "AJM Drive" }).locator(".ai-folder-pick").click();
  await page.locator(".ai-chosen").waitFor();
  await shot("p3-06-folder-picker", false);
  await page.getByRole("button", { name: "Use this folder" }).click();
  await page.locator(".af-ok", { hasText: "Root folder set" }).waitFor();
  await page.locator(".ai-facts", { hasText: "AJM Drive" }).waitFor();
  check("root folder saved", true);

  // 6. Event folders: auto-map + manual mapping
  await nav("Event folders");
  await page.getByRole("button", { name: "Auto-map from root" }).click();
  await page.locator(".af-ok", { hasText: "Connected 2 event folders" }).waitFor({ timeout: 60000 });
  check("auto-map connected the 2 event folders", true);
  await page.getByRole("button", { name: "Add Drive folder" }).click();
  await page.locator(".ai-folders li", { hasText: "AJM Drive" }).getByRole("button", { name: "Open AJM Drive" }).click();
  await page.locator(".ai-folders li", { hasText: "Youth Fellowship" }).locator(".ai-folder-pick").click();
  await page.locator(".ai-chosen").waitFor();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByRole("radio", { name: "New event" }).click();
  await page.getByRole("dialog").getByLabel("Event name").fill("Youth Fellowship Christmas");
  await shot("p3-07-map-folder-dialog", false);
  await page.getByRole("button", { name: "Connect and synchronize" }).click();
  await page.locator(".af-ok", { hasText: "Youth Fellowship" }).waitFor();
  check("manual mapping created", (await page.locator(".ai-table tbody tr").count()) === 3);

  // Processed Photos refused
  const proc = await api(`${G}/folders?q=Processed`);
  const procId = proc.body.folders.find((f) => f.name === "Processed Photos")?.id;
  const refused = await api(`${G}/mappings`, "POST", { driveFolderId: procId, eventTitle: "x" });
  check("Processed Photos folder cannot be mapped", refused.status === 400 && refused.body.error === "skipped_folder", refused.body.message);

  // 7. Wait for sync + imports + indexing
  const t0 = Date.now();
  await waitFor(async () => { const s = (await api(G)).body; return s.stats.total > 0 && s.stats.pending === 0 && s.queue.syncing === 0 && s.stats.awaiting_index === 0 ? s : null; }, 300000, "drive import");
  const s1 = (await api(G)).body;
  check("first sync settled", true, `${((Date.now() - t0) / 1000).toFixed(1)} s; total ${s1.stats.total}, imported ${s1.stats.imported}, duplicates ${s1.stats.duplicates}, unsupported ${s1.stats.unsupported}, failed ${s1.stats.failed}`);
  check("imports exclude Processed Photos and the PDF", s1.stats.imported === 8 + 6 + 3 + 5 + 1 - 1 /* m-candles duplicate across folders */, s1.stats.imported);
  check("duplicates detected", s1.stats.duplicates >= 1, s1.stats.duplicates);
  check("HEIC reported unsupported", s1.stats.unsupported === 1, s1.stats.unsupported);
  check("truncated JPEG reported failed/invalid", s1.stats.failed === 1, s1.stats.failed);
  check("faces indexed for Drive photos", s1.stats.faces > 0, s1.stats.faces);
  await page.reload({ waitUntil: "networkidle" });
  await nav("Event folders");
  await page.locator(".ai-table tbody tr").first().waitFor();
  await shot("p3-08-event-folders");

  // 8. Drive dashboard and test connection
  await nav("Google Drive");
  await page.getByRole("button", { name: "Test connection" }).click();
  await page.locator(".ai-checks").waitFor();
  const checksText = await page.locator(".ai-checks").textContent();
  check("Test connection all green", (await page.locator(".ai-checks .is-bad").count()) === 0 && /Connected successfully/.test(checksText), checksText.slice(0, 120));
  await shot("p3-09-drive-connected");

  // 9. Sync monitor
  await nav("Sync monitor");
  await page.locator(".ai-stages").waitFor();
  await page.locator(".ad-requests li").first().waitFor();
  check("monitor lists the failed and unsupported files", (await page.locator(".ad-requests li").count()) === 2);
  await shot("p3-10-sync-monitor");

  // 10. Changes API: a new photo appears after "Synchronize now"
  await ctl("/add-photo?event=carol");
  await nav("Google Drive");
  const before = (await api(G)).body.stats.imported;
  const tChange = Date.now();
  await page.getByRole("button", { name: "Synchronize now" }).click();
  await waitFor(async () => (await api(G)).body.stats.imported === before + 1, 60000, "new photo");
  const lastRun = (await api(G)).body.lastSync;
  check("new Drive photo imported via the Changes API", lastRun.mode === "changes" && lastRun.files_new === 1, `${((Date.now() - tChange) / 1000).toFixed(1)} s, ${lastRun.api_calls} API calls`);

  // 11. Photos management
  await nav("Photos");
  await page.locator(".ai-grid li").first().waitFor();
  await page.getByLabel("Source").selectOption("drive");
  await page.waitForTimeout(800);
  const driveCount = await page.locator(".ai-bulk .af-muted").textContent();
  check("photo filter by source works", /\d+ photos/.test(driveCount), driveCount);
  await shot("p3-11-photos");
  const hiddenId = (await page.locator(".ai-grid li .ai-thumb img").first().getAttribute("src")).split("/")[4];
  await page.locator(".ai-grid li .ai-thumb").first().click();
  await page.locator(".ai-photo img").waitFor();
  await page.waitForFunction(() => document.querySelector(".ai-photo img")?.complete);
  await shot("p3-12-photo-detail", false);
  await page.locator(".ai-photo-card").getByRole("button", { name: "Hide" }).click();
  await page.locator(".af-ok", { hasText: "hidden from the gallery" }).waitFor();
  check("photo hidden from the gallery", true);

  // 12. AI indexing (Phase 2 engine, unchanged)
  await nav("AI indexing");
  await page.locator(".af-table").first().waitFor();
  // Make the Christmas album public so the gallery has something to show.
  const evs = (await api("/api/admin/events")).body.events;
  const xmasAlbum = evs.find((e) => e.title === "Christmas Celebration 2026").albums[0];
  const carolAlbum = evs.find((e) => e.title === "Carol Night 2026").albums[0];
  for (const a of [xmasAlbum, carolAlbum]) await api("/api/admin/events", "PATCH", { albumId: a.id, visibility: "public" });
  await page.reload({ waitUntil: "networkidle" });
  await nav("AI indexing");
  await page.locator(".af-table").first().waitFor();
  await shot("p3-13-ai-indexing");

  // 13. Logs and settings
  await nav("Connection logs");
  await page.locator(".ai-log li").first().waitFor();
  check("logs show sync events and admin actions", (await page.locator(".ai-audit li").count()) > 5, `${await page.locator(".ai-log li").count()} rows`);
  check("logs contain no secret", !(await page.content()).includes(SECRET));
  await shot("p3-14-connection-logs");
  await nav("Sync settings");
  await page.locator(".ai-settings").waitFor();
  await page.getByLabel("minutes").fill("10");
  await page.getByLabel("at once").fill("3");
  await page.getByRole("button", { name: "Save settings" }).click();
  await page.locator(".af-ok", { hasText: "saved" }).waitFor();
  const saved = (await api(`${G}/settings`)).body;
  check("settings saved on the server", saved.intervalMinutes === 10 && saved.maxConcurrent === 3);
  await page.getByLabel("at once").fill("40");
  await page.getByRole("button", { name: "Save settings" }).click();
  await page.locator(".af-error").waitFor();
  check("out-of-range setting refused", /1 to 8/.test(await page.locator(".af-error").textContent()));
  await page.getByRole("button", { name: "Discard changes" }).click();
  await shot("p3-15-sync-settings");

  // 14. Overview with live numbers
  await nav("Overview");
  await page.locator(".ad-recent img").first().waitFor();
  await shot("p3-16-overview-live");

  // 15. Public gallery with the event filter
  const pub = await ctx.newPage();
  await pub.goto(`${base}/find`, { waitUntil: "networkidle" });
  await pub.locator("#gallery").scrollIntoViewIfNeeded();
  await pub.locator(".fx-event select").waitFor();
  await pub.locator(".fx-event select").selectOption({ label: "Carol Night 2026" });
  await pub.waitForTimeout(1500);
  const carolCount = await pub.locator("#gallery .fp-grid li").count();
  check("public gallery filters by event", carolCount > 0, `${carolCount} Carol Night photos`);
  await pub.locator("#gallery").screenshot({ path: `${shots}/p3-17-public-gallery.jpg`, type: "jpeg", quality: 82 });
  const g = await pub.evaluate(async () => (await fetch("/api/gallery?limit=60")).json());
  check("hidden photo is not in the public gallery", g.photos.length > 0 && g.photos.every((p) => p.id !== hiddenId), `${g.photos.length} public photos; hidden ${hiddenId}`);
  const hiddenOrig = await pub.evaluate(async (id) => (await fetch(`/api/photos/${id}/original`)).status, hiddenId);
  check("hidden photo original is not downloadable by visitors", hiddenOrig === 404, hiddenOrig);
  const orig = await pub.evaluate(async (id) => (await fetch(`/api/photos/${id}/original`)).status, g.photos[0].id);
  check("original download allowed for a public photo", orig === 200);
  await pub.close();

  // 16. Revoked access
  await ctl("/revoke");
  await nav("Google Drive");
  await page.getByRole("button", { name: "Test connection" }).click();
  await page.locator(".ai-checks .is-bad").waitFor();
  check("revoked access reported", /Access revoked/.test(await page.locator(".ai-checks").textContent()));
  await page.reload({ waitUntil: "networkidle" });
  await nav("Google Drive");
  await page.getByRole("heading", { name: "Needs attention", exact: true }).waitFor();
  await shot("p3-18-access-revoked");
  await page.getByRole("button", { name: "Reconnect Google Drive" }).click();
  await page.locator(".af-ok", { hasText: "Google Drive is connected" }).waitFor({ timeout: 60000 });
  await page.getByRole("heading", { name: "Connected", exact: true }).waitFor({ timeout: 60000 });
  const after = (await api(`${G}/mappings`)).body.mappings.length;
  check("reconnect keeps all 3 folder mappings", after === 3);

  // 17. Mobile layout
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(500);
  await shot("p3-19-mobile-drive", false);
  await page.setViewportSize({ width: 1440, height: 900 });

  // 18. Disconnect keeps photos
  const photosBefore = (await api("/api/admin/photos?source=drive")).body.total;
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Disconnect" }).click();
  await page.getByRole("heading", { name: "Not connected", exact: true }).waitFor();
  const photosAfter = (await api("/api/admin/photos?source=drive")).body.total;
  check("disconnect keeps imported photos", photosBefore === photosAfter, `${photosAfter} photos`);
} catch (e) {
  check("run completed", false, e.message);
  await page.screenshot({ path: `${shots}/p3-error.jpg`, type: "jpeg", quality: 70, fullPage: true }).catch(() => {});
}
check("no browser errors", errors.length === 0, errors.slice(0, 5).join(" | "));
await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(JSON.stringify({ passed: results.length - failed.length, failed: failed.length, results }));
process.exit(failed.length ? 1 : 0);
