/** Vector maths for face embeddings. Embeddings are always stored L2-normalised, so cosine similarity is a dot product. */

export function l2normalize(v: ArrayLike<number>): Float32Array {
  let sum = 0;
  for (let i = 0; i < v.length; i++) sum += v[i] * v[i];
  const norm = Math.sqrt(sum);
  if (!Number.isFinite(norm) || norm === 0) throw new Error("Cannot normalise a zero or invalid vector");
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / norm;
  return out;
}

export function dot(a: ArrayLike<number>, b: ArrayLike<number>, offsetB = 0): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[offsetB + i];
  return s;
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) { ab += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i]; }
  return aa === 0 || bb === 0 ? 0 : ab / Math.sqrt(aa * bb);
}

export type MatchTier = "strong" | "likely" | "possible";
export type Thresholds = { strong: number; match: number; possible: number };

/** Where a similarity score falls. Below `possible` it is not a candidate at all. A tier is never a certainty. */
export function tierFor(score: number, t: Thresholds): MatchTier | null {
  if (score >= t.strong) return "strong";
  if (score >= t.match) return "likely";
  if (score >= t.possible) return "possible";
  return null;
}

export function validateThresholds(t: Thresholds): Thresholds {
  const ok = [t.possible, t.match, t.strong].every((v) => Number.isFinite(v) && v > -1 && v < 1) && t.possible <= t.match && t.match <= t.strong;
  if (!ok) throw new Error(`Invalid match thresholds: ${JSON.stringify(t)} (need -1 < possible <= match <= strong < 1)`);
  return t;
}

/** Hamming distance between two 64-bit hex difference hashes. */
export function hamming64(a: string, b: string): number {
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let n = 0;
  while (x) { n += Number(x & 1n); x >>= 1n; }
  return n;
}
