import sharp from "sharp";
import type { App } from "./app";
import { decryptEmbedding } from "./crypto";
import { EMBEDDING_DIM } from "./face-engine";
import { readVariant } from "./storage";

/**
 * "People" for the team dashboard: event-photo faces grouped by who they are, so the team can see every
 * photo one person appears in. Groups are anonymous (Person 1, Person 2, ...): nobody is named or linked
 * to a visitor, a search or a CRM record. Admin-only; never exposed to the public site.
 *
 * Method: faces are taken best-quality first and each joins the group whose average template it is most
 * similar to (at least the "match" threshold), or starts a new group. Two faces in the same photo are never
 * put in one group (one person can't appear twice in a photo). Groups whose averages are that similar are
 * then merged. Recomputed whenever the face index changes (bio_index_state.version).
 */
export type Person = { id: string; faces: string[]; photoIds: string[]; quality: number };
type Group = { seed: string; quality: number; faces: string[]; photos: Set<string>; sum: Float32Array };

const D = EMBEDDING_DIM;
const dotNorm = (a: Float32Array, aOff: number, sum: Float32Array, norm: number) => {
  let s = 0;
  for (let k = 0; k < D; k++) s += a[aOff + k] * sum[k];
  return s / norm;
};
const norm = (v: Float32Array) => { let s = 0; for (let k = 0; k < D; k++) s += v[k] * v[k]; return Math.sqrt(s) || 1; };

type FaceRef = { id: string; photoId: string; quality: number };

/** Above this many faces the exact method needs too much memory (N² similarities); the greedy method is used instead. */
export const EXACT_LIMIT = 4000; // 4000² floats = 64 MB, freed right after

export function groupFaces(faces: FaceRef[], matrix: Float32Array, threshold: number): Person[] {
  return faces.length <= EXACT_LIMIT ? averageLinkage(faces, matrix, threshold) : greedy(faces, matrix, threshold);
}

/**
 * Average-linkage clustering (nearest-neighbour chain, O(N²)). Two groups join only when the average
 * similarity over all pairs of their faces reaches the threshold, so one look-alike face can't chain two
 * people together. Faces from the same photo get similarity -Infinity: such groups can never join.
 */
function averageLinkage(faces: FaceRef[], m: Float32Array, threshold: number): Person[] {
  const n = faces.length;
  if (!n) return [];
  const S = new Float32Array(n * n);
  for (let i = 0; i < n; i++) {
    S[i * n + i] = -Infinity;
    for (let j = i + 1; j < n; j++) {
      let s = -Infinity;
      if (faces[i].photoId !== faces[j].photoId) {
        s = 0;
        for (let k = 0, a = i * D, b = j * D; k < D; k++) s += m[a + k] * m[b + k];
      }
      S[i * n + j] = s;
      S[j * n + i] = s;
    }
  }
  const size = new Int32Array(n).fill(1);
  const alive = new Uint8Array(n).fill(1);
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  let remaining = n;
  const chain: number[] = [];
  while (remaining > 1) {
    if (!chain.length) { for (let i = 0; i < n; i++) if (alive[i]) { chain.push(i); break; } }
    const a = chain[chain.length - 1];
    const prev = chain.length > 1 ? chain[chain.length - 2] : -1;
    // Most similar live cluster to a (ties go to the previous chain element, which keeps the chain finite).
    let best = -1, bestS = -Infinity;
    for (let j = 0; j < n; j++) {
      if (!alive[j] || j === a) continue;
      const s = S[a * n + j];
      if (s > bestS || (s === bestS && j === prev)) { bestS = s; best = j; }
    }
    if (best < 0 || bestS < threshold) {
      // Nothing similar enough is left for a: it is finished. Take it out of the running.
      alive[a] = 0; remaining--; chain.pop();
      if (chain.length) chain.pop();
      continue;
    }
    if (best !== prev) { chain.push(best); continue; }
    // a and prev are each other's nearest neighbours: merge prev into a (Lance–Williams update for average linkage).
    chain.pop(); chain.pop();
    const na = size[a], nb = size[prev];
    for (let k = 0; k < n; k++) {
      if (!alive[k] || k === a || k === prev) continue;
      const s = (na * S[a * n + k] + nb * S[prev * n + k]) / (na + nb);
      S[a * n + k] = s;
      S[k * n + a] = s;
    }
    size[a] = na + nb;
    alive[prev] = 0;
    parent[find(prev)] = find(a);
    remaining--;
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) { const r = find(i); (groups.get(r) ?? groups.set(r, []).get(r)!).push(i); }
  return [...groups.values()]
    .map((idx) => {
      idx.sort((x, y) => faces[y].quality - faces[x].quality);
      return { id: faces[idx[0]].id, faces: idx.map((i) => faces[i].id), photoIds: [...new Set(idx.map((i) => faces[i].photoId))], quality: faces[idx[0]].quality };
    })
    .sort((a, b) => b.photoIds.length - a.photoIds.length || b.quality - a.quality);
}

