/**
 * Face detection, embedding and threshold evaluation.
 *
 * Default data: tests/fixtures (crops of the Phase 2 design mockups; every person is AI-generated).
 * The main subject of both mockups is treated as one identity "P": SFace scores the two mockup
 * selfies 0.68 against each other, and they appear to be the same generated character.
 * Background crowd faces are treated as other people.
 *
 * Real evaluation: EVAL_DIR=<folder> npx vitest run tests/face-eval.test.ts
 * where <folder> has one sub-folder per consenting person, each holding several photos of them.
 * The largest face in each photo is labelled with the folder name. Results go to tests/results/.
 */
import { describe, expect, test } from "vitest";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { analyzeImage, decodeImage } from "../lib/server/face-engine";
import { dot } from "../lib/face/math";
import { loadConfig } from "../lib/server/config";

type Face = { file: string; identity: string | null; size: number; embedding: Float32Array };
const cfg = loadConfig();
const T = cfg.thresholds;

async function loadFaces(): Promise<{ faces: Face[]; source: string; detections: Record<string, number> }> {
  const faces: Face[] = [];
  const detections: Record<string, number> = {};
  if (process.env.EVAL_DIR) {
    const root = process.env.EVAL_DIR;
    for (const person of await readdir(root)) {
      for (const f of await readdir(path.join(root, person)).catch(() => [])) {
        if (!/\.(jpe?g|png|webp)$/i.test(f)) continue;
        const img = await decodeImage(await readFile(path.join(root, person, f)), 1600);
        const found = await analyzeImage(img, cfg.modelsDir, { minFace: cfg.minIndexFace, maxFaces: 1 });
        detections[`${person}/${f}`] = found.length;
        if (found[0]) faces.push({ file: `${person}/${f}`, identity: person, size: Math.min(found[0].box[2], found[0].box[3]), embedding: found[0].embedding });
      }
    }
    return { faces, source: `EVAL_DIR (${Object.keys(detections).length} photos)`, detections };
  }
  const labels = JSON.parse(await readFile("tests/fixtures/labels.json", "utf8")) as Record<string, string[]>;
  for (const [file, people] of Object.entries(labels)) {
    const img = await decodeImage(await readFile(path.join("tests/fixtures", file)), 2400);
    const found = await analyzeImage(img, cfg.modelsDir, { minFace: cfg.minIndexFace, threshold: 0.6 });
    detections[file] = found.length;
    // Largest faces first: the first people.length are the labelled subject(s), the rest are crowd.
    found.forEach((f, i) => faces.push({ file, identity: i < people.length ? "P" : null, size: Math.min(f.box[2], f.box[3]), embedding: f.embedding }));
  }
  return { faces, source: "tests/fixtures (synthetic, AI-generated people)", detections };
}

function pairs(faces: Face[]) {
  const genuine: { score: number; minSize: number }[] = [];
  const impostor: { score: number; minSize: number }[] = [];
  for (let i = 0; i < faces.length; i++) {
    for (let j = i + 1; j < faces.length; j++) {
      const a = faces[i], b = faces[j];
      if (a.file === b.file) continue;
      if (!a.identity && !b.identity) continue; // two unlabelled crowd faces: unknown relation
      const s = { score: dot(a.embedding, b.embedding), minSize: Math.min(a.size, b.size) };
      if (a.identity && a.identity === b.identity) genuine.push(s);
      else impostor.push(s);
    }
  }
  return { genuine, impostor };
}

const rate = (list: { score: number }[], pred: (s: number) => boolean) => (list.length ? list.filter((x) => pred(x.score)).length / list.length : null);
const round = (v: number | null) => (v === null ? null : Math.round(v * 1000) / 1000);

describe("face evaluation", () => {
  test("detection, embeddings and error rates at the configured thresholds", async () => {
    const { faces, source, detections } = await loadFaces();
    const { genuine, impostor } = pairs(faces);
    const sweep = [];
    for (let t = 0.26; t <= 0.701; t += 0.02) {
      sweep.push({ threshold: round(t), falseMatchRate: round(rate(impostor, (s) => s >= t)), falseNonMatchRate: round(rate(genuine, (s) => s < t)) });
    }
    const bySize = (min: number) => {
      const g = genuine.filter((p) => p.minSize >= min), im = impostor.filter((p) => p.minSize >= min);
      return { minFacePx: min, genuinePairs: g.length, impostorPairs: im.length, falseMatchRate: round(rate(im, (s) => s >= T.match)), falseNonMatchRate: round(rate(g, (s) => s < T.match)) };
    };
    const report = {
      source,
      model: "YuNet 2023mar (detector) + SFace 2021dec (128-d embedding), cosine similarity",
      thresholds: T,
      faces: { total: faces.length, labelled: faces.filter((f) => f.identity).length, unlabelledCrowd: faces.filter((f) => !f.identity).length },
      detections,
      pairs: { genuine: genuine.length, impostor: impostor.length },
      scores: {
        genuine: { min: round(Math.min(...genuine.map((p) => p.score))), max: round(Math.max(...genuine.map((p) => p.score))), mean: round(genuine.reduce((s, p) => s + p.score, 0) / genuine.length) },
        impostor: { min: round(Math.min(...impostor.map((p) => p.score))), max: round(Math.max(...impostor.map((p) => p.score))), mean: round(impostor.reduce((s, p) => s + p.score, 0) / impostor.length) }
      },
      atMatchThreshold: { falseMatchRate: round(rate(impostor, (s) => s >= T.match)), falseNonMatchRate: round(rate(genuine, (s) => s < T.match)) },
      atPossibleThreshold: { falseMatchRate: round(rate(impostor, (s) => s >= T.possible)), falseNonMatchRate: round(rate(genuine, (s) => s < T.possible)) },
      bySize: [bySize(0), bySize(32), bySize(48)],
      sweep
    };
    await mkdir("tests/results", { recursive: true });
    await writeFile(process.env.EVAL_DIR ? "tests/results/face-eval-custom.json" : "tests/results/face-eval.json", JSON.stringify(report, null, 2) + "\n");
    console.log(JSON.stringify({ ...report, detections: undefined, sweep: undefined }, null, 1));

    if (!process.env.EVAL_DIR) {
      // Detection expectations on the synthetic set.
      expect(detections["selfie-a.jpg"]).toBeGreaterThanOrEqual(1);
      expect(detections["events/b-02.jpg"]).toBeGreaterThanOrEqual(3);
      expect(detections["events/n-cross.jpg"]).toBe(0);
      expect(detections["events/n-m-tree.jpg"]).toBe(0);
      expect(detections["events/n-m-lights.jpg"]).toBe(0);
      // Same person scores higher than different people on average, and no crowd face reaches a "likely" match.
      expect(report.scores.genuine.mean!).toBeGreaterThan(report.scores.impostor.mean! + 0.2);
      expect(report.atMatchThreshold.falseMatchRate).toBe(0);
    }
  });
});
