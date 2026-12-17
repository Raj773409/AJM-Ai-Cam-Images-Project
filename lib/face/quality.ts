import type { DetectedFace } from "./yunet";

export type QualityIssue = "no_face" | "multiple_faces" | "too_small" | "too_dark" | "too_bright" | "low_contrast" | "blurry" | "tilted" | "turned" | "off_center" | "low_confidence";

export type FaceQuality = {
  brightness: number; // mean luma 0-255 inside the face box
  contrast: number; // luma standard deviation
  sharpness: number; // variance of the Laplacian on a normalised face crop
  size: number; // shorter side of the face box in source pixels
  roll: number; // degrees, eye line vs horizontal
  yaw: number; // -1..1, nose offset from the eye midpoint relative to eye distance
  score: number; // detector confidence
};

export type QualityLimits = { minSize: number; minBrightness: number; maxBrightness: number; minContrast: number; minSharpness: number; maxRoll: number; maxYaw: number; minScore: number };

/** Limits for the visitor's selfie. Event photos are indexed with looser limits (see the indexer). */
export const SELFIE_LIMITS: QualityLimits = { minSize: 72, minBrightness: 55, maxBrightness: 225, minContrast: 18, minSharpness: 12, maxRoll: 25, maxYaw: 0.45, minScore: 0.75 };

const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

/** Measures a face in an interleaved image (3 or 4 channels). Cheap enough to run on every camera frame at low resolution. */
export function measureFace(pixels: ArrayLike<number>, width: number, height: number, channels: 3 | 4, face: DetectedFace): FaceQuality {
  const [bx, by, bw, bh] = face.box;
  const x0 = Math.max(0, Math.floor(bx)), y0 = Math.max(0, Math.floor(by));
  const x1 = Math.min(width, Math.ceil(bx + bw)), y1 = Math.min(height, Math.ceil(by + bh));
  // Sample the face on a fixed 64x64 grid so sharpness is comparable across sizes.
  const G = 64;
  const gray = new Float32Array(G * G);
  let sum = 0, sq = 0;
  const cw = Math.max(1, x1 - x0), ch = Math.max(1, y1 - y0);
  for (let gy = 0; gy < G; gy++) {
    for (let gx = 0; gx < G; gx++) {
      const x = Math.min(width - 1, x0 + Math.floor(((gx + 0.5) * cw) / G));
      const y = Math.min(height - 1, y0 + Math.floor(((gy + 0.5) * ch) / G));
      const i = (y * width + x) * channels;
      const l = luma(pixels[i], pixels[i + 1], pixels[i + 2]);
      gray[gy * G + gx] = l;
      sum += l; sq += l * l;
    }
  }
  const n = G * G;
  const mean = sum / n;
  const contrast = Math.sqrt(Math.max(0, sq / n - mean * mean));
  let lsum = 0, lsq = 0, ln = 0;
  for (let y = 1; y < G - 1; y++) {
    for (let x = 1; x < G - 1; x++) {
      const i = y * G + x;
      const lap = gray[i - 1] + gray[i + 1] + gray[i - G] + gray[i + G] - 4 * gray[i];
      lsum += lap; lsq += lap * lap; ln++;
    }
  }
  const sharpness = lsq / ln - (lsum / ln) ** 2;
  const [re, le, nose] = face.landmarks;
  const roll = (Math.atan2(le[1] - re[1], le[0] - re[0]) * 180) / Math.PI;
  const eyeDist = Math.hypot(le[0] - re[0], le[1] - re[1]) || 1;
  const yaw = (nose[0] - (re[0] + le[0]) / 2) / eyeDist;
  return { brightness: mean, contrast, sharpness, size: Math.min(bw, bh), roll, yaw, score: face.score };
}

export function qualityIssues(q: FaceQuality, limits: QualityLimits): QualityIssue[] {
  const issues: QualityIssue[] = [];
  if (q.score < limits.minScore) issues.push("low_confidence");
  if (q.size < limits.minSize) issues.push("too_small");
  if (q.brightness < limits.minBrightness) issues.push("too_dark");
  if (q.brightness > limits.maxBrightness) issues.push("too_bright");
  if (q.contrast < limits.minContrast) issues.push("low_contrast");
  if (q.sharpness < limits.minSharpness) issues.push("blurry");
  if (Math.abs(q.roll) > limits.maxRoll) issues.push("tilted");
  if (Math.abs(q.yaw) > limits.maxYaw) issues.push("turned");
  return issues;
}

/** Visitor-facing wording for each issue. */
export const ISSUE_TEXT: Record<QualityIssue, string> = {
  no_face: "We couldn't see a face. Look straight at the camera.",
  multiple_faces: "More than one face is in view. Make sure only you are in the frame.",
  too_small: "Move a little closer so your face fills the frame.",
  too_dark: "It's a bit dark. Face a window or a light.",
  too_bright: "Too much light. Step away from bright light behind or in front of you.",
  low_contrast: "The picture looks washed out. Try different lighting.",
  blurry: "The photo is blurry. Hold still for a moment.",
  tilted: "Keep your head level.",
  turned: "Turn to face the camera directly.",
  off_center: "Center your face inside the frame.",
  low_confidence: "We can't see your face clearly. Remove sunglasses or a mask."
};
