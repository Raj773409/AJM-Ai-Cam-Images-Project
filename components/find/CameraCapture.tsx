'use client';

import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import { AlertTriangle, Camera, Check, Glasses, ImagePlus, Lightbulb, RefreshCw, ScanFace, ShieldCheck, Smile } from "lucide-react";
import { CAMERA_TEXT, describeCameraError, positionHint, type CameraProblem } from "@/lib/face/camera";
import { ISSUE_TEXT, measureFace, qualityIssues, SELFIE_LIMITS, type QualityIssue } from "@/lib/face/quality";

type Hint = QualityIssue | "move_closer" | "move_back" | "center" | "loading" | "ok";
const HINT_TEXT: Record<Hint, string> = {
  ...ISSUE_TEXT,
  move_closer: "Move a little closer.",
  move_back: "Move back a little so your whole face fits.",
  center: "Center your face inside the frame.",
  loading: "Position your face inside the frame.",
  ok: "Looks great. Hold still and tap Capture."
};
/** Live checks are looser than the server's: the preview is small and the server has the final say. */
const LIVE_LIMITS = { ...SELFIE_LIMITS, minSize: 0, minSharpness: 0, minScore: 0.6, minContrast: 10 };
const MAX_SIDE = 1280;

async function toJpeg(source: CanvasImageSource, w: number, h: number): Promise<Blob> {
  const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext("2d")!.drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("encode failed"))), "image/jpeg", 0.92));
}

/**
 * Front-camera capture with live, on-device guidance. Nothing is captured or sent until the visitor
 * presses Capture and then confirms with "Use this photo".
 */
