'use client';

import { useState } from "react";
import { Activity, AlertTriangle, Check, CheckCircle2, CloudDownload, HardDrive, Loader2, RefreshCw, RotateCcw, ScanFace, Search } from "lucide-react";
import { api, postJson } from "@/lib/client/api";
import { ago, bytes, FILE_STATUS, Notice, num, Panel, PHOTO_STATUS, Pill, RUN_STATUS, usePoll, useFlash } from "./ui";

const BASE = "/api/admin/integrations/google";
type Run = { id: string; mode: string; trigger: string; status: string; files_seen: number; files_new: number; files_updated: number; files_removed: number; files_skipped: number; api_calls: number; error: string | null; started_at: string; finished_at: string | null; duration_ms: number | null };
type FileRow = { id: string; name: string; status: string; stage: string | null; error: string | null; updated_at: string; photo_id: string | null; size: number | null; index_status: string | null; face_count: number | null; published: boolean | null; folder: string | null };
type Failed = { id: string; name: string; status: string; error: string | null; attempts: number; updated_at: string; folder: string | null };
type Monitor = { runs: Run[]; recent: FileRow[]; failed: Failed[]; pipeline: Record<string, number>; active: { type: string; stage: string | null; n: number }[]; workers: { activeImports: number } };

const STAGES = [
  ["DRIVE_DISCOVERY", "Discovered", "discovered", HardDrive],
  ["IMAGE_DOWNLOAD", "Downloaded", "downloaded", CloudDownload],
  ["IMAGE_VALIDATION", "Processed", "processed", Check],
  ["FACE_INDEXING", "Indexed", "indexed", ScanFace],
  ["GALLERY_PUBLICATION", "Published", "published", CheckCircle2]
] as const;
const TYPE_LABEL: Record<string, string> = { drive_sync: "Drive sync", drive_import: "Photo import", index_photo: "Face indexing" };

