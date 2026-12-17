'use client';

import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { AlertTriangle, Camera, Check, CloudUpload, ImagePlus, Loader2, LogOut, RefreshCw, ShieldCheck, Smartphone, SwitchCamera, X, Zap } from "lucide-react";
import Brand from "./Logo";
import { api, ApiError, postJson } from "@/lib/client/api";

type Info = {
  phone: { id: string; name: string; uploads: number };
  link: { label: string; album: string; event: string; requireReview: boolean; remaining: number | null; expiresAt: string | null };
};
type Item = { key: string; name: string; url: string; state: "waiting" | "sending" | "done" | "duplicate" | "failed"; progress: number; error?: string; file: Blob };

const OK_TYPES = ["image/jpeg", "image/png", "image/webp"];
const PARALLEL = 3;

/** Photos the server can't read (e.g. HEIC from some iPhones) are converted to JPEG on the phone first. */
async function normalise(file: File): Promise<Blob> {
  if (OK_TYPES.includes(file.type)) return file;
  const bmp = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  canvas.getContext("2d")!.drawImage(bmp, 0, 0);
  bmp.close();
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("convert"))), "image/jpeg", 0.92));
}

function send(item: Item, onProgress: (p: number) => void): Promise<{ status: number; body: { status?: string; error?: string; message?: string } }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/contribute");
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.onload = () => { let body = {}; try { body = JSON.parse(xhr.responseText); } catch {} resolve({ status: xhr.status, body }); };
    xhr.onerror = () => reject(new Error("offline"));
    const form = new FormData();
    form.set("file", item.file, item.name);
    xhr.send(form);
  });
}

/**
 * "Connected phone" page, opened from the team's upload QR code. The phone takes event photos (its own
 * camera app, or a rapid in-page camera on https) and sends each one straight to the album, in the background.
 */
