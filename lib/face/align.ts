import type { Landmarks, Point } from "./yunet";

/** ArcFace 112x112 reference landmarks used by SFace (same order as YuNet). */
export const SFACE_TEMPLATE: Point[] = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041]
];
export const SFACE_SIZE = 112;

/** Similarity transform u = a*x - b*y + tx, v = b*x + a*y + ty. */
export type Similarity = { a: number; b: number; tx: number; ty: number };

/** Least-squares similarity (rotation, uniform scale, translation; no reflection) mapping src points onto dst. */
export function estimateSimilarity(src: Point[], dst: Point[]): Similarity {
  const n = src.length;
  let mx = 0, my = 0, mu = 0, mv = 0;
  for (let i = 0; i < n; i++) { mx += src[i][0]; my += src[i][1]; mu += dst[i][0]; mv += dst[i][1]; }
  mx /= n; my /= n; mu /= n; mv /= n;
  let num1 = 0, num2 = 0, den = 0;
  for (let i = 0; i < n; i++) {
    const x = src[i][0] - mx, y = src[i][1] - my;
    const u = dst[i][0] - mu, v = dst[i][1] - mv;
    num1 += x * u + y * v;
    num2 += x * v - y * u;
    den += x * x + y * y;
  }
  if (den === 0) throw new Error("Degenerate landmarks");
  const a = num1 / den;
  const b = num2 / den;
  return { a, b, tx: mu - (a * mx - b * my), ty: mv - (b * mx + a * my) };
}

export function applySimilarity(t: Similarity, [x, y]: Point): Point {
  return [t.a * x - t.b * y + t.tx, t.b * x + t.a * y + t.ty];
}

/**
 * Warps the face to the 112x112 SFace template with bilinear sampling and returns
 * an RGB planar float tensor (0-255), the layout SFace expects (blobFromImage with swapRB).
 */
export function alignToTensor(rgb: ArrayLike<number>, width: number, height: number, landmarks: Landmarks): Float32Array {
  const t = estimateSimilarity(landmarks, SFACE_TEMPLATE);
  const det = t.a * t.a + t.b * t.b;
  const size = SFACE_SIZE;
  const plane = size * size;
  const out = new Float32Array(3 * plane);
  for (let v = 0; v < size; v++) {
    for (let u = 0; u < size; u++) {
      const du = u - t.tx, dv = v - t.ty;
      const x = (t.a * du + t.b * dv) / det;
      const y = (-t.b * du + t.a * dv) / det;
      const x0 = Math.floor(x), y0 = Math.floor(y);
      const fx = x - x0, fy = y - y0;
      const d = v * size + u;
      for (let ch = 0; ch < 3; ch++) {
        const p = (xx: number, yy: number) => (xx < 0 || yy < 0 || xx >= width || yy >= height ? 0 : rgb[(yy * width + xx) * 3 + ch]);
        const val = p(x0, y0) * (1 - fx) * (1 - fy) + p(x0 + 1, y0) * fx * (1 - fy) + p(x0, y0 + 1) * (1 - fx) * fy + p(x0 + 1, y0 + 1) * fx * fy;
        out[ch * plane + d] = val;
      }
    }
  }
  return out;
}
