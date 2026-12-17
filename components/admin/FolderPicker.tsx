'use client';

import { useEffect, useState } from "react";
import { ChevronRight, Folder, FolderOpen, HardDrive, Loader2, Search, Users, X } from "lucide-react";
import { api } from "@/lib/client/api";

type Item = { id: string; name: string; sharedDrive?: boolean; skipped?: boolean };
type Listing = { current: { id: string; name: string; parentId: string | null; path: string }; folders: Item[]; nextPageToken: string | null };
type Inspect = { id: string; name: string; path: string; photos: number; supported: number; subfolders: number; more: boolean };

const BASE = "/api/admin/integrations/google";

/** Browses the connected Drive through the server (which holds the tokens) and returns the chosen folder. */
export default function FolderPicker({ title, confirmLabel, onPick, onClose }: { title: string; confirmLabel: string; onPick: (f: Inspect) => Promise<void> | void; onClose: () => void }) {
  const [parent, setParent] = useState("root");
  const [trail, setTrail] = useState<{ id: string; name: string }[]>([{ id: "root", name: "My Drive" }]);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [list, setList] = useState<Listing | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Inspect | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(null);
    const qs = new URLSearchParams(search ? { q: search } : { parent });
    api<Listing>(`${BASE}/folders?${qs}`).then((l) => { if (live) setList(l); }, (e) => { if (live) { setError(e.message); setList(null); } }).finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [parent, search]);

  useEffect(() => {
    const id = window.setTimeout(() => setSearch(query.trim()), 350);
    return () => window.clearTimeout(id);
  }, [query]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);

  const open = (f: Item) => {
    setQuery(""); setSearch("");
    setParent(f.id);
    setTrail((t) => (search ? [{ id: "root", name: "My Drive" }, { id: f.id, name: f.name }] : [...t, { id: f.id, name: f.name }]));
    setChosen(null);
  };
  const jump = (i: number, id: string, name: string) => { setQuery(""); setSearch(""); setParent(id); setTrail(i < 0 ? [{ id, name }] : trail.slice(0, i + 1)); setChosen(null); };
  const inspect = async (f: Item) => {
    if (f.sharedDrive) return open(f);
    setChecking(f.id);
    setError(null);
    try { setChosen(await api<Inspect>(`${BASE}/folders/inspect?id=${encodeURIComponent(f.id)}`)); } catch (e) { setError((e as Error).message); setChosen(null); }
    setChecking(null);
  };
  const confirm = async () => {
    if (!chosen) return;
    setBusy(true);
    try { await onPick(chosen); } catch (e) { setError((e as Error).message); }
    setBusy(false);
  };

  return (
    <div className="ai-modal" role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="ai-modal-card">
        <div className="ad-panel-head"><h2>{title}</h2><button className="ad-icon" onClick={onClose} aria-label="Close"><X size={18} /></button></div>
        <div className="ai-picker-tabs">
          <button className={!search && trail[0].id === "root" ? "on" : ""} onClick={() => jump(-1, "root", "My Drive")}><HardDrive size={15} /> My Drive</button>
          <button className={!search && trail[0].id === "shared" ? "on" : ""} onClick={() => jump(-1, "shared", "Shared with me")}><Users size={15} /> Shared with me</button>
          <button className={!search && trail[0].id === "drives" ? "on" : ""} onClick={() => jump(-1, "drives", "Shared drives")}><FolderOpen size={15} /> Shared drives</button>
        </div>
        <label className="ad-search ai-picker-search"><Search size={16} /><input placeholder="Search folders by name" aria-label="Search folders" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
        <nav className="ai-crumbs" aria-label="Folder path">
          {search ? <span>Results for “{search}”</span> : trail.map((t, i) => <span key={`${t.id}-${i}`}>{i > 0 && <ChevronRight size={14} />}<button onClick={() => jump(i, t.id, t.name)} disabled={i === trail.length - 1}>{t.name}</button></span>)}
        </nav>
        {error && <p className="af-error" role="alert">{error}</p>}
        <ul className="ai-folders" aria-busy={loading}>
          {loading && <li className="ai-folders-empty"><Loader2 className="ai-spin" size={16} /> Loading folders from Google Drive…</li>}
          {!loading && list?.folders.length === 0 && <li className="ai-folders-empty">No folders here.</li>}
          {!loading && list?.folders.map((f) => (
            <li key={f.id} className={chosen?.id === f.id ? "on" : f.skipped ? "is-skipped" : ""}>
              <button className="ai-folder-pick" onClick={() => inspect(f)} disabled={f.skipped} title={f.skipped ? "AJM's processed copies are never imported" : undefined}>
                {checking === f.id ? <Loader2 className="ai-spin" size={18} /> : f.sharedDrive ? <HardDrive size={18} /> : <Folder size={18} />}
                <span>{f.name}{f.skipped && <small>Not imported</small>}</span>
              </button>
              {!f.sharedDrive && <button className="ai-folder-open" onClick={() => open(f)} aria-label={`Open ${f.name}`}><ChevronRight size={18} /></button>}
            </li>
          ))}
        </ul>
        {chosen && (
          <div className="ai-chosen">
            <p><b>{chosen.name}</b><small>{chosen.path}</small></p>
            <dl className="af-kv">
              <div><dt>Photos</dt><dd>{chosen.photos}{chosen.more ? "+" : ""}</dd></div>
              <div><dt>Importable</dt><dd>{chosen.supported}</dd></div>
              <div><dt>Subfolders</dt><dd>{chosen.subfolders}</dd></div>
            </dl>
          </div>
        )}
        <div className="ai-modal-foot">
          <button className="ad-btn af-ghost" onClick={onClose}>Cancel</button>
          <button className="ad-btn" onClick={confirm} disabled={!chosen || busy}>{busy && <Loader2 className="ai-spin" size={14} />} {confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}

export type { Inspect as InspectedFolder };
