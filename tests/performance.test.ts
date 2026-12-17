/**
 * Latency measurements on this machine. Numbers are written to tests/results/performance.json; the
 * assertions are loose ceilings that catch regressions, not promises about production hardware.
 */
import { afterAll, describe, expect, test } from "vitest";
import { cpus } from "node:os";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { analyzeImage, decodeImage, detectFaces, embedFace } from "../lib/server/face-engine";
import { FaceIndex } from "../lib/server/face-index";
import { l2normalize } from "../lib/face/math";
import { loadConfig } from "../lib/server/config";
import * as h from "../lib/server/handlers/public";
import { Browser, selfieForm, testApp } from "./helpers";

const cfg = loadConfig();
const results: Record<string, unknown> = { machine: { cpu: cpus()[0]?.model, cores: cpus().length, node: process.version, platform: process.platform }, measuredAt: new Date().toISOString() };
const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p: number) => Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))] * 10) / 10;
  return { n: s.length, p50: q(0.5), p95: q(0.95), max: q(1) };
};
async function time(n: number, fn: () => Promise<unknown>) {
  const out: number[] = [];
  for (let i = 0; i < n; i++) { const t = performance.now(); await fn(); out.push(performance.now() - t); }
  return stats(out);
}
const randomVectors = (n: number) => {
  const m = new Float32Array(n * 128);
  for (let i = 0; i < n; i++) m.set(l2normalize(Array.from({ length: 128 }, () => Math.random() - 0.5)), i * 128);
  return m;
};

afterAll(async () => {
  await mkdir("tests/results", { recursive: true });
  await writeFile("tests/results/performance.json", JSON.stringify(results, null, 2) + "\n");
  console.log(JSON.stringify(results, null, 1));
});

describe("performance", () => {
  test("selfie pipeline: decode, detect, embed", async () => {
    const bytes = await readFile("tests/fixtures/selfie-b.jpg");
    await analyzeImage(await decodeImage(bytes, 1280), cfg.modelsDir); // warm-up and model load
    const decode = await time(10, () => decodeImage(bytes, 1280));
    const img = await decodeImage(bytes, 1280);
    const detect = await time(10, () => detectFaces(img, cfg.modelsDir));
    const [face] = await detectFaces(img, cfg.modelsDir);
    const embed = await time(10, () => embedFace(img, face, cfg.modelsDir));
    results.selfiePipelineMs = { decode, detect, embed };
    expect(detect.p50).toBeLessThan(2000);
  });

  test("event photo indexing per photo", async () => {
    const files = ["a-lightbox", "b-02", "b-03", "a-01"].map((f) => `tests/fixtures/events/${f}.jpg`);
    const per: Record<string, unknown> = {};
    for (const f of files) {
      const bytes = await readFile(f);
      let faces = 0;
      per[f.split("/").pop()!] = { ...(await time(3, async () => { faces = (await analyzeImage(await decodeImage(bytes, 2400), cfg.modelsDir, { minFace: cfg.minIndexFace })).length; })), faces };
    }
    // A large group photo exercises the tiled detector.
    const sharp = (await import("sharp")).default;
    const big = await sharp(await readFile("tests/fixtures/events/b-03.jpg")).resize(3000).jpeg().toBuffer();
    let bigFaces = 0;
    per["b-03 upscaled to 3000px"] = { ...(await time(2, async () => { bigFaces = (await analyzeImage(await decodeImage(big, 2400), cfg.modelsDir, { minFace: cfg.minIndexFace })).length; })), faces: bigFaces };
    results.indexingMs = per;
  });

  test("in-memory search over encrypted-at-rest templates", async () => {
    const out: Record<string, unknown> = {};
    for (const n of [1_000, 10_000, 100_000]) {
      const idx = new FaceIndex(null as never, Buffer.alloc(32), "encrypted");
      const ids = Array.from({ length: n }, (_, i) => `f${i}`);
      idx.loadForBenchmark(ids, ids, randomVectors(n));
      const q = l2normalize(Array.from({ length: 128 }, () => Math.random() - 0.5));
      out[`${n} faces`] = await time(30, () => idx.search(q, cfg.thresholds.possible, 2000));
    }
    results.indexSearchMs = out;
    expect((out["10000 faces"] as { p95: number }).p95).toBeLessThan(100);
  });

  test("index load: decrypting 10,000 templates", async () => {
    const app = await testApp({}, false);
    try {
      const ev = { id: randomUUID() }, al = { id: randomUUID() };
      await app.db.run("insert into events (id, slug, title) values ($1, 'perf', 'perf')", [ev.id]);
      await app.db.run("insert into albums (id, event_id, slug, title) values ($1, $2, 'perf', 'perf')", [al.id, ev.id]);
      const { encryptEmbedding } = await import("../lib/server/crypto");
      const vecs = randomVectors(10_000);
      const t0 = performance.now();
      for (let p = 0; p < 1000; p++) {
        const pid = randomUUID();
        await app.db.run("insert into photos (id, album_id, content_hash, width, height, bytes, status) values ($1, $2, $3, 1, 1, 1, 'indexed')", [pid, al.id, pid]);
        const rows = Array.from({ length: 10 }, (_, k) => { const id = randomUUID(); return { id, enc: encryptEmbedding(vecs.subarray((p * 10 + k) * 128, (p * 10 + k + 1) * 128), app.secrets.biometricKey, `${id}:${pid}`) }; });
        await app.db.run("insert into bio_faces (id, photo_id, face_no, box, det_score, quality, model, key_id, embedding_enc) values $1", [rows.map((r, i) => [r.id, pid, i, "[0,0,1,1]", 0.9, 1, "sface", 1, r.enc])]);
      }
      const insertMs = performance.now() - t0;
      await app.db.query("update bio_index_state set version = version + 1");
      const t1 = performance.now();
      await app.index.ensureFresh();
      const loadMs = performance.now() - t1;
      const q = l2normalize(Array.from({ length: 128 }, () => Math.random() - 0.5));
      const search = await time(20, () => app.index.search(q, 0.36, 2000));
      results.encryptedIndex10k = { insertMs: Math.round(insertMs), loadAndDecryptMs: Math.round(loadMs), searchMs: search, faces: app.index.size };
      expect(app.index.size).toBe(10_000);
    } finally {
      await app.dispose();
    }
  });

  test("end to end: upload to results through the API and worker", async () => {
    const app = await testApp({ rateLimit: { searchPerWindow: 100, consentPerWindow: 100, zipPerWindow: 10, windowMs: 900_000 } });
    try {
      const bytes = await readFile("tests/fixtures/selfie-a.jpg");
      const lat: number[] = [];
      for (let i = 0; i < 8; i++) {
        const b = new Browser(`10.8.0.${i}`);
        b.keep(await h.grantConsent(app, b.json("/api/consent", "POST", { agree: true, ageConfirmed: true, policyVersion: app.cfg.policyVersion })));
        const t = performance.now();
        const res = b.keep(await h.startSearch(app, b.req("/api/search", { method: "POST", body: selfieForm(bytes) })));
        const { id } = await res.json();
        await app.worker.drain();
        await (await h.searchResults(app, b.req(`/api/search/${id}/results`), { id })).json();
        lat.push(performance.now() - t);
      }
      results.endToEndSearchMs = { ...stats(lat), indexedFaces: app.index.size, note: "POST /api/search to first results page, in-process (no network)" };
    } finally {
      await app.dispose();
    }
  });
});
