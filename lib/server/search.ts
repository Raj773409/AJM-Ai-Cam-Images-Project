import { decodeImage, detectFaces, embedFace, InvalidImageError } from "./face-engine";
import { hamming64, tierFor, type MatchTier } from "../face/math";
import { measureFace, qualityIssues, SELFIE_LIMITS, type QualityIssue } from "../face/quality";
import type { App } from "./app";

/** Issues that make a selfie unusable. Others (slight tilt, a bit bright) are reported but the search goes on. */
const BLOCKING: QualityIssue[] = ["too_small", "too_dark", "blurry", "low_confidence", "multiple_faces"];
/** Photos whose difference hashes are this close are treated as near-duplicates of each other. */
const NEAR_DUPLICATE_BITS = 4;

type Stage = "validating" | "detecting" | "matching" | "preparing" | "done";
const PROGRESS: Record<Stage, number> = { validating: 10, detecting: 30, matching: 60, preparing: 85, done: 100 };

async function setStage(app: App, id: string, stage: Stage) {
  await app.db.query("update search_sessions set status = 'processing', stage = $2, progress = $3 where id = $1 and status in ('queued', 'processing')", [id, stage, PROGRESS[stage]]);
}

async function finish(app: App, id: string, fields: { status: string; error_code?: string; issues?: string[]; result_count?: number; possible_count?: number; best_score?: number | null; timings: Record<string, number> }) {
  await app.db.query(
    `update search_sessions set status = $2, stage = 'done', progress = 100, error_code = $3, issues = $4, result_count = $5, possible_count = $6, best_score = $7, timings = $8, completed_at = now()
     where id = $1 and status in ('queued', 'processing')`,
    [id, fields.status, fields.error_code ?? null, JSON.stringify(fields.issues ?? []), fields.result_count ?? 0, fields.possible_count ?? 0, fields.best_score ?? null, JSON.stringify(fields.timings)]
  );
}

/**
 * Runs one visitor search. The selfie exists only in this function's memory: it is decoded, its
 * face embedded and compared, and then dropped. Neither the image nor its embedding is written anywhere.
 */
export async function runSearch(app: App, sessionId: string, selfie: Buffer) {
  const { cfg, db } = app;
  const t0 = performance.now();
  const timings: Record<string, number> = {};
  const lap = (name: string, since: number) => { timings[name] = Math.round(performance.now() - since); return performance.now(); };
  try {
    await setStage(app, sessionId, "validating");
    let t = performance.now();
    const img = await decodeImage(selfie, 1280);
    t = lap("decode", t);

    await setStage(app, sessionId, "detecting");
    const faces = (await detectFaces(img, cfg.modelsDir, 0.6)).sort((a, b) => b.box[2] * b.box[3] - a.box[2] * a.box[3]);
    t = lap("detect", t);
    if (!faces.length) return await finish(app, sessionId, { status: "no_face", issues: ["no_face"], timings: { ...timings, total: Math.round(performance.now() - t0) } });
    const face = faces[0];
    const issues = qualityIssues(measureFace(img.data, img.width, img.height, 3, face), SELFIE_LIMITS);
    // A second face nearly as large as the first means we cannot tell who is searching.
    if (faces[1] && faces[1].box[2] * faces[1].box[3] > 0.4 * face.box[2] * face.box[3]) issues.unshift("multiple_faces");
    const blocking = issues.filter((i) => BLOCKING.includes(i));
    if (blocking.length) return await finish(app, sessionId, { status: "rejected", issues, timings: { ...timings, total: Math.round(performance.now() - t0) } });

    await setStage(app, sessionId, "matching");
    const query = await embedFace(img, face, cfg.modelsDir);
    t = lap("embed", t);
    const candidates = await app.index.search(query, cfg.thresholds.possible, cfg.maxResults * 4);
    query.fill(0);
    t = lap("search", t);

    await setStage(app, sessionId, "preparing");
    // Best face per photo, then fold near-duplicate photos into the better-scoring copy.
    const best = new Map<string, { faceId: string; score: number }>();
    for (const c of candidates) if (!best.has(c.photoId)) best.set(c.photoId, c);
    const ids = [...best.keys()];
    const hashes = new Map((ids.length ? await db.query<{ id: string; dhash: string | null }>("select id, dhash from photos where id in ($1)", [ids]) : []).map((r) => [r.id, r.dhash]));
    const kept: { photoId: string; faceId: string; score: number; tier: MatchTier; duplicates: number; dhash: string | null }[] = [];
    for (const [photoId, c] of best) {
      const tier = tierFor(c.score, cfg.thresholds);
      if (!tier) continue;
      const h = hashes.get(photoId) ?? null;
      const twin = h ? kept.find((k) => k.dhash && hamming64(k.dhash, h) <= NEAR_DUPLICATE_BITS) : undefined;
      if (twin) { twin.duplicates++; continue; }
      if (kept.length < cfg.maxResults) kept.push({ photoId, faceId: c.faceId, score: c.score, tier, duplicates: 0, dhash: h });
    }
    await db.tx(async (tx) => {
      const [s] = await tx.query<{ status: string }>("select status from search_sessions where id = $1 for update", [sessionId]);
      if (!s || !["queued", "processing"].includes(s.status)) return; // deleted by the visitor meanwhile
      if (kept.length) {
        // One multi-row insert per 500 results: [[session, photo, face, score, tier, rank, duplicates], …]
        for (let i = 0; i < kept.length; i += 500) {
          await tx.run(
            "insert into bio_search_results (session_id, photo_id, face_id, score, tier, `rank`, duplicates) values $1",
            [kept.slice(i, i + 500).map((k, j) => [sessionId, k.photoId, k.faceId, k.score, k.tier, i + j + 1, k.duplicates])]
          );
        }
      }
    });
    lap("prepare", t);
    const matches = kept.filter((k) => k.tier !== "possible").length;
    await finish(app, sessionId, {
      status: matches ? "completed" : "no_match",
      issues,
      result_count: matches,
      possible_count: kept.length - matches,
      best_score: kept[0]?.score ?? null,
      timings: { ...timings, faces: app.index.size, total: Math.round(performance.now() - t0) }
    });
  } catch (e) {
    const code = e instanceof InvalidImageError ? "invalid_image" : "processing_error";
    if (code === "processing_error") console.error("[search] failed", sessionId, e);
    await finish(app, sessionId, { status: code === "invalid_image" ? "rejected" : "failed", error_code: code, timings: { ...timings, total: Math.round(performance.now() - t0) } });
  } finally {
    selfie.fill(0);
  }
}
