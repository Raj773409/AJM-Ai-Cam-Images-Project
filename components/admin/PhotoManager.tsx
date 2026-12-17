'use client';

import { useEffect, useMemo, useState } from "react";
import { Archive, ArchiveRestore, ChevronLeft, ChevronRight, Download, Eye, EyeOff, HardDrive, Loader2, ScanFace, Search, Trash2, Upload, UserX, X } from "lucide-react";
import { api, postJson } from "@/lib/client/api";
import { bytes, FILE_STATUS, Notice, num, PHOTO_STATUS, Pill, useFlash, when } from "./ui";

type Row = {
  id: string; original_name: string; status: string; face_count: number; error: string | null; width: number; height: number; source: "drive" | "upload" | "mobile"; published: boolean; archived_at: string | null;
  mime_type: string | null; original_bytes: number | null; taken_at: string | null; album: string; album_id: string; event: string; created_at: string; indexed_at: string | null; drive_status: string | null;
};
type Page = { photos: Row[]; more: boolean; total: number; page: number; size: number };
type Ev = { id: string; title: string; albums: { id: string; title: string }[] };
type Filters = { q: string; event: string; album: string; status: string; source: string; published: string };
const NONE: Filters = { q: "", event: "", album: "", status: "", source: "", published: "" };
const SIZE = 48;