export default function Contribute() {
  const [info, setInfo] = useState<Info | null>(null);
  const [state, setState] = useState<"checking" | "connect" | "ready" | "closed">("checking");
  const [token, setToken] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [sent, setSent] = useState(0);
  const [rapid, setRapid] = useState(false);
  const queue = useRef<Item[]>([]);
  const running = useRef(0);
  const stopped = useRef(false);
  const camInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const t = window.location.hash.slice(1);
    if (t) {
      setToken(t);
      window.history.replaceState(null, "", "/contribute");
      setState("connect");
      // Already connected on this phone? Then skip the name step.
      api<Info>("/api/contribute").then((r) => { setInfo(r); setState("ready"); }, () => {});
      return;
    }
    api<Info>("/api/contribute").then((r) => { setInfo(r); setState("ready"); }, (e: ApiError) => { setError(e.message); setState(e.code === "link_closed" ? "closed" : "connect"); });
  }, []);

  const connect = async (e: FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setError(null);
    try { const r = await postJson<Info>("/api/contribute/connect", { token, name }); setInfo(r); setState("ready"); } catch (err) { setError((err as Error).message); if ((err as ApiError).code === "link_closed") setState("closed"); }
  };

  const update = (key: string, patch: Partial<Item>) => setItems((l) => l.map((i) => (i.key === key ? { ...i, ...patch } : i)));

  const pump = useCallback(() => {
    while (running.current < PARALLEL && queue.current.length && !stopped.current) {
      const item = queue.current.shift()!;
      running.current++;
      void (async () => {
        update(item.key, { state: "sending", progress: 0 });
        for (let attempt = 1; ; attempt++) {
          try {
            const r = await send(item, (p) => update(item.key, { progress: p }));
            if (r.status === 201) { update(item.key, { state: "done", progress: 1 }); setSent((n) => n + 1); break; }
            if (r.status === 200) { update(item.key, { state: "duplicate", progress: 1 }); break; }
            if (r.status === 429 && attempt < 5) { await new Promise((res) => setTimeout(res, 15_000)); continue; }
            if (r.status === 401 || r.status === 410) { stopped.current = true; setError(r.body.message ?? "This phone is no longer connected."); setState(r.status === 410 ? "closed" : "connect"); }
            update(item.key, { state: "failed", error: r.body.message ?? "Not sent" });
            break;
          } catch {
            if (attempt >= 4) { update(item.key, { state: "failed", error: "No connection. Tap to try again." }); break; }
            await new Promise((res) => setTimeout(res, 1500 * attempt));
          }
        }
        running.current--;
        pump();
      })();
    }
  }, []);

  const add = useCallback(async (files: File[] | Blob[], names?: string[]) => {
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const key = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      let blob: Blob;
      try { blob = f instanceof File ? await normalise(f) : f; } catch { setError("One photo couldn't be read. Try taking it again."); continue; }
      const name = names?.[i] ?? (f instanceof File && f.name ? f.name.replace(/\.(heic|heif)$/i, ".jpg") : `phone-${new Date().toISOString().replace(/[:.]/g, "-")}.jpg`);
      const item: Item = { key, name, url: URL.createObjectURL(blob), state: "waiting", progress: 0, file: blob };
      setItems((l) => [item, ...l].slice(0, 60));
      queue.current.push(item);
    }
    pump();
  }, [pump]);

  const picked = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (files.length) void add(files);
  };
  const retry = (it: Item) => {
    if (it.state !== "failed") return;
    stopped.current = false;
    update(it.key, { state: "waiting", error: undefined });
    queue.current.push(it);
    pump();
  };
  const leave = async () => {
    await api("/api/contribute", { method: "DELETE" }).catch(() => {});
    setInfo(null);
    setState(token ? "connect" : "closed");
    setError("This phone is disconnected.");
  };

  const live = typeof window !== "undefined" && window.isSecureContext && !!navigator.mediaDevices?.getUserMedia;
  const pending = items.filter((i) => i.state === "waiting" || i.state === "sending").length;

  return (
    <main className="cb">
      <header className="cb-top"><Brand href="/" /></header>

      {state === "checking" && <p className="cb-muted"><Loader2 className="spin" size={18} /> Connecting…</p>}

      {state === "closed" && (
        <section className="cb-card">
          <span className="cb-icon bad"><AlertTriangle size={26} /></span>
          <h1>Upload closed</h1>
          <p>{error ?? "This upload QR code has been switched off or has expired."} Ask the AJM team for a new QR code.</p>
        </section>
      )}

      {state === "connect" && (
        <form className="cb-card" onSubmit={connect}>
          <span className="cb-icon"><Smartphone size={26} /></span>
          <h1>Connect this phone</h1>
          <p>You&apos;ll be able to take photos of the event and send them straight to the AJM team.</p>
          {token ? (
            <>
              <label className="cb-field"><span>Your name (optional, shown to the team)</span><input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="e.g. Raj, camera 2" autoComplete="nickname" /></label>
              <button className="pill cb-wide"><span className="lead"><Zap size={18} /></span> Connect</button>
            </>
          ) : <p className="cb-muted">Scan the team&apos;s upload QR code with your phone camera to connect.</p>}
          {error && <p className="cb-error" role="alert"><AlertTriangle size={15} /> {error}</p>}
          <p className="cb-small"><ShieldCheck size={14} /> Only send photos of the event. The team checks photos before they are published.</p>
        </form>
      )}

      {state === "ready" && info && (
        <>
          <section className="cb-card cb-connected">
            <p className="cb-live"><i /> Connected{info.phone.name ? ` as ${info.phone.name}` : ""}</p>
            <h1>{info.link.event}</h1>
            <p className="cb-muted">Photos go to <b>{info.link.album}</b>{info.link.requireReview ? ". The team reviews them before they appear in the gallery." : "."}</p>
            <div className="cb-count"><b>{sent + info.phone.uploads}</b><span>photos sent from this phone</span>{pending > 0 && <em><CloudUpload size={15} /> {pending} sending</em>}</div>

            <input ref={camInput} type="file" accept="image/*" capture="environment" hidden onChange={picked} />
            <div className="cb-actions">
              {live ? (
                <button className="pill cb-wide" onClick={() => setRapid(true)}><span className="lead"><Camera size={20} /></span> Open camera</button>
              ) : (
                <button className="pill cb-wide" onClick={() => camInput.current?.click()}><span className="lead"><Camera size={20} /></span> Take a photo</button>
              )}
              <label className="ghost cb-wide cb-file">
                <input type="file" accept="image/*" multiple onChange={picked} />
                <span><ImagePlus size={17} /></span> Choose from gallery
              </label>
              {live && <button className="text-link" onClick={() => camInput.current?.click()}>Use the phone&apos;s camera app instead</button>}
            </div>
            {error && <p className="cb-error" role="alert"><AlertTriangle size={15} /> {error}</p>}
            {info.link.remaining != null && <p className="cb-small">{info.link.remaining} photos left on this QR code.</p>}
          </section>

          {items.length > 0 && (
            <ul className="cb-items">
              {items.map((it) => (
                <li key={it.key} className={`is-${it.state}`} onClick={() => retry(it)}>
                  <img src={it.url} alt="" />
                  <span className="cb-state">
                    {it.state === "done" ? <Check size={16} /> : it.state === "failed" ? <RefreshCw size={16} /> : it.state === "duplicate" ? <Check size={16} /> : <Loader2 className="spin" size={16} />}
                  </span>
                  {it.state === "sending" && <i className="cb-bar" style={{ transform: `scaleX(${it.progress})` }} />}
                  {it.state === "failed" && <em>{it.error}</em>}
                  {it.state === "duplicate" && <em>Already sent</em>}
                </li>
              ))}
            </ul>
          )}

          <button className="text-link cb-leave" onClick={leave}><LogOut size={15} /> Disconnect this phone</button>
          {rapid && <RapidCamera onShot={(b) => add([b])} onClose={() => setRapid(false)} sending={pending} sent={sent} />}
        </>
      )}
    </main>
  );
}