/** Greedy grouping for very large sets: each face (best quality first) joins the most similar group average, or starts a group. */
function greedy(faces: FaceRef[], matrix: Float32Array, threshold: number): Person[] {
  const order = faces.map((_, i) => i).sort((a, b) => faces[b].quality - faces[a].quality);
  const groups: (Group & { n: number })[] = [];
  for (const i of order) {
    const f = faces[i];
    let best = -1, bestSim = threshold;
    for (let g = 0; g < groups.length; g++) {
      const gr = groups[g];
      if (gr.photos.has(f.photoId)) continue;
      const s = dotNorm(matrix, i * D, gr.sum, gr.n);
      if (s >= bestSim) { bestSim = s; best = g; }
    }
    if (best < 0) {
      const sum = matrix.slice(i * D, i * D + D);
      groups.push({ seed: f.id, quality: f.quality, faces: [f.id], photos: new Set([f.photoId]), sum, n: norm(sum) });
    } else {
      const g = groups[best];
      g.faces.push(f.id);
      g.photos.add(f.photoId);
      for (let k = 0; k < D; k++) g.sum[k] += matrix[i * D + k];
      g.n = norm(g.sum);
    }
  }
  return groups
    .map((g) => ({ id: g.seed, faces: g.faces, photoIds: [...g.photos], quality: g.quality }))
    .sort((a, b) => b.photoIds.length - a.photoIds.length || b.quality - a.quality);
}

export class PeopleIndex {
  private version = -1;
  private people: Person[] = [];
  private building: Promise<void> | null = null;
  private crops = new Map<string, Buffer>();

  constructor(private app: App) {}

  async list(): Promise<Person[]> {
    const [{ version }] = await this.app.db.query<{ version: number }>("select version from bio_index_state where id = 1");
    if (Number(version) !== this.version) {
      if (!this.building) {
        this.building = this.build(Number(version)).finally(() => { this.building = null; });
        this.building.catch((e) => console.error("[people] grouping failed:", (e as Error).message));
      }
      // While photos are being indexed the version changes often: show the last grouping instead of waiting.
      if (this.version < 0) await this.building;
    }
    return this.people;
  }

  private async build(version: number) {
    const rows = await this.app.db.query<{ id: string; photo_id: string; quality: number; embedding_enc: Uint8Array }>(
      "select f.id, f.photo_id, f.quality, f.embedding_enc from bio_faces f join photos p on p.id = f.photo_id where p.status = 'indexed' and p.archived_at is null order by f.id"
    );
    const matrix = new Float32Array(rows.length * D);
    rows.forEach((r, i) => matrix.set(decryptEmbedding(r.embedding_enc, this.app.secrets.biometricKey, `${r.id}:${r.photo_id}`), i * D));
    this.people = groupFaces(rows.map((r) => ({ id: r.id, photoId: r.photo_id, quality: Number(r.quality) })), matrix, this.app.cfg.thresholds.match);
    matrix.fill(0);
    this.version = version;
  }

  /** A square, padded crop of one face (WebP, 192 px), for the dashboard's person tiles. */
  async faceCrop(faceId: string): Promise<Buffer | null> {
    // Looked up every time, so a deleted face or photo stops being served even if its crop is cached.
    const [f] = await this.app.db.query<{ photo_id: string; box: number[]; width: number; height: number }>(
      "select f.photo_id, f.box, p.width, p.height from bio_faces f join photos p on p.id = f.photo_id where f.id = $1", [faceId]
    );
    if (!f) { this.crops.delete(faceId); return null; }
    const hit = this.crops.get(faceId);
    if (hit) return hit;
    const preview = await readVariant(this.app.cfg.storageDir, f.photo_id, "preview");
    const meta = await sharp(preview).metadata();
    const scale = (meta.width ?? f.width) / f.width;
    const [x, y, w, h] = (typeof f.box === "string" ? JSON.parse(f.box) : f.box).map((v: number) => v * scale);
    const W = meta.width ?? 0, H = meta.height ?? 0;
    const side = Math.max(1, Math.min(Math.round(Math.max(w, h) * 1.7), W, H));
    const left = Math.round(Math.min(Math.max(0, x + w / 2 - side / 2), W - side));
    const top = Math.round(Math.min(Math.max(0, y + h / 2 - side / 2.2), H - side));
    const out = await sharp(preview).extract({ left, top, width: side, height: side }).resize(192, 192).webp({ quality: 80 }).toBuffer();
    if (this.crops.size > 600) this.crops.delete(this.crops.keys().next().value!);
    this.crops.set(faceId, out);
    return out;
  }

  /** Drops cached crops (after faces are deleted). */
  forget() { this.crops.clear(); }
}