/** Admin → Photos: search, filter and manage every photo (uploads and Drive imports). */
export default function PhotoManager({ initialQuery = "" }: { initialQuery?: string }) {
  const [events, setEvents] = useState<Ev[]>([]);
  const [f, setF] = useState<Filters>({ ...NONE, q: initialQuery });
  const [q, setQ] = useState(initialQuery);
  const [page, setPage] = useState(0);
  const [data, setData] = useState<Page | null>(null);
  const [loading, setLoading] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<Row | null>(null);
  const [busy, setBusy] = useState(false);
  const { flash, show } = useFlash();

  useEffect(() => { api<{ events: Ev[] }>("/api/admin/events").then((r) => setEvents(r.events), () => {}); }, []);
  useEffect(() => { const t = window.setTimeout(() => { setF((x) => ({ ...x, q })); setPage(0); }, 300); return () => window.clearTimeout(t); }, [q]);

  const query = useMemo(() => {
    const s = new URLSearchParams({ page: String(page), size: String(SIZE) });
    for (const [k, v] of Object.entries(f)) if (v) s.set(k, v);
    return s.toString();
  }, [f, page]);
  const load = async () => {
    setLoading(true);
    try { setData(await api<Page>(`/api/admin/photos?${query}`)); } catch (e) { show("error", (e as Error).message); }
    setLoading(false);
  };
  useEffect(() => { void load(); setSel(new Set()); }, [query]); // eslint-disable-line react-hooks/exhaustive-deps

  const setFilter = (k: keyof Filters) => (e: { target: { value: string } }) => { setF({ ...f, [k]: e.target.value, ...(k === "event" ? { album: "" } : {}) }); setPage(0); };
  const albums = f.event ? events.find((e) => e.id === f.event)?.albums ?? [] : events.flatMap((e) => e.albums);
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const bulk = async (action: string, ids = [...sel]) => {
    if (!ids.length) return;
    if (action === "delete" && !window.confirm(`Delete ${ids.length} photo${ids.length === 1 ? "" : "s"} from AJM, with their face data? Files in Google Drive are not touched, and deleted Drive photos are not imported again.`)) return;
    setBusy(true);
    try {
      const r = await postJson<{ changed: number }>("/api/admin/photos", { ids, action, confirm: action === "delete" }, "PATCH");
      show("ok", `${r.changed} photo${r.changed === 1 ? "" : "s"} ${{ publish: "published", unpublish: "hidden from the gallery", archive: "archived", restore: "restored", reindex: "queued for face indexing", exclude: "excluded from face search", delete: "deleted" }[action]}.`);
      setSel(new Set());
      setOpen(null);
      await load();
    } catch (e) { show("error", (e as Error).message); }
    setBusy(false);
  };
  const pages = data ? Math.max(1, Math.ceil(data.total / SIZE)) : 1;

  return (
    <div className="ai">
      <Notice flash={flash} />
      <section className="ad-panel ad-anim ai-full">
        <div className="ai-filters">
          <label className="ad-search ai-grow"><Search size={16} /><input placeholder="Search by file name or caption" aria-label="Search photos" value={q} onChange={(e) => setQ(e.target.value)} /></label>
          <select aria-label="Event" value={f.event} onChange={setFilter("event")}><option value="">All events</option>{events.map((e) => <option key={e.id} value={e.id}>{e.title}</option>)}</select>
          <select aria-label="Album" value={f.album} onChange={setFilter("album")}><option value="">All albums</option>{albums.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}</select>
          <select aria-label="Source" value={f.source} onChange={setFilter("source")}><option value="">All sources</option><option value="drive">Google Drive</option><option value="upload">Uploaded</option><option value="mobile">From phones</option></select>
          <select aria-label="Gallery" value={f.published} onChange={setFilter("published")}><option value="">Published and hidden</option><option value="1">Published</option><option value="0">Hidden or archived</option></select>
          <select aria-label="Face index status" value={f.status} onChange={setFilter("status")}><option value="">Any index status</option>{Object.entries(PHOTO_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select>
          {Object.values(f).some(Boolean) && <button className="text-link" onClick={() => { setF(NONE); setQ(""); setPage(0); }}>Clear filters</button>}
        </div>
        <div className="ai-bulk">
          <span className="af-muted">{data ? `${num(data.total)} photo${data.total === 1 ? "" : "s"}` : "Loading…"}{sel.size ? ` · ${sel.size} selected` : ""}</span>
          {data && data.photos.length > 0 && <button className="text-link" onClick={() => setSel(sel.size === data.photos.length ? new Set() : new Set(data.photos.map((p) => p.id)))}>{sel.size === data.photos.length ? "Select none" : "Select page"}</button>}
          {sel.size > 0 && (
            <div className="ai-actions ai-tight">
              <button className="ad-btn af-ghost" disabled={busy} onClick={() => bulk("publish")}><Eye size={14} /> Publish</button>
              <button className="ad-btn af-ghost" disabled={busy} onClick={() => bulk("unpublish")}><EyeOff size={14} /> Hide</button>
              <button className="ad-btn af-ghost" disabled={busy} onClick={() => bulk("archive")}><Archive size={14} /> Archive</button>
              <button className="ad-btn af-ghost" disabled={busy} onClick={() => bulk("reindex")}><ScanFace size={14} /> Re-index</button>
              <button className="ad-btn af-ghost" disabled={busy} onClick={() => bulk("exclude")}><UserX size={14} /> Exclude from face search</button>
              <button className="ad-btn af-red" disabled={busy} onClick={() => bulk("delete")}><Trash2 size={14} /> Delete</button>
            </div>
          )}
        </div>
        {data && data.photos.length === 0 && !loading && <p className="ai-empty">No photos match these filters.</p>}
        <ul className={`ai-grid ${loading ? "is-loading" : ""}`}>
          {data?.photos.map((p) => (
            <li key={p.id} className={`${sel.has(p.id) ? "on" : ""} ${!p.published ? "is-hidden" : ""}`}>
              <button className="ai-thumb" onClick={() => setOpen(p)} aria-label={`Open ${p.original_name}`}>
                <img src={`/api/admin/photos/${p.id}/thumb`} alt="" loading="lazy" width={p.width} height={p.height} />
              </button>
              <label className="ai-tick"><input type="checkbox" checked={sel.has(p.id)} onChange={() => toggle(p.id)} aria-label={`Select ${p.original_name}`} /></label>
              <span className="ai-badges">
                {p.source === "drive" ? <span title="From Google Drive"><HardDrive size={12} /></span> : <span title="Uploaded"><Upload size={12} /></span>}
                {!p.published && <span title={p.archived_at ? "Archived" : "Hidden"}>{p.archived_at ? <Archive size={12} /> : <EyeOff size={12} />}</span>}
              </span>
              <p><b title={p.original_name}>{p.original_name}</b><small>{p.event} · {p.album}</small><Pill tone={PHOTO_STATUS[p.status]?.tone ?? "off"}>{PHOTO_STATUS[p.status]?.label ?? p.status}{p.status === "indexed" ? ` · ${p.face_count}` : ""}</Pill></p>
            </li>
          ))}
        </ul>
        {data && pages > 1 && (
          <nav className="ai-pager" aria-label="Pages">
            <button className="ad-icon" disabled={page === 0} onClick={() => setPage(page - 1)} aria-label="Previous page"><ChevronLeft size={18} /></button>
            <span>Page {page + 1} of {pages}</span>
            <button className="ad-icon" disabled={!data.more} onClick={() => setPage(page + 1)} aria-label="Next page"><ChevronRight size={18} /></button>
          </nav>
        )}
      </section>

      {open && (
        <div className="ai-modal" role="dialog" aria-modal="true" aria-label={open.original_name} onMouseDown={(e) => e.target === e.currentTarget && setOpen(null)}>
          <div className="ai-modal-card ai-photo-card">
            <div className="ad-panel-head"><h2 title={open.original_name}>{open.original_name}</h2><button className="ad-icon" onClick={() => setOpen(null)} aria-label="Close"><X size={18} /></button></div>
            <div className="ai-photo">
              <img src={`/api/admin/photos/${open.id}/preview`} alt={open.original_name} />
              <div>
                <dl className="af-kv af-settings">
                  <div><dt>Event · album</dt><dd>{open.event} · {open.album}</dd></div>
                  <div><dt>Source</dt><dd>{open.source === "drive" ? `Google Drive${open.drive_status ? ` (${FILE_STATUS[open.drive_status]?.label ?? open.drive_status})` : ""}` : open.source === "mobile" ? "From a connected phone" : "Uploaded"}</dd></div>
                  <div><dt>Original</dt><dd>{open.width}×{open.height} · {open.mime_type?.replace("image/", "").toUpperCase() ?? "—"} · {bytes(open.original_bytes)}</dd></div>
                  <div><dt>Taken</dt><dd>{when(open.taken_at)}</dd></div>
                  <div><dt>Face index</dt><dd>{PHOTO_STATUS[open.status]?.label ?? open.status}{open.status === "indexed" ? ` · ${open.face_count} faces` : ""}{open.error ? ` · ${open.error}` : ""}</dd></div>
                  <div><dt>Gallery</dt><dd>{open.published ? "Published" : open.archived_at ? `Archived ${when(open.archived_at)}` : "Hidden"}</dd></div>
                </dl>
                <div className="ai-actions">
                  {open.published ? <button className="ad-btn af-ghost" disabled={busy} onClick={() => bulk("unpublish", [open.id])}><EyeOff size={14} /> Hide</button> : <button className="ad-btn af-ghost" disabled={busy} onClick={() => bulk(open.archived_at ? "restore" : "publish", [open.id])}>{open.archived_at ? <ArchiveRestore size={14} /> : <Eye size={14} />} {open.archived_at ? "Restore" : "Publish"}</button>}
                  {!open.archived_at && <button className="ad-btn af-ghost" disabled={busy} onClick={() => bulk("archive", [open.id])}><Archive size={14} /> Archive</button>}
                  <button className="ad-btn af-ghost" disabled={busy} onClick={() => bulk("reindex", [open.id])}><ScanFace size={14} /> Re-index</button>
                  <a className="ad-btn af-ghost" href={`/api/admin/photos/${open.id}/original`} download><Download size={14} /> Original</a>
                  <button className="ad-btn af-red" disabled={busy} onClick={() => bulk("delete", [open.id])}>{busy ? <Loader2 className="ai-spin" size={14} /> : <Trash2 size={14} />} Delete</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