/** Admin → Sync monitor: runs, the per-photo pipeline, live jobs and the dead-letter list. */
export default function SyncMonitor() {
  const { data, error, refresh } = usePoll(() => api<Monitor>(`${BASE}/sync`), (m) => m.active.length > 0 || m.runs.some((r) => r.status === "running"));
  const { flash, show } = useFlash();
  const [busy, setBusy] = useState<string | null>(null);
  const [filter, setFilter] = useState("");

  const act = async (name: string, fn: () => Promise<unknown>, done: (r: never) => string) => {
    setBusy(name);
    try { const r = await fn(); await refresh(); show("ok", done(r as never)); } catch (e) { show("error", (e as Error).message); }
    setBusy(null);
  };
  if (!data) return <div className="ad-panel ad-anim"><p className="af-muted">{error ?? "Loading the sync monitor…"}</p></div>;
  const p = data.pipeline;
  const maxStage = Math.max(1, p.discovered);
  const recent = filter ? data.recent.filter((f) => `${f.name} ${f.folder ?? ""} ${f.status}`.toLowerCase().includes(filter.toLowerCase())) : data.recent;
  const running = data.runs.find((r) => r.status === "running");

  return (
    <div className="ai">
      <Notice flash={flash} />
      <section className="ad-panel ad-anim ai-full">
        <div className="ad-panel-head">
          <h2>Pipeline</h2>
          <div className="ai-actions ai-tight">
            <span className="af-muted ai-live"><i className={data.active.length ? "on" : ""} /> {data.active.length ? `${data.active.reduce((s, a) => s + a.n, 0)} jobs active · ${data.workers.activeImports} importing now` : "Idle"}</span>
            <button className="ad-btn af-ghost" disabled={!!busy} onClick={() => act("changes", () => postJson<{ message: string }>(`${BASE}/sync`, { mode: "changes" }), (r: { message: string }) => r.message)}>{busy === "changes" ? <Loader2 className="ai-spin" size={15} /> : <RefreshCw size={15} />} Check for changes</button>
            <button className="ad-btn af-ghost" disabled={!!busy} title="Lists every mapped folder again; catches anything the change feed missed" onClick={() => act("full", () => postJson<{ message: string }>(`${BASE}/sync`, { mode: "full" }), (r: { message: string }) => r.message)}>{busy === "full" ? <Loader2 className="ai-spin" size={15} /> : <Activity size={15} />} Full reconcile</button>
          </div>
        </div>
        <ol className="ai-stages">
          {STAGES.map(([code, label, key, Icon]) => (
            <li key={code}>
              <span><Icon size={18} /></span>
              <b>{num(p[key])}</b>
              <small>{label}</small>
              <code>{code}</code>
              <i><em style={{ transform: `scaleX(${(p[key] ?? 0) / maxStage})` }} /></i>
            </li>
          ))}
        </ol>
        {data.active.length > 0 && <p className="af-muted">In flight: {data.active.map((a) => `${a.n} ${TYPE_LABEL[a.type] ?? a.type}${a.stage ? ` (${a.stage})` : ""}`).join(" · ")}</p>}
        {running && <p className="ai-info"><Loader2 className="ai-spin" size={15} /> {running.mode === "full" ? "Full reconcile" : "Change check"} running since {ago(running.started_at)}: {running.files_seen} files seen.</p>}
      </section>

      <Panel title="Synchronization runs" wide icon={<Activity size={18} />}>
        {data.runs.length === 0 ? <p className="af-muted">No synchronization has run yet.</p> : (
          <div className="ai-scroll">
            <table className="ad-table ai-table">
              <thead><tr><th>Started</th><th>Type</th><th>Status</th><th>Seen</th><th>New</th><th>Updated</th><th>Removed</th><th>API calls</th><th>Duration</th></tr></thead>
              <tbody>
                {data.runs.map((r) => (
                  <tr key={r.id}>
                    <td><span className="ai-cell"><b>{ago(r.started_at)}</b><small>{new Date(r.started_at).toLocaleString()}</small></span></td>
                    <td>{r.mode === "full" ? "Full" : "Changes"} · {r.trigger}</td>
                    <td><Pill tone={RUN_STATUS[r.status] ?? "off"}>{r.status}</Pill>{r.error && <small className="ai-row-error" title={r.error}>{r.error}</small>}</td>
                    <td>{num(r.files_seen)}</td><td>{num(r.files_new)}</td><td>{num(r.files_updated)}</td><td>{num(r.files_removed)}</td><td>{num(r.api_calls)}</td>
                    <td>{r.duration_ms != null ? `${(r.duration_ms / 1000).toFixed(1)} s` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Panel title="Needs attention" wide action={data.failed.some((f) => f.status === "failed" || f.status === "invalid") ? <button className="ad-btn" disabled={!!busy} onClick={() => act("retry", () => postJson<{ retried: number }>(`${BASE}/files/retry`, {}), (r: { retried: number }) => `${r.retried} file${r.retried === 1 ? "" : "s"} queued again.`)}><RotateCcw size={14} /> Retry all failed</button> : undefined}>
        {data.failed.length === 0 ? <p className="ad-empty"><Check size={18} /> No failed, invalid or unsupported files.</p> : (
          <ul className="ad-requests">
            {data.failed.map((f) => (
              <li key={f.id}>
                <span className="ad-avatar small af-fail"><AlertTriangle size={16} /></span>
                <p><b>{f.name}</b>{FILE_STATUS[f.status]?.label ?? f.status} · {f.folder ?? "unknown folder"} · {f.attempts} attempt{f.attempts === 1 ? "" : "s"} · {ago(f.updated_at)}{f.error && <span className="ai-row-error">{f.error}</span>}</p>
                {(f.status === "failed" || f.status === "invalid") && <button className="ad-btn" disabled={!!busy} onClick={() => act(`r-${f.id}`, () => postJson(`${BASE}/files/retry`, { id: f.id }), () => `${f.name} queued again.`)}><RotateCcw size={14} /> Retry</button>}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <section className="ad-panel ad-anim ai-full">
        <div className="ad-panel-head"><h2>Recent files</h2><label className="ad-search ai-small-search"><Search size={15} /><input placeholder="Filter by name, folder or status" aria-label="Filter recent files" value={filter} onChange={(e) => setFilter(e.target.value)} /></label></div>
        {recent.length === 0 ? <p className="af-muted">No Drive files yet.</p> : (
          <div className="ai-scroll">
            <table className="ad-table ai-table">
              <thead><tr><th>File</th><th>Import</th><th>Face index</th><th>Gallery</th><th>Size</th><th>Updated</th></tr></thead>
              <tbody>
                {recent.map((f) => (
                  <tr key={f.id}>
                    <td>{f.photo_id ? <img src={`/api/admin/photos/${f.photo_id}/thumb`} alt="" loading="lazy" /> : <span className="ai-folder-ico"><HardDrive size={16} /></span>}<span className="ai-cell"><b>{f.name}</b><small>{f.folder ?? ""}{f.stage && !["imported", "removed", "duplicate"].includes(f.status) ? ` · ${f.stage}` : ""}</small></span></td>
                    <td><Pill tone={FILE_STATUS[f.status]?.tone ?? "off"}>{FILE_STATUS[f.status]?.label ?? f.status}</Pill>{f.error && f.status !== "imported" && <small className="ai-row-error" title={f.error}>{f.error}</small>}</td>
                    <td>{f.index_status ? <Pill tone={PHOTO_STATUS[f.index_status]?.tone ?? "off"}>{PHOTO_STATUS[f.index_status]?.label ?? f.index_status}{f.index_status === "indexed" ? ` · ${f.face_count}` : ""}</Pill> : "—"}</td>
                    <td>{f.published == null ? "—" : f.published ? <Pill tone="ok">Published</Pill> : <Pill tone="off">Hidden</Pill>}</td>
                    <td>{bytes(f.size)}</td>
                    <td>{ago(f.updated_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