/** Full-screen camera: every tap of the shutter sends a photo in the background, so the photographer keeps shooting. */
function RapidCamera({ onShot, onClose, sending, sent }: { onShot: (b: Blob) => void; onClose: () => void; sending: number; sent: number }) {
  const video = useRef<HTMLVideoElement>(null);
  const [facing, setFacing] = useState<"environment" | "user">("environment");
  const [problem, setProblem] = useState<string | null>(null);
  const [flash, setFlash] = useState(false);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let lock: { release: () => Promise<void> } | null = null;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facing }, width: { ideal: 3840 }, height: { ideal: 2160 } }, audio: false });
        if (video.current) { video.current.srcObject = stream; await video.current.play().catch(() => {}); }
        setProblem(null);
        lock = await (navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } }).wakeLock?.request("screen").catch(() => null) ?? null;
      } catch (e) {
        const n = (e as DOMException).name;
        setProblem(n === "NotAllowedError" ? "Camera permission was turned off. Allow the camera for this site in your browser settings, or use the phone's camera app." : "The camera couldn't start. Close other apps using it and try again.");
      }
    })();
    return () => { stream?.getTracks().forEach((t) => t.stop()); void lock?.release().catch(() => {}); };
  }, [facing]);

  const shoot = () => {
    const v = video.current;
    if (!v?.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    canvas.getContext("2d")!.drawImage(v, 0, 0);
    canvas.toBlob((b) => { if (b) onShot(b); }, "image/jpeg", 0.93);
    setFlash(true);
    window.setTimeout(() => setFlash(false), 140);
    navigator.vibrate?.(30);
  };

  return (
    <div className="cb-rapid" role="dialog" aria-modal="true" aria-label="Camera">
      <video ref={video} playsInline muted className={facing === "user" ? "mirror" : ""} />
      {flash && <i className="cb-flash" />}
      {problem && <p className="cb-error cb-rapid-msg" role="alert"><AlertTriangle size={15} /> {problem}</p>}
      <div className="cb-rapid-top">
        <button onClick={onClose} aria-label="Close camera"><X size={22} /></button>
        <span>{sent} sent{sending ? ` · ${sending} sending` : ""}</span>
        <button onClick={() => setFacing((f) => (f === "environment" ? "user" : "environment"))} aria-label="Switch camera"><SwitchCamera size={22} /></button>
      </div>
      <button className="cb-shutter" onClick={shoot} aria-label="Take photo" disabled={!!problem}><i /></button>
    </div>
  );
}
