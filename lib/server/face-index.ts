import { decryptEmbedding } from "./crypto";
import { EMBEDDING_DIM } from "./face-engine";
import type { Db } from "./db";
import type { FaceIndexMode } from "./config";

export type Candidate = { faceId: string; photoId: string; score: number };

/** SQL for the faces that may be searched: indexed, published photos in albums with face search switched on. */
const SEARCHABLE = `from bio_faces f join photos p on p.id = f.photo_id join albums a on a.id = p.album_id where p.status = 'indexed' and p.published and a.face_search`;

export const bumpIndexVersion = (db: Db) => db.run("update bio_index_state set version = version + 1 where id = 1");

/**
 * Similarity search over event-photo face templates.
 * Templates stay AES-GCM encrypted in MySQL (bio_faces); this process decrypts them into a contiguous
 * Float32Array and does an exact brute-force dot product. Reloads when bio_index_state.version changes.
 */
export class FaceIndex {
  private version = -1;
  private ids: string[] = [];
  private photoIds: string[] = [];
  private matrix: Float32Array = new Float32Array(0);
  private loading: Promise<void> | null = null;

  constructor(private db: Db, private key: Buffer, private mode: FaceIndexMode) {}

  get size() { return this.ids.length; }

  async ensureFresh() {
    if (this.pinned) return;
    const [{ version }] = await this.db.query<{ version: string | number }>("select version from bio_index_state where id = 1");
    if (Number(version) === this.version) return;
    this.loading ??= this.load(Number(version)).finally(() => { this.loading = null; });
    await this.loading;
  }

  private async load(version: number) {
    const rows = await this.db.query<{ id: string; photo_id: string; embedding_enc: Uint8Array }>(`select f.id, f.photo_id, f.embedding_enc ${SEARCHABLE} order by f.id`);
    const matrix = new Float32Array(rows.length * EMBEDDING_DIM);
    rows.forEach((r, i) => matrix.set(decryptEmbedding(r.embedding_enc, this.key, `${r.id}:${r.photo_id}`), i * EMBEDDING_DIM));
    this.ids = rows.map((r) => r.id);
    this.photoIds = rows.map((r) => r.photo_id);
    this.matrix = matrix;
    this.version = version;
  }

  /** All faces scoring at least `floor`, best first, at most `limit`. */
  async search(query: Float32Array, floor: number, limit: number): Promise<Candidate[]> {
    await this.ensureFresh();
    const out: Candidate[] = [];
    // Locals only in the hot loop: module bindings can compile to getter calls in some bundlers.
    const m = this.matrix, q = query, n = this.ids.length, D = 128;
    if (q.length !== D || EMBEDDING_DIM !== D) throw new Error("embedding size mismatch");
    for (let i = 0, off = 0; i < n; i++, off += D) {
      let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
      for (let k = 0; k < D; k += 4) {
        s0 += q[k] * m[off + k];
        s1 += q[k + 1] * m[off + k + 1];
        s2 += q[k + 2] * m[off + k + 2];
        s3 += q[k + 3] * m[off + k + 3];
      }
      const s = s0 + s1 + s2 + s3;
      if (s >= floor) out.push({ faceId: this.ids[i], photoId: this.photoIds[i], score: s });
    }
    return out.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  /** Test hook: fills the in-memory index directly (used to benchmark large galleries). */
  loadForBenchmark(ids: string[], photoIds: string[], matrix: Float32Array) {
    this.ids = ids; this.photoIds = photoIds; this.matrix = matrix; this.pinned = true;
  }
  private pinned = false;
}
