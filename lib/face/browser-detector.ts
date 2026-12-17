import { decodeYunet, mapFace, nms, toYunetInput, YUNET_SIZE, type DetectedFace } from "./yunet";

/**
 * In-browser YuNet for live camera guidance only. Frames never leave the device: this runs on
 * a small canvas copy of the video. Matching itself happens on the server after the visitor
 * presses Capture. Loaded lazily (~15 MB WebAssembly) when the camera step opens.
 */
type Ort = typeof import("onnxruntime-web");
type Session = import("onnxruntime-web").InferenceSession;

let loading: Promise<{ ort: Ort; session: Session }> | null = null;

export function loadBrowserDetector() {
  loading ??= (async () => {
    const ort = (await import("onnxruntime-web/wasm")) as unknown as Ort;
    ort.env.wasm.wasmPaths = "/face/";
    ort.env.wasm.numThreads = 1; // no cross-origin isolation needed
    ort.env.logLevel = "error";
    const session = await ort.InferenceSession.create("/face/yunet.onnx", { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
    return { ort, session };
  })();
  loading.catch(() => { loading = null; });
  return loading;
}

const tensorBuf = typeof Float32Array !== "undefined" ? new Float32Array(3 * YUNET_SIZE * YUNET_SIZE) : null;

/** Detects faces in RGBA pixels (at most 640 px each side). Boxes come back in the same pixel space. */
export async function detectInPixels(pixels: Uint8ClampedArray, width: number, height: number, threshold = 0.7): Promise<DetectedFace[]> {
  const { ort, session } = await loadBrowserDetector();
  const input = toYunetInput(pixels, width, height, 4, tensorBuf!);
  const out = await session.run({ input: new ort.Tensor("float32", input, [1, 3, YUNET_SIZE, YUNET_SIZE]) });
  return nms(decodeYunet(out as never, threshold).map((f) => mapFace(f, 1)), 0.35);
}
