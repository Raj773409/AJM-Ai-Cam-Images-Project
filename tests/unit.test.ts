import { describe, expect, test } from "vitest";
import { randomBytes } from "node:crypto";
import { cosine, dot, hamming64, l2normalize, tierFor, validateThresholds } from "../lib/face/math";
import { applySimilarity, estimateSimilarity, SFACE_TEMPLATE } from "../lib/face/align";
import { decodeYunet, iou, nms, toYunetInput, YUNET_SIZE, type DetectedFace } from "../lib/face/yunet";
import { qualityIssues, SELFIE_LIMITS } from "../lib/face/quality";
import { describeCameraError, positionHint } from "../lib/face/camera";
import { decryptEmbedding, encryptEmbedding } from "../lib/server/crypto";
import { RateLimiter } from "../lib/server/rate-limit";
import { crc32, zipSize } from "../lib/server/zip";

const T = { strong: 0.55, match: 0.42, possible: 0.36 };

describe("similarity maths", () => {
  test("l2normalize gives unit vectors and rejects zero vectors", () => {
    const v = l2normalize([3, 4]);
    expect(v[0]).toBeCloseTo(0.6);
    expect(v[1]).toBeCloseTo(0.8);
    expect(() => l2normalize([0, 0])).toThrow();
  });
  test("cosine of normalised vectors equals their dot product", () => {
    const a = l2normalize(Array.from({ length: 128 }, () => Math.random() - 0.5));
    const b = l2normalize(Array.from({ length: 128 }, () => Math.random() - 0.5));
    expect(dot(a, b)).toBeCloseTo(cosine(a, b), 5);
    expect(cosine(a, a)).toBeCloseTo(1, 5);
    expect(cosine(a, a.map((x) => -x))).toBeCloseTo(-1, 5);
  });
  test("thresholds map scores to tiers, never to certainty", () => {
    expect(tierFor(0.8, T)).toBe("strong");
    expect(tierFor(0.55, T)).toBe("strong");
    expect(tierFor(0.5, T)).toBe("likely");
    expect(tierFor(0.42, T)).toBe("likely");
    expect(tierFor(0.4, T)).toBe("possible");
    expect(tierFor(0.359, T)).toBeNull();
    expect(tierFor(-0.2, T)).toBeNull();
  });
  test("threshold configuration is validated", () => {
    expect(() => validateThresholds({ strong: 0.3, match: 0.4, possible: 0.2 })).toThrow();
    expect(() => validateThresholds({ strong: 1.2, match: 0.4, possible: 0.2 })).toThrow();
    expect(validateThresholds(T)).toEqual(T);
  });
  test("difference-hash distance", () => {
    expect(hamming64("ffffffffffffffff", "ffffffffffffffff")).toBe(0);
    expect(hamming64("ffffffffffffffff", "fffffffffffffff0")).toBe(4);
    expect(hamming64("0000000000000000", "ffffffffffffffff")).toBe(64);
  });
});

describe("face alignment", () => {
  test("recovers a known similarity transform from five landmarks", () => {
    const angle = 0.3, scale = 2.4, tx = 120, ty = -35;
    const src = SFACE_TEMPLATE.map(([x, y]) => [scale * (Math.cos(angle) * x - Math.sin(angle) * y) + tx, scale * (Math.sin(angle) * x + Math.cos(angle) * y) + ty] as [number, number]);
    const t = estimateSimilarity(src, SFACE_TEMPLATE);
    src.forEach((p, i) => {
      const [u, v] = applySimilarity(t, p);
      expect(u).toBeCloseTo(SFACE_TEMPLATE[i][0], 4);
      expect(v).toBeCloseTo(SFACE_TEMPLATE[i][1], 4);
    });
  });
  test("rejects degenerate landmarks", () => {
    expect(() => estimateSimilarity(Array(5).fill([10, 10]), SFACE_TEMPLATE)).toThrow();
  });
});

describe("YuNet decoding", () => {
  test("input tensor is BGR planar and zero padded", () => {
    const px = new Uint8Array([10, 20, 30, 40, 50, 60]); // two RGB pixels
    const t = toYunetInput(px, 2, 1, 3);
    const plane = YUNET_SIZE * YUNET_SIZE;
    expect([t[0], t[plane], t[2 * plane]]).toEqual([30, 20, 10]);
    expect([t[1], t[plane + 1], t[2 * plane + 1]]).toEqual([60, 50, 40]);
    expect(t[2]).toBe(0);
    expect(() => toYunetInput(px, 641, 1, 3)).toThrow();
  });
  test("decodes one confident anchor into a box with landmarks", () => {
    const outputs: Record<string, { data: Float32Array }> = {};
    for (const s of [8, 16, 32]) {
      const n = (YUNET_SIZE / s) ** 2;
      outputs[`cls_${s}`] = { data: new Float32Array(n) };
      outputs[`obj_${s}`] = { data: new Float32Array(n) };
      outputs[`bbox_${s}`] = { data: new Float32Array(n * 4) };
      outputs[`kps_${s}`] = { data: new Float32Array(n * 10) };
    }
    const cols = YUNET_SIZE / 32, i = 3 * cols + 5; // row 3, col 5 at stride 32
    outputs.cls_32.data[i] = 0.9; outputs.obj_32.data[i] = 0.9;
    outputs.bbox_32.data.set([0.5, 0.5, Math.log(2), Math.log(3)], i * 4);
    const faces = decodeYunet(outputs, 0.5);
    expect(faces).toHaveLength(1);
    expect(faces[0].score).toBeCloseTo(0.9);
    expect(faces[0].box.map((v) => Math.round(v))).toEqual([144, 64, 64, 96]); // centre (176, 112), 64x96
    expect(faces[0].landmarks[0]).toEqual([160, 96]);
  });
  test("non-maximum suppression keeps the best of overlapping boxes", () => {
    const f = (x: number, score: number): DetectedFace => ({ box: [x, 0, 100, 100], score, landmarks: Array(5).fill([0, 0]) as DetectedFace["landmarks"] });
    expect(iou([0, 0, 10, 10], [0, 0, 10, 10])).toBe(1);
    expect(iou([0, 0, 10, 10], [20, 0, 10, 10])).toBe(0);
    const kept = nms([f(0, 0.7), f(10, 0.9), f(300, 0.8)], 0.3);
    expect(kept.map((k) => k.score)).toEqual([0.9, 0.8]);
  });
});

