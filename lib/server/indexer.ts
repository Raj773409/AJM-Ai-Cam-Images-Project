import { randomUUID } from "node:crypto";
import { analyzeImage, decodeImage, EMBEDDING_MODEL } from "./face-engine";
import { encryptEmbedding } from "./crypto";
import { bumpIndexVersion } from "./face-index";
import { readVariant } from "./storage";
import type { App } from "./app";

/** Faces below this detector confidence are not indexed (crowd blur, posters, patterns). */
const INDEX_MIN_SCORE = 0.6;

/**
 * Background job: finds every face in one event photo, embeds it and stores the encrypted template.
 * Re-running it replaces the photo's previous faces.
 */
export async function indexPhoto(app: App, photoId: string) {
  const { db, cfg, secrets } = app;
  const [photo] = await db.query<{ status: string }>("select status from photos where id = $1", [photoId]);
  if (!photo) return { skipped: "photo deleted" };
  if (photo.status === "excluded") return { skipped: "photo excluded from face search" };
  await db.query("update photos set status = 'processing', error = null where id = $1", [photoId]);

  const img = await decodeImage(await readVariant(cfg.storageDir, photoId, "full"), 2400);
  const faces = (await analyzeImage(img, cfg.modelsDir, { minFace: cfg.minIndexFace, threshold: INDEX_MIN_SCORE, maxFaces: 150 }));

  await db.tx(async (t) => {
    // The photo may have been excluded or deleted while we were working.
    const [still] = await t.query<{ status: string }>("select status from photos where id = $1 for update", [photoId]);
    if (!still || still.status === "excluded") return;
    await t.query("delete from bio_faces where photo_id = $1", [photoId]);
    for (const [n, f] of faces.entries()) {
      const id = randomUUID();
      const quality = Math.min(1, f.quality.size / 112) * Math.min(1, f.quality.sharpness / 300);
      const enc = encryptEmbedding(f.embedding, secrets.biometricKey, `${id}:${photoId}`);
      await t.run(
        "insert into bio_faces (id, photo_id, face_no, box, det_score, quality, model, key_id, embedding_enc) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        [id, photoId, n, JSON.stringify(Array.from(f.box)), f.score, quality, EMBEDDING_MODEL, secrets.biometricKeyId, enc]
      );
    }
    await t.query("update photos set status = $2, face_count = $3, indexed_at = now(), error = null where id = $1", [photoId, faces.length ? "indexed" : "no_faces", faces.length]);
    await bumpIndexVersion(t);
  });
  return { faces: faces.length };
}

/** Queues face indexing for a photo. A photo already waiting in the queue is not queued twice. */
export async function enqueueIndex(app: App, photoId: string, priority = 0) {
  await app.db.query(
    "insert into jobs (type, payload, priority, dedupe_key, stage) values ('index_photo', $1, $2, $3, 'FACE_DETECTION') on duplicate key update id = id",
    [JSON.stringify({ photoId }), priority, `index:${photoId}`]
  );
  app.worker.poke();
}
