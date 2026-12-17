/**
 * YuNet face detector (OpenCV Zoo, MIT licence): input preparation and output decoding.
 * Pure functions with no runtime dependency, shared by the server (onnxruntime-node) and the
 * browser camera guide (onnxruntime-web). The ONNX graph has a fixed 1x3x640x640 BGR input.
 */
export const YUNET_SIZE = 640;
const STRIDES = [8, 16, 32] as const;

export type Point = [number, number];
/** Landmarks in YuNet order: right eye, left eye, nose tip, right mouth corner, left mouth corner (subject's right = image left). */
export type Landmarks = [Point, Point, Point, Point, Point];
export type DetectedFace = { box: [number, number, number, number]; landmarks: Landmarks; score: number };
export type YunetOutputs = Record<string, { data: ArrayLike<number> }>;

/**
 * Writes an interleaved RGB or RGBA image of at most 640x640 into the top-left corner of a
 * zero-padded 640x640 BGR planar tensor, as OpenCV's blobFromImage would (no scaling, no mean).
 */
export function toYunetInput(pixels: ArrayLike<number>, width: number, height: number, channels: 3 | 4, out?: Float32Array): Float32Array {
  if (width > YUNET_SIZE || height > YUNET_SIZE) throw new Error(`YuNet input must fit in ${YUNET_SIZE}px, got ${width}x${height}`);
  const plane = YUNET_SIZE * YUNET_SIZE;
  const tensor = out ?? new Float32Array(3 * plane);
  tensor.fill(0);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * channels;
      const d = y * YUNET_SIZE + x;
      tensor[d] = pixels[s + 2]; // B
      tensor[plane + d] = pixels[s + 1]; // G
      tensor[2 * plane + d] = pixels[s]; // R
    }
  }
  return tensor;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Decodes the 12 YuNet heads into faces (in 640-input pixels), before NMS. */
export function decodeYunet(outputs: YunetOutputs, scoreThreshold = 0.6): DetectedFace[] {
  const faces: DetectedFace[] = [];
  for (const stride of STRIDES) {
    const cls = outputs[`cls_${stride}`].data;
    const obj = outputs[`obj_${stride}`].data;
    const bbox = outputs[`bbox_${stride}`].data;
    const kps = outputs[`kps_${stride}`].data;
    const cols = YUNET_SIZE / stride;
    const rows = YUNET_SIZE / stride;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const score = Math.sqrt(clamp01(cls[i]) * clamp01(obj[i]));
        if (score < scoreThreshold) continue;
        const cx = (c + bbox[i * 4]) * stride;
        const cy = (r + bbox[i * 4 + 1]) * stride;
        const w = Math.exp(bbox[i * 4 + 2]) * stride;
        const h = Math.exp(bbox[i * 4 + 3]) * stride;
        const landmarks = [0, 1, 2, 3, 4].map((n) => [(kps[i * 10 + 2 * n] + c) * stride, (kps[i * 10 + 2 * n + 1] + r) * stride]) as Landmarks;
        faces.push({ box: [cx - w / 2, cy - h / 2, w, h], landmarks, score });
      }
    }
  }
  return faces;
}

export function iou(a: DetectedFace["box"], b: DetectedFace["box"]): number {
  const x1 = Math.max(a[0], b[0]);
  const y1 = Math.max(a[1], b[1]);
  const x2 = Math.min(a[0] + a[2], b[0] + b[2]);
  const y2 = Math.min(a[1] + a[3], b[1] + b[3]);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = a[2] * a[3] + b[2] * b[3] - inter;
  return union > 0 ? inter / union : 0;
}

/** Greedy non-maximum suppression, highest score first. */
export function nms(faces: DetectedFace[], threshold = 0.3, topK = 200): DetectedFace[] {
  const sorted = [...faces].sort((a, b) => b.score - a.score);
  const kept: DetectedFace[] = [];
  for (const f of sorted) {
    if (kept.length >= topK) break;
    if (kept.every((k) => iou(k.box, f.box) < threshold)) kept.push(f);
  }
  return kept;
}

/** Maps a face from a scaled/offset input back to source-image pixels. */
export function mapFace(f: DetectedFace, scale: number, offsetX = 0, offsetY = 0): DetectedFace {
  const px = (v: number) => v / scale + offsetX;
  const py = (v: number) => v / scale + offsetY;
  return {
    score: f.score,
    box: [px(f.box[0]), py(f.box[1]), f.box[2] / scale, f.box[3] / scale],
    landmarks: f.landmarks.map(([x, y]) => [px(x), py(y)]) as Landmarks
  };
}