describe("selfie quality rules", () => {
  const good = { brightness: 130, contrast: 50, sharpness: 400, size: 200, roll: 2, yaw: 0.05, score: 0.95 };
  test("a good selfie has no issues", () => expect(qualityIssues(good, SELFIE_LIMITS)).toEqual([]));
  test("each problem is reported", () => {
    expect(qualityIssues({ ...good, brightness: 30 }, SELFIE_LIMITS)).toContain("too_dark");
    expect(qualityIssues({ ...good, brightness: 240 }, SELFIE_LIMITS)).toContain("too_bright");
    expect(qualityIssues({ ...good, sharpness: 3 }, SELFIE_LIMITS)).toContain("blurry");
    expect(qualityIssues({ ...good, size: 40 }, SELFIE_LIMITS)).toContain("too_small");
    expect(qualityIssues({ ...good, roll: 40 }, SELFIE_LIMITS)).toContain("tilted");
    expect(qualityIssues({ ...good, yaw: 0.8 }, SELFIE_LIMITS)).toContain("turned");
    expect(qualityIssues({ ...good, score: 0.5 }, SELFIE_LIMITS)).toContain("low_confidence");
  });
});

describe("camera permission failures", () => {
  test("getUserMedia errors map to clear problems", () => {
    expect(describeCameraError({ name: "NotAllowedError" })).toBe("denied");
    expect(describeCameraError({ name: "SecurityError" })).toBe("denied");
    expect(describeCameraError({ name: "NotFoundError" })).toBe("no_camera");
    expect(describeCameraError({ name: "NotReadableError" })).toBe("in_use");
    expect(describeCameraError({ name: "OverconstrainedError" })).toBe("overconstrained");
    expect(describeCameraError(new Error("x"))).toBe("unknown");
    expect(describeCameraError(null, { secure: false })).toBe("insecure");
    expect(describeCameraError(null, { hasMediaDevices: false })).toBe("unsupported");
  });
  test("face position hints", () => {
    expect(positionHint([300, 200, 60, 60], 640, 480)).toBe("move_closer");
    expect(positionHint([20, 0, 600, 470], 640, 480)).toBe("move_back");
    expect(positionHint([10, 150, 200, 200], 640, 480)).toBe("center");
    expect(positionHint([220, 130, 200, 200], 640, 480)).toBeNull();
  });
});

describe("biometric encryption", () => {
  const key = randomBytes(32);
  const v = l2normalize(Array.from({ length: 128 }, (_, i) => Math.sin(i)));
  test("round-trips a template", () => {
    const enc = encryptEmbedding(v, key, "face:photo");
    expect(enc.length).toBe(12 + 16 + 512);
    expect(Array.from(decryptEmbedding(enc, key, "face:photo"))).toEqual(Array.from(v));
  });
  test("ciphertext does not contain the plaintext and differs every time", () => {
    const a = encryptEmbedding(v, key, "x"), b = encryptEmbedding(v, key, "x");
    expect(a.equals(b)).toBe(false);
    expect(a.includes(Buffer.from(v.buffer).subarray(0, 16))).toBe(false);
  });
  test("tampering, a wrong key or a moved row is detected", () => {
    const enc = encryptEmbedding(v, key, "face1:photo1");
    const bad = Buffer.from(enc); bad[40] ^= 1;
    expect(() => decryptEmbedding(bad, key, "face1:photo1")).toThrow();
    expect(() => decryptEmbedding(enc, randomBytes(32), "face1:photo1")).toThrow();
    expect(() => decryptEmbedding(enc, key, "face2:photo1")).toThrow();
  });
});

describe("helpers", () => {
  test("rate limiter allows N per window, then blocks with Retry-After", () => {
    const r = new RateLimiter();
    for (let i = 0; i < 3; i++) expect(r.take("k", 3, 60_000, 1000 + i).ok).toBe(true);
    const blocked = r.take("k", 3, 60_000, 2000);
    expect(blocked.ok).toBe(false);
    expect(blocked.retryAfter).toBe(59);
    expect(r.take("k", 3, 60_000, 62_000).ok).toBe(true);
    expect(r.take("other", 3, 60_000, 2000).ok).toBe(true);
  });
  test("zip checksums and sizes", () => {
    expect(crc32(Buffer.from("The quick brown fox jumps over the lazy dog"))).toBe(0x414fa339);
    expect(zipSize([{ name: "a.jpg", path: "", size: 100 }])).toBe(30 + 5 + 100 + 46 + 5 + 22);
  });
});
