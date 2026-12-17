'use client';

import { useCallback, useEffect, useRef, useState, type DragEvent, type FormEvent } from "react";
import { AlertTriangle, Check, Clock, Database, Gauge, KeyRound, ListChecks, RefreshCw, ScanFace, ShieldAlert, Trash2, UploadCloud, X } from "lucide-react";
import { api, ApiError, postJson } from "@/lib/client/api";

type Overview = {
  photos: Record<string, number>;
  faces: number;
  queue: Record<string, number> & { searchesWaiting: number };
  failedJobs: { id: number; photo_id: string | null; original_name: string | null; attempts: number; error: string; finished_at: string }[];
  searches: {
    last7Days: Record<string, number>;
    daily: { day: string; n: number }[];
    latencyMs: { p50: number | null; p95: number | null; samples: number };
    avgMatches: number | null;
    recent: { id: string; status: string; matches: number; possible: number; ms: number | null; at: string; issues: string[]; error: string | null }[];
  };
  downloads: { kind: string; n: number; photos: number; bytes: number }[];
  consents7d: number;
  settings: { mode: string; thresholds: { strong: number; match: number; possible: number }; minIndexFace: number; searchRetentionHours: number; faceRetentionDays: number; model: string; policyVersion: string };
};
type Album = { id: string; title: string; visibility: string; faceSearch: boolean; photos: number; indexed: number; faces: number };
type Ev = { id: string; title: string; event_date: string | null; albums: Album[] };
type UploadRow = { name: string; status: string; progress: number; error?: string };