export default function CameraCapture({ onSubmit, serverIssues, busy, initialFile }: { onSubmit: (photo: Blob) => void; serverIssues?: string[]; busy?: boolean; initialFile?: File | null }) {
  const video = useRef<HTMLVideoElement>(null);
  const nativeInput = useRef<HTMLInputElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const loop = useRef<number | null>(null);
  const goodFrames = useRef(0);
  const [state, setState] = useState<"starting" | "live" | "captured" | "error">("starting");
  const [problem, setProblem] = useState<CameraProblem | null>(null);
  const [hint, setHint] = useState<Hint>("loading");
  const [checks, setChecks] = useState({ face: false, light: false, straight: false });
  const [guide, setGuide] = useState<"pending" | "ready" | "basic">("pending");
  const [shot, setShot] = useState<{ blob: Blob; url: string } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const initialFileRef = useRef(initialFile);

  const stop = useCallback(() => {
    if (loop.current) window.clearTimeout(loop.current);
    loop.current = null;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }, []);

  const start = useCallback(async () => {
    setState("starting");
    setProblem(null);
    if (!window.isSecureContext) { setProblem(describeCameraError(null, { secure: false })); setState("error"); return; }
    if (!navigator.mediaDevices?.getUserMedia) { setProblem(describeCameraError(null, { hasMediaDevices: false })); setState("error"); return; }
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false });
      stream.current = s;
      if (video.current) { video.current.srcObject = s; await video.current.play().catch(() => {}); }
      setState("live");
    } catch (e) {
      setProblem(describeCameraError(e));
      setState("error");
    }
  }, []);

  useEffect(() => {
    // A photo already taken with the phone's own camera: show it instead of starting the live camera.
    if (!initialFileRef.current) void start();
    // The on-device detector is a large download: skip it when the visitor asked to save data.
    const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
    if (saveData) setGuide("basic");
    else import("@/lib/face/browser-detector").then((m) => m.loadBrowserDetector()).then(() => setGuide("ready"), () => setGuide("basic"));
    return stop;
  }, [start, stop]);
  useEffect(() => () => { if (shot) URL.revokeObjectURL(shot.url); }, [shot]);

  // Live guidance: a small copy of the frame, analysed on this device a few times a second.
  useEffect(() => {
    if (state !== "live") return;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    let cancelled = false;
    const tick = async () => {
      const v = video.current;
      if (cancelled || !v || v.readyState < 2 || !v.videoWidth) { loop.current = window.setTimeout(tick, 200); return; }
      const scale = 320 / Math.max(v.videoWidth, v.videoHeight);
      canvas.width = Math.round(v.videoWidth * scale);
      canvas.height = Math.round(v.videoHeight * scale);
      ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      let next = "loading" as Hint;
      let c = { face: false, light: false, straight: false };
      if (guide === "ready") {
        try {
          const { detectInPixels } = await import("@/lib/face/browser-detector");
          const faces = (await detectInPixels(data, canvas.width, canvas.height, 0.6)).sort((a, b) => b.box[2] * b.box[3] - a.box[2] * a.box[3]);
          if (!faces.length) next = "no_face";
          else {
            const f = faces[0];
            const q = measureFace(data, canvas.width, canvas.height, 4, f);
            const issues = qualityIssues(q, LIVE_LIMITS);
            const pos = positionHint(f.box, canvas.width, canvas.height);
            c = { face: !pos, light: !issues.some((i) => ["too_dark", "too_bright", "low_contrast"].includes(i)), straight: !issues.some((i) => i === "tilted" || i === "turned") };
            if (faces[1] && faces[1].box[2] * faces[1].box[3] > 0.4 * f.box[2] * f.box[3]) next = "multiple_faces";
            else next = issues[0] ?? pos ?? "ok";
          }
        } catch {
          setGuide("basic");
        }
      } else {
        // Basic mode: lighting from the centre of the frame only.
        let sum = 0, n = 0;
        for (let y = Math.floor(canvas.height * 0.25); y < canvas.height * 0.75; y += 2) for (let x = Math.floor(canvas.width * 0.3); x < canvas.width * 0.7; x += 2) { const i = (y * canvas.width + x) * 4; sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]; n++; }
        const mean = sum / n;
        next = mean < 55 ? "too_dark" : mean > 225 ? "too_bright" : "loading";
        c = { face: false, light: next === "loading", straight: false };
      }
      goodFrames.current = next === "ok" ? goodFrames.current + 1 : 0;
      setHint(next === "ok" && goodFrames.current < 2 ? "loading" : next);
      setChecks(c);
      if (!cancelled) loop.current = window.setTimeout(tick, 220);
    };
    void tick();
    return () => { cancelled = true; if (loop.current) window.clearTimeout(loop.current); };
  }, [state, guide]);

  const capture = async () => {
    const v = video.current;
    if (!v?.videoWidth) return;
    const blob = await toJpeg(v, v.videoWidth, v.videoHeight);
    setShot({ blob, url: URL.createObjectURL(blob) });
    setState("captured");
    stop();
  };
  const liveCamera = () => typeof window !== "undefined" && window.isSecureContext && !!navigator.mediaDevices?.getUserMedia;
  const retake = () => {
    setShot(null);
    // Without a live camera, retaking reopens the phone's own camera.
    if (!liveCamera()) { setProblem(describeCameraError(null, { secure: window.isSecureContext, hasMediaDevices: !!navigator.mediaDevices })); setState("error"); nativeInput.current?.click(); return; }
    void start();
  };
  const pickFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) await openFile(file);
  };
  async function openFile(file: File) {
    setFileError(null);
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
      const blob = await toJpeg(bmp, bmp.width, bmp.height);
      bmp.close();
      stop();
      setShot({ blob, url: URL.createObjectURL(blob) });
      setState("captured");
    } catch {
      setFileError("We couldn't open that photo. Try a JPG or PNG.");
      // Opened straight from the phone's camera: offer the camera buttons again instead of a blank frame.
      if (!stream.current) { setProblem((p) => p ?? describeCameraError(null, { secure: window.isSecureContext, hasMediaDevices: !!navigator.mediaDevices })); setState((s) => (s === "starting" ? "error" : s)); }
    }
  }
  useEffect(() => { if (initialFile) void openFile(initialFile); }, [initialFile]); // eslint-disable-line react-hooks/exhaustive-deps

  const ready = hint === "ok";
  const issues = (serverIssues ?? []).filter((i): i is QualityIssue => i in ISSUE_TEXT);

  return (
    <div className="fx-capture">
      <input ref={nativeInput} type="file" accept="image/*" capture="user" onChange={pickFile} hidden />
      <div className={`fx-cam ${ready ? "is-ready" : ""} ${state === "captured" ? "is-captured" : ""}`}>
        <video ref={video} playsInline muted aria-label="Camera preview" hidden={state === "captured" || state === "error"} />
        {shot && <img src={shot.url} alt="The photo you took" className="fx-shot" />}
        {state === "error" && problem && (
          <div className="fx-cam-error" role="alert">
            <span><AlertTriangle size={26} /></span>
            <b>{CAMERA_TEXT[problem].title}</b>
            <p>{CAMERA_TEXT[problem].body}</p>
            {/* The phone's own camera app: works where the in-page camera is not allowed (e.g. a non-https address). */}
            <label className="pill fx-file fx-native-cam">
              <input type="file" accept="image/*" capture="user" onChange={pickFile} />
              <span className="lead"><Camera size={18} /></span> Take a selfie
            </label>
            <button className="ghost" onClick={() => void start()}><span><RefreshCw size={16} /></span> Try the camera again</button>
          </div>
        )}
        {state !== "error" && (
          <>
            <i className="fx-corner tl" /><i className="fx-corner tr" /><i className="fx-corner bl" /><i className="fx-corner br" />
            <span className="fx-chip"><i />{state === "starting" ? "Starting camera…" : state === "captured" ? "Photo taken" : guide === "pending" ? "Camera ready · loading guide" : "Camera ready"}</span>
            {state === "live" && <p className="fx-hint" aria-live="polite">{HINT_TEXT[hint]}</p>}
          </>
        )}
      </div>

      <div className="fx-capture-side">
        <h2>{state === "captured" ? "Use this photo?" : "Take a clear photo"}</h2>
        <p className="fx-sub">{state === "captured" ? "Make sure your face is sharp and well lit. Nothing is sent until you tap Use this photo." : "Position your face in the frame and capture a clear photo to find your pictures."}</p>
        {issues.length > 0 && (
          <div className="fx-issues" role="alert">
            <b><AlertTriangle size={16} /> We need a clearer photo</b>
            <ul>{issues.map((i) => <li key={i}>{ISSUE_TEXT[i]}</li>)}</ul>
          </div>
        )}
        <ul className="fx-tips">
          <li className={checks.face ? "on" : undefined}><span><ScanFace size={18} /></span>Look directly at the camera.{checks.face && <Check size={16} />}</li>
          <li className={checks.light ? "on" : undefined}><span><Lightbulb size={18} /></span>Make sure your face is well lit.{checks.light && <Check size={16} />}</li>
          <li><span><Glasses size={18} /></span>Remove sunglasses or a mask.</li>
          <li className={checks.straight ? "on" : undefined}><span><Smile size={18} /></span>Keep your head level and natural.{checks.straight && <Check size={16} />}</li>
        </ul>
        <div className="fx-actions">
          {state === "captured" && shot ? (
            <>
              <button className="pill" onClick={() => onSubmit(shot.blob)} disabled={busy}>{busy ? "Sending…" : "Use this photo"} <span><Check size={17} /></span></button>
              <button className="ghost" onClick={retake} disabled={busy}><span><RefreshCw size={16} /></span> Retake</button>
            </>
          ) : (
            <button className="pill" onClick={capture} disabled={state !== "live"}><span className="lead"><Camera size={18} /></span> Capture photo</button>
          )}
          <label className="ghost fx-file">
            <input type="file" accept="image/jpeg,image/png,image/webp,image/*" onChange={pickFile} />
            <span><ImagePlus size={16} /></span> Choose from device
          </label>
        </div>
        {fileError && <p className="fx-error" role="alert">{fileError}</p>}
        <p className="fx-privacy"><ShieldCheck size={15} /> The camera preview stays on your device. Only the photo you choose is sent, and it is deleted as soon as the search finishes.</p>
      </div>
    </div>
  );
}
