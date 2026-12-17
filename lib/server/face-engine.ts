import path from "node:path";
import sharp from "sharp";
import * as ort from "onnxruntime-node";
import { YUNET_SIZE, decodeYunet, mapFace, nms, toYunetInput, type DetectedFace } from "../face/yunet";
import { alignToTensor, SFACE_SIZE } from "../face/align";
import { l2normalize } from "../face/math";
import { measureFace, type FaceQuality } from "../face/quality";

export const EMBEDDING_MODEL = "sface-2021dec";
export const EMBEDDING_DIM = 128;
const DETECTOR_FILE = "face_detection_yunet_2023mar.onnx";
const RECOGNIZER_FILE = "face_recognition_sface_2021dec.onnx";

export class InvalidImageError extends Error {
  code = "invalid_image" as const;
}

export type RgbImage = { data: Buffer; width: number; height: number };
export type AnalyzedFace = DetectedFace & { quality: FaceQuality; embedding: Float32Array };

type Sessions = { detector: ort.InferenceSession; recognizer: ort.InferenceSession };
const g = globalThis as unknown as { __ajmFaceSessions?: Map<string, Promise<Sessions>> };

function sessions(modelsDir: string): Promise<Sessions> {
  g.__ajmFaceSessions ??= new Map();
  let s = g.__ajmFaceSessions.get(modelsDir);
  if (!s) {
    const opts: ort.InferenceSession.SessionOptions = { logSeverityLevel: 3, graphOptimizationLevel: "all" };
    s = Promise.all([
      ort.InferenceSession.create(path.join(modelsDir, DETECTOR_FILE), opts),
      ort.InferenceSession.create(path.join(modelsDir, RECOGNIZER_FILE), opts)
    ]).then(([detector, recognizer]) => ({ detector, recognizer }));
    s.catch(() => g.__ajmFaceSessions?.delete(modelsDir));
    g.__ajmFaceSessions.set(modelsDir, s);
  }
  return s;
}

/** Decodes any supported image (JPEG, PNG, WebP, AVIF, GIF, TIFF), applies EXIF rotation and caps the size. */
export async function decodeImage(input: Buffer, maxSide = 2400): Promise<RgbImage> {
  try {
    const { data, info } = await sharp(input, { failOn: "error", limitInputPixels: 80_000_000 })
      .rotate()
      .resize({ width: maxSide, height: maxSide, fit: "inside", withoutEnlargement: true })
      .removeAlpha()
      .toColourspace("srgb")
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (info.channels !== 3) throw new Error(`unexpected channel count ${info.channels}`);
    if (info.width < 32 || info.height < 32) throw new InvalidImageError("Image is too small");
    return { data, width: info.width, height: info.height };
  } catch (e) {
    if (e instanceof InvalidImageError) throw e;
    throw new InvalidImageError(`Could not read the image: ${(e as Error).message}`);
  }
}

async function runDetector(detector: ort.InferenceSession, img: RgbImage, region: { x: number; y: number; w: number; h: number }, scale: number, threshold: number) {
  const rw = Math.min(YUNET_SIZE, Math.round(region.w * scale));
  const rh = Math.min(YUNET_SIZE, Math.round(region.h * scale));
  const { data } = await sharp(img.data, { raw: { width: img.width, height: img.height, channels: 3 } })
    .extract({ left: region.x, top: region.y, width: region.w, height: region.h })
    .resize(rw, rh, { fit: "fill", kernel: "lanczos3" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const input = toYunetInput(data, rw, rh, 3);
  const out = await detector.run({ input: new ort.Tensor("float32", input, [1, 3, YUNET_SIZE, YUNET_SIZE]) });
  const sx = rw / region.w, sy = rh / region.h;
  return decodeYunet(out as never, threshold).map((f) => mapFace(f, (sx + sy) / 2, region.x, region.y));
}

/**
 * Finds faces at several scales: the whole frame fitted to 640 px (normal faces), fitted to 320 px
 * (faces that fill a close-up selfie, which YuNet misses above ~300 px) and, for large photos,
 * overlapping 640 px tiles at up to 1280 px so small faces in group shots are found too.
 */
export async function detectFaces(img: RgbImage, modelsDir: string, threshold = 0.6): Promise<DetectedFace[]> {
  const { detector } = await sessions(modelsDir);
  const full = { x: 0, y: 0, w: img.width, h: img.height };
  const longest = Math.max(img.width, img.height);
  const found: DetectedFace[] = [];
  found.push(...(await runDetector(detector, img, full, YUNET_SIZE / longest, threshold)));
  found.push(...(await runDetector(detector, img, full, 320 / longest, threshold)));
  if (longest > 900) {
    const scale = Math.min(1, 1280 / longest);
    const tile = Math.round(YUNET_SIZE / scale);
    const step = Math.round(tile * 0.75);
    for (let y = 0; y < img.height; y += step) {
      for (let x = 0; x < img.width; x += step) {
        const w = Math.min(tile, img.width - x), h = Math.min(tile, img.height - y);
        if (w > tile / 3 && h > tile / 3) found.push(...(await runDetector(detector, img, { x, y, w, h }, scale, threshold)));
        if (x + tile >= img.width) break;
      }
      if (y + tile >= img.height) break;
    }
  }
  return nms(found, 0.35).filter((f) => f.box[2] > 4 && f.box[3] > 4);
}

/** Aligns a face to the SFace template and returns its L2-normalised 128-d embedding. */
export async function embedFace(img: RgbImage, face: DetectedFace, modelsDir: string): Promise<Float32Array> {
  const { recognizer } = await sessions(modelsDir);
  const tensor = alignToTensor(img.data, img.width, img.height, face.landmarks);
  const out = await recognizer.run({ data: new ort.Tensor("float32", tensor, [1, 3, SFACE_SIZE, SFACE_SIZE]) });
  const raw = out[recognizer.outputNames[0]].data as Float32Array;
  if (raw.length !== EMBEDDING_DIM) throw new Error(`Unexpected embedding size ${raw.length}`);
  return l2normalize(raw);
}

/** Detects every face, measures it and embeds the ones at least `minFace` px. Largest faces first. */
export async function analyzeImage(img: RgbImage, modelsDir: string, opts: { minFace?: number; threshold?: number; maxFaces?: number } = {}): Promise<AnalyzedFace[]> {
  const faces = (await detectFaces(img, modelsDir, opts.threshold ?? 0.6))
    .filter((f) => Math.min(f.box[2], f.box[3]) >= (opts.minFace ?? 0))
    .sort((a, b) => b.box[2] * b.box[3] - a.box[2] * a.box[3])
    .slice(0, opts.maxFaces ?? 100);
  const result: AnalyzedFace[] = [];
  for (const f of faces) {
    result.push({ ...f, quality: measureFace(img.data, img.width, img.height, 3, f), embedding: await embedFace(img, f, modelsDir) });
  }
  return result;
}

/** Loads both models now so the first search does not pay for it. */
export async function warmUp(modelsDir: string) {
  await sessions(modelsDir);
}