const STATUS_LABEL: Record<string, string> = { completed: "Matched", no_match: "No match", no_face: "No face", rejected: "Retake asked", failed: "Failed", deleted: "Deleted by guest", expired: "Expired", processing: "Processing", queued: "Queued" };
const ago = (iso: string) => {
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`;
};

function upload(albumId: string, file: File, onProgress: (p: number) => void) {
  return new Promise<{ results: { name: string; status: string; error?: string }[] }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const form = new FormData();
    form.set("albumId", albumId);
    form.append("files", file);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      const body = JSON.parse(xhr.responseText || "{}");
      if (xhr.status >= 400) reject(new Error(body.message || "Upload failed")); else resolve(body);
    };
    xhr.onerror = () => reject(new Error("Network error"));
    xhr.open("POST", "/api/admin/photos");
    xhr.send(form);
  });
}

/** Phase 2 admin: real face-index, queue, search and deletion controls. Everything here comes from the server. */
export default function FaceSearchAdmin() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [data, setData] = useState<Overview | null>(null);
  const [events, setEvents] = useState<Ev[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [album, setAlbum] = useState<string>("");
  const [uploads, setUploads] = useState<UploadRow[]>([]);
  const [drag, setDrag] = useState(false);
  const [confirmAll, setConfirmAll] = useState("");
  const timer = useRef<number | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [o, e] = await Promise.all([api<Overview>("/api/admin/overview"), api<{ events: Ev[] }>("/api/admin/events")]);
      setData(o);
      setEvents(e.events);
      setAlbum((a) => a || e.events[0]?.albums[0]?.id || "");
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setAuthed(false);
      else setError((e as Error).message);
    }
  }, []);

  useEffect(() => { api<{ admin: boolean }>("/api/admin/session").then((r) => setAuthed(r.admin), () => setAuthed(false)); }, []);
  useEffect(() => { if (authed) void refresh(); }, [authed, refresh]);
  // Poll while work is in flight so the queue visibly drains.
  useEffect(() => {
    if (!authed || !data) return;
    const busy = (data.queue.queued ?? 0) + (data.queue.running ?? 0) + data.queue.searchesWaiting > 0 || uploads.some((u) => u.progress < 1);
    timer.current = window.setTimeout(refresh, busy ? 1500 : 8000);
    return () => { if (timer.current) window.clearTimeout(timer.current); };
  }, [authed, data, uploads, refresh]);

  const login = async (e: FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    try {
      await postJson("/api/admin/session", { password });
      setPassword("");
      setAuthed(true);
    } catch (err) {
      setLoginError((err as Error).message);
    }
  };
  const act = async (fn: () => Promise<unknown>, done: string) => {
    setError(null);
    try { await fn(); setMessage(done); window.setTimeout(() => setMessage(null), 3500); await refresh(); } catch (e) { setError((e as Error).message); }
  };
  const addFiles = async (files: FileList | null) => {
    if (!files?.length || !album) return;
    const list = Array.from(files).filter((f) => f.type.startsWith("image/"));
    const start = uploads.length;
    setUploads((u) => [...u, ...list.map((f) => ({ name: f.name, status: "Uploading", progress: 0 }))]);
    for (const [i, f] of list.entries()) {
      const set = (p: Partial<UploadRow>) => setUploads((u) => u.map((row, k) => (k === start + i ? { ...row, ...p } : row)));
      try {
        const r = await upload(album, f, (p) => set({ progress: p * 0.98 }));
        const res = r.results[0];
        set({ progress: 1, status: res.status === "queued" ? "Queued for indexing" : res.status === "duplicate" ? "Already uploaded" : res.status === "unsupported" ? "Unsupported type (JPEG, PNG or WebP only)" : "Not an image", error: res.error });
      } catch (e) {
        set({ progress: 1, status: "Failed", error: (e as Error).message });
      }
    }
    void refresh();
  };
  const drop = (e: DragEvent) => { e.preventDefault(); setDrag(false); void addFiles(e.dataTransfer.files); };

  if (authed === null) return <div className="ad-panel ad-anim"><p className="af-muted">Checking your session…</p></div>;
  if (!authed) {
    return (
      <form className="ad-panel af-login ad-anim" onSubmit={login}>
        <span className="af-login-icon"><KeyRound size={24} /></span>
        <h2>Team sign-in</h2>
        <p className="af-muted">Face search controls use live data. Sign in with the team password (ADMIN_PASSWORD).</p>
        <label className="af-field"><span>Password</span><input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
        {loginError && <p className="af-error" role="alert"><AlertTriangle size={15} /> {loginError}</p>}
        <button className="ad-btn" type="submit">Sign in</button>
      </form>
    );
  }
  if (!data) return <div className="ad-panel ad-anim"><p className="af-muted">Loading face search data…</p>{error && <p className="af-error">{error}</p>}</div>;

  const p = data.photos;
  const totalPhotos = Object.values(p).reduce((s, n) => s + n, 0);
  const processed = (p.indexed ?? 0) + (p.no_faces ?? 0);
  const searches7 = Object.values(data.searches.last7Days).reduce((s, n) => s + n, 0);
  const matched = data.searches.last7Days.completed ?? 0;
  const maxDay = Math.max(1, ...data.searches.daily.map((d) => d.n));
  const allAlbums = events.flatMap((e) => e.albums.map((a) => ({ ...a, event: e.title })));

  return (
    <div className="af">
      {(message || error) && <p className={error ? "af-error" : "af-ok"} role="status">{error ? <AlertTriangle size={15} /> : <Check size={15} />} {error || message}</p>}

      <div className="ad-grid">
        <article className="ad-stat ad-anim"><span><ScanFace size={20} /></span><p>Photos indexed</p><b>{processed}<small className="af-of"> / {totalPhotos}</small></b><small>{p.failed ? `${p.failed} failed` : "No failures"}</small></article>
        <article className="ad-stat ad-anim"><span><Database size={20} /></span><p>Face templates</p><b>{data.faces}</b><small>{data.settings.mode === "pgvector" ? "pgvector index" : "AES-256-GCM encrypted"}</small></article>
        <article className="ad-stat ad-anim"><span><ListChecks size={20} /></span><p>Processing queue</p><b>{(data.queue.queued ?? 0) + (data.queue.running ?? 0)}</b><small>{data.queue.searchesWaiting} searches waiting</small></article>
        <article className="ad-stat ad-anim"><span><Gauge size={20} /></span><p>Searches (7 days)</p><b>{searches7}</b><small>{searches7 ? `${Math.round((matched / searches7) * 100)}% found matches` : "None yet"}</small></article>

        <article className="ad-panel ad-wide ad-anim">
          <div className="ad-panel-head"><h2>Search activity</h2><Clock size={18} /></div>
          <div className="ad-bar af-bars">{data.searches.daily.map((d) => <span key={d.day} title={`${d.day}: ${d.n}`}><i style={{ height: `${(d.n / maxDay) * 100}%` }} /><small>{new Date(d.day).toLocaleDateString(undefined, { weekday: "short" }).slice(0, 2)}</small></span>)}</div>
          <dl className="af-kv">
            <div><dt>Latency p50</dt><dd>{data.searches.latencyMs.p50 ?? "—"} ms</dd></div>
            <div><dt>Latency p95</dt><dd>{data.searches.latencyMs.p95 ?? "—"} ms</dd></div>
            <div><dt>Avg. matches</dt><dd>{data.searches.avgMatches ?? "—"}</dd></div>
            <div><dt>Consents (7d)</dt><dd>{data.consents7d}</dd></div>
          </dl>
          <dl className="af-kv af-status">{Object.entries(data.searches.last7Days).map(([k, n]) => <div key={k}><dt>{STATUS_LABEL[k] ?? k}</dt><dd>{n}</dd></div>)}</dl>
        </article>

        <article className="ad-panel ad-anim">
          <div className="ad-panel-head"><h2>Upload to an album</h2><UploadCloud size={18} /></div>
          <label className="af-field"><span>Album</span>
            <select value={album} onChange={(e) => setAlbum(e.target.value)}>{allAlbums.map((a) => <option key={a.id} value={a.id}>{a.event} · {a.title}</option>)}</select>
          </label>
          <label className={`ad-drop ${drag ? "is-drag" : ""}`} onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={drop}>
            <input type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={(e) => { void addFiles(e.target.files); e.target.value = ""; }} />
            <span><UploadCloud size={26} /></span>
            <b>Drop event photos here</b>
            <small>The original is kept unchanged; previews are stored without metadata and the photo is queued for face indexing.</small>
          </label>
          {uploads.length > 0 && (
            <ul className="ad-uploads">
              {uploads.slice().reverse().map((u, i) => <li key={i}><div><b>{u.name}</b><small>{u.status}{u.error ? ` · ${u.error}` : ""}</small><i><em style={{ transform: `scaleX(${u.progress})` }} /></i></div>{u.progress >= 1 && !u.error ? <Check className="ad-ok" size={18} /> : null}</li>)}
            </ul>
          )}
        </article>

        <article className="ad-panel ad-wide ad-anim">
          <div className="ad-panel-head"><h2>Albums &amp; face indexing</h2><button className="text-link" onClick={() => act(() => postJson("/api/admin/biometric", { action: "reindex_excluded" }), "Excluded and failed photos queued again")}>Re-index excluded</button></div>
          <table className="ad-table af-table">
            <thead><tr><th>Album</th><th>Indexed</th><th>Faces</th><th>Visibility</th><th>Face search</th><th /></tr></thead>
            <tbody>
              {allAlbums.map((a) => (
                <tr key={a.id}>
                  <td><span><b>{a.title}</b><small>{a.event}</small></span></td>
                  <td>{a.indexed}/{a.photos}</td>
                  <td>{a.faces}</td>
                  <td>
                    <select aria-label={`Visibility of ${a.title}`} value={a.visibility} onChange={(e) => act(() => postJson("/api/admin/events", { albumId: a.id, visibility: e.target.value }, "PATCH"), "Album updated")}>
                      <option value="public">Public</option><option value="match_only">Matched guests only</option><option value="hidden">Hidden</option>
                    </select>
                  </td>
                  <td><button role="switch" aria-checked={a.faceSearch} aria-label={`Face search for ${a.title}`} className={`ad-switch ${a.faceSearch ? "on" : ""}`} onClick={() => act(() => postJson("/api/admin/events", { albumId: a.id, faceSearch: !a.faceSearch }, "PATCH"), "Album updated")}><i /></button></td>
                  <td><button className="ad-icon" title="Delete this album's face data" aria-label={`Delete face data for ${a.title}`} onClick={() => window.confirm(`Delete all face data for "${a.title}"? Its photos stay, but will not appear in face search until re-indexed.`) && act(() => postJson("/api/admin/biometric", { action: "delete_faces", scope: "album", id: a.id }), "Face data deleted")}><Trash2 size={16} /></button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </article>

        <article className="ad-panel ad-anim">
          <div className="ad-panel-head"><h2>Failed jobs</h2>{data.failedJobs.length > 0 && <button className="text-link" onClick={() => act(() => postJson("/api/admin/jobs", { action: "retry" }), "Failed jobs queued again")}>Retry all</button>}</div>
          {data.failedJobs.length === 0 ? <p className="ad-empty"><Check size={18} /> No failed processing jobs.</p> : (
            <ul className="ad-requests">
              {data.failedJobs.map((j) => <li key={j.id}><span className="ad-avatar small af-fail"><AlertTriangle size={16} /></span><p><b>{j.original_name ?? `Job ${j.id}`}</b>{j.error} · {j.attempts} attempts</p><button className="ad-btn" onClick={() => act(() => postJson("/api/admin/jobs", { action: "retry", id: j.id }), "Job queued again")}><RefreshCw size={14} /> Retry</button></li>)}
            </ul>
          )}
        </article>

        <article className="ad-panel ad-wide ad-anim">
          <div className="ad-panel-head"><h2>Recent searches</h2><span className="af-muted">No selfies or face data are kept</span></div>
          {data.searches.recent.length === 0 ? <p className="af-muted">No searches yet.</p> : (
            <table className="ad-table af-table">
              <thead><tr><th>When</th><th>Outcome</th><th>Matches</th><th>Time</th><th /></tr></thead>
              <tbody>
                {data.searches.recent.map((s) => (
                  <tr key={s.id}>
                    <td>{ago(s.at)}</td>
                    <td><span className={`ad-status af-s-${s.status}`}>{STATUS_LABEL[s.status] ?? s.status}</span>{s.issues.length > 0 && <small className="af-issues">{s.issues.join(", ").replaceAll("_", " ")}</small>}</td>
                    <td>{s.matches}{s.possible ? ` (+${s.possible})` : ""}</td>
                    <td>{s.ms ?? "—"} ms</td>
                    <td>{!["deleted", "expired"].includes(s.status) && <button className="ad-icon" aria-label="Delete this search" title="Delete this search and its match list" onClick={() => act(() => postJson("/api/admin/biometric", { action: "delete_search", id: s.id }), "Search deleted")}><X size={16} /></button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </article>

        <article className="ad-panel ad-anim af-danger">
          <div className="ad-panel-head"><h2>Biometric data</h2><ShieldAlert size={18} /></div>
          <dl className="af-kv af-settings">
            <div><dt>Model</dt><dd>{data.settings.model}</dd></div>
            <div><dt>Thresholds</dt><dd>possible {data.settings.thresholds.possible} · match {data.settings.thresholds.match} · strong {data.settings.thresholds.strong}</dd></div>
            <div><dt>Search retention</dt><dd>{data.settings.searchRetentionHours} hours</dd></div>
            <div><dt>Face template retention</dt><dd>{data.settings.faceRetentionDays} days</dd></div>
          </dl>
          <div className="af-danger-actions">
            <button className="ad-btn af-ghost" onClick={() => act(() => postJson("/api/admin/biometric", { action: "run_retention" }), "Retention clean-up done")}>Run retention now</button>
            <button className="ad-btn af-ghost" onClick={() => window.confirm("Delete every visitor search and match list now?") && act(() => postJson("/api/admin/biometric", { action: "purge_searches" }), "All searches deleted")}>Delete all searches</button>
          </div>
          <label className="af-field"><span>Type DELETE ALL FACE DATA to remove every face template</span><input value={confirmAll} onChange={(e) => setConfirmAll(e.target.value)} placeholder="DELETE ALL FACE DATA" /></label>
          <button className="ad-btn af-red" disabled={confirmAll !== "DELETE ALL FACE DATA"} onClick={() => act(() => postJson("/api/admin/biometric", { action: "delete_faces", scope: "all", confirm: confirmAll }), "All face data deleted").then(() => setConfirmAll(""))}><Trash2 size={15} /> Delete all face data</button>
        </article>
      </div>
    </div>
  );
}
