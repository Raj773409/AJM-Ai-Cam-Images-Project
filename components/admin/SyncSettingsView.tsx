'use client';

import { useEffect, useState } from "react";
import { Loader2, Save, SlidersHorizontal } from "lucide-react";
import { api, postJson } from "@/lib/client/api";
import { Notice, Toggle, useFlash } from "./ui";

const BASE = "/api/admin/integrations/google";
type S = {
  autoSync: boolean; intervalMinutes: number; reconcileHours: number; maxConcurrent: number; retryFailed: boolean; maxAttempts: number;
  thumbnails: boolean; faceIndexing: boolean; autoPublish: boolean; newAlbumVisibility: "public" | "match_only" | "hidden"; onDriveDelete: "delete" | "archive";
};

/** Integrations → Synchronization settings. Saved on the server and used by the scheduler and workers. */
export default function SyncSettingsView() {
  const [saved, setSaved] = useState<S | null>(null);
  const [s, setS] = useState<S | null>(null);
  const [busy, setBusy] = useState(false);
  const { flash, show } = useFlash();

  useEffect(() => { api<S>(`${BASE}/settings`).then((v) => { setSaved(v); setS(v); }, (e) => show("error", e.message)); }, [show]);
  if (!s || !saved) return <div className="ad-panel ad-anim"><p className="af-muted">Loading settings…</p><Notice flash={flash} /></div>;

  const set = <K extends keyof S>(k: K, v: S[K]) => setS({ ...s, [k]: v });
  const dirty = (Object.keys(s) as (keyof S)[]).filter((k) => s[k] !== saved[k]);
  const save = async () => {
    setBusy(true);
    try {
      const next = await postJson<S>(`${BASE}/settings`, Object.fromEntries(dirty.map((k) => [k, s[k]])), "PUT");
      setSaved(next); setS(next);
      show("ok", "Synchronization settings saved.");
    } catch (e) { show("error", (e as Error).message); }
    setBusy(false);
  };
  const intIn = (k: "intervalMinutes" | "reconcileHours" | "maxConcurrent" | "maxAttempts", min: number, max: number, unit: string) => (
    <span className="ai-num"><input type="number" min={min} max={max} value={s[k]} onChange={(e) => set(k, Math.round(Number(e.target.value)))} aria-label={unit} /><small>{unit}</small></span>
  );

  const rows: [string, string, React.ReactNode][] = [
    ["Automatic synchronization", "Check Google Drive for new, changed and deleted photos on a schedule.", <Toggle key="a" on={s.autoSync} label="Automatic synchronization" onChange={(v) => set("autoSync", v)} />],
    ["Sync interval", "How often to ask Drive for changes. Uses the Changes API, so only what changed is fetched.", intIn("intervalMinutes", 1, 1440, "minutes")],
    ["Full reconcile", "Lists every mapped folder again to catch anything the change feed missed.", intIn("reconcileHours", 1, 168, "hours")],
    ["Parallel imports", "Photos downloaded and processed at the same time. Higher is faster but uses more memory and API quota.", intIn("maxConcurrent", 1, 8, "at once")],
    ["Retry failed downloads", "Try again with increasing delays (exponential backoff) before giving up.", <Toggle key="r" on={s.retryFailed} label="Retry failed downloads" onChange={(v) => set("retryFailed", v)} />],
    ["Attempts before giving up", "After this many tries a photo moves to the Needs attention list.", intIn("maxAttempts", 1, 10, "attempts")],
    ["Create thumbnails at import", "Off: previews are made the first time someone views the photo.", <Toggle key="t" on={s.thumbnails} label="Create thumbnails at import" onChange={(v) => set("thumbnails", v)} />],
    ["Face indexing", "Send imported photos to the selfie search index (albums with face search on).", <Toggle key="f" on={s.faceIndexing} label="Face indexing" onChange={(v) => set("faceIndexing", v)} />],
    ["Publish automatically", "Off: imported photos stay hidden until approved on Photos.", <Toggle key="p" on={s.autoPublish} label="Publish automatically" onChange={(v) => set("autoPublish", v)} />],
    ["New album visibility", "Who can see albums created from Drive folders.", <select key="v" className="ai-mini-select" value={s.newAlbumVisibility} onChange={(e) => set("newAlbumVisibility", e.target.value as S["newAlbumVisibility"])}><option value="match_only">Matched guests only</option><option value="public">Public gallery</option><option value="hidden">Hidden</option></select>],
    ["When a photo is deleted in Drive", "Face data is always deleted. Archive keeps the photo hidden in AJM.", <select key="d" className="ai-mini-select" value={s.onDriveDelete} onChange={(e) => set("onDriveDelete", e.target.value as S["onDriveDelete"])}><option value="delete">Delete it from AJM</option><option value="archive">Archive it in AJM</option></select>]
  ];

  return (
    <div className="ai">
      <Notice flash={flash} />
      <section className="ad-panel ad-anim ai-full">
        <div className="ad-panel-head"><h2>Synchronization settings</h2><SlidersHorizontal size={18} /></div>
        <ul className="ad-settings ai-settings">
          {rows.map(([label, hint, control]) => <li key={label}><span><b>{label}</b><small>{hint}</small></span>{control}</li>)}
        </ul>
        <div className="ai-actions ai-sticky">
          <button className="ad-btn" onClick={save} disabled={!dirty.length || busy}>{busy ? <Loader2 className="ai-spin" size={15} /> : <Save size={15} />} Save settings</button>
          {dirty.length > 0 && <button className="ad-btn af-ghost" onClick={() => setS(saved)} disabled={busy}>Discard changes</button>}
          <span className="af-muted">{dirty.length ? `${dirty.length} unsaved change${dirty.length === 1 ? "" : "s"}` : "All changes saved"}</span>
        </div>
      </section>
    </div>
  );
}
