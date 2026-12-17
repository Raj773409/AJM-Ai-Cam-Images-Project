'use client';

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Download, Info, RefreshCw, SearchX, Trash2, X } from "lucide-react";
import { api, ApiError, downloadZip, type Photo, type SearchStatus } from "@/lib/client/api";
import PhotoGrid from "./PhotoGrid";
import PhotoLightbox from "./PhotoLightbox";

type Page = { photos: Photo[]; nextCursor: string | null; albums?: { id: string; title: string; count: number }[] };
const MAX_ZIP = 200;

/** The visitor's matched photos: filters, selection, ZIP download, lightbox, and deleting the search. */
export default function MatchResults({ search, onRetry, onBrowse, onDeleted }: { search: SearchStatus; onRetry: () => void; onBrowse: () => void; onDeleted: () => void }) {
  const [includePossible, setIncludePossible] = useState(false);
  const [album, setAlbum] = useState<string | null>(null);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [albums, setAlbums] = useState<Page["albums"]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [zip, setZip] = useState<{ progress: number; label: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const url = useCallback((after?: string | null) => {
    const q = new URLSearchParams({ limit: "24" });
    if (includePossible) q.set("include", "possible");
    if (album) q.set("album", album);
    if (after) q.set("cursor", after);
    return `/api/search/${search.id}/results?${q}`;
  }, [search.id, includePossible, album]);

  const load = useCallback(async (more = false) => {
    setLoading(true);
    setError(null);
    try {
      const page = await api<Page>(url(more ? cursor : null));
      setPhotos((list) => (more ? [...list, ...page.photos] : page.photos));
      if (page.albums && !album) setAlbums(page.albums);
      setCursor(page.nextCursor);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [url, cursor, album]);

  useEffect(() => { setCursor(null); void load(false); }, [includePossible, album]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const allIds = async () => {
    const ids: string[] = photos.map((p) => p.id);
    let next = cursor;
    while (next && ids.length < MAX_ZIP) {
      const page = await api<Page>(url(next));
      ids.push(...page.photos.map((p) => p.id));
      next = page.nextCursor;
    }
    return ids.slice(0, MAX_ZIP);
  };
  const runZip = async (which: "all" | "selected") => {
    try {
      const ids = which === "all" ? await allIds() : [...selected];
      setZip({ progress: 0, label: `Preparing ${ids.length} photo${ids.length === 1 ? "" : "s"}…` });
      const n = await downloadZip(ids, (p) => setZip({ progress: p, label: `Downloading ${Math.round(p * 100)}%` }));
      setZip({ progress: 1, label: `Saved ${n} photo${n === 1 ? "" : "s"}` });
      setTimeout(() => setZip(null), 2500);
    } catch (e) {
      setZip(null);
      setError(e instanceof ApiError ? e.message : "The download didn't finish. Please try again.");
    }
  };
  const remove = async () => {
    try {
      await api(`/api/search/${search.id}`, { method: "DELETE" });
      onDeleted();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const none = search.matches === 0;
  const total = albums?.length ? albums.reduce((s, a) => s + a.count, 0) : search.matches + (includePossible ? search.possible : 0);

  return (
    <section className="fx-results" aria-labelledby="fx-results-title">
      <header className="fx-results-head">
        <span className={`fx-badge ${none ? "is-none" : ""}`}>{none ? <SearchX size={26} /> : <CheckCircle2 size={26} />}</span>
        <div>
          <h2 id="fx-results-title">{none ? "We couldn't find you yet" : "We found your photos!"}</h2>
          <p>{none
            ? search.possible > 0 ? `No confident matches, but ${search.possible} photo${search.possible === 1 ? " looks" : "s look"} a little like you.` : "None of the indexed photos look like a match."
            : `${search.matches} photo${search.matches === 1 ? "" : "s"} matched your search${search.possible ? `, plus ${search.possible} possible` : ""}.`}</p>
        </div>
        {!none && (
          <div className="fx-results-actions">
            {selected.size > 0 && <button className="ghost" onClick={() => runZip("selected")} disabled={!!zip}><span><Download size={16} /></span> Download selected ({selected.size})</button>}
            <button className="pill" onClick={() => runZip("all")} disabled={!!zip}>Download all (ZIP) <span><Download size={16} /></span></button>
          </div>
        )}
      </header>

      {zip && <div className="fx-zip" role="status"><span>{zip.label}</span><i><em style={{ transform: `scaleX(${zip.progress})` }} /></i></div>}

      {none && (
        <div className="fx-nomatch">
          <ul>
            <li>Try another photo: face the camera in even light, without sunglasses or a hat.</li>
            <li>The team may still be uploading photos from the celebration. Try again later.</li>
            <li>Every public photo is also in the gallery, where you can look for yourself.</li>
          </ul>
          <div className="fx-actions">
            <button className="pill" onClick={onRetry}>Try another photo <span><RefreshCw size={16} /></span></button>
            {search.possible > 0 && !includePossible && <button className="ghost" onClick={() => setIncludePossible(true)}>Show possible matches</button>}
            <button className="ghost" onClick={onBrowse}>Browse the gallery</button>
          </div>
        </div>
      )}

      {(!none || includePossible) && (
        <>
          <div className="fx-toolbar">
            <div className="chips" role="tablist" aria-label="Filter by album">
              <button role="tab" aria-selected={!album} className={!album ? "on" : undefined} onClick={() => setAlbum(null)}>All photos ({total})</button>
              {albums?.map((a) => <button key={a.id} role="tab" aria-selected={album === a.id} className={album === a.id ? "on" : undefined} onClick={() => setAlbum(a.id)}>{a.title} ({a.count})</button>)}
            </div>
            {search.possible > 0 && (
              <label className="fx-switch">
                <input type="checkbox" checked={includePossible} onChange={(e) => setIncludePossible(e.target.checked)} />
                <span><i /></span> Include possible matches ({search.possible})
              </label>
            )}
          </div>
          <p className="fx-note"><Info size={15} /> Matches are suggestions based on facial similarity, not certainties. Please check each photo before you share it.</p>
          {error && <p className="fx-error" role="alert"><AlertTriangle size={15} /> {error} <button className="text-link" onClick={() => load(false)}>Retry</button></p>}
          <PhotoGrid photos={photos} loading={loading} skeletons={photos.length ? 4 : 8} selected={selected} onToggle={toggle} onOpen={setOpen} onMore={() => load(true)} hasMore={!!cursor} />
        </>
      )}

      <footer className="fx-results-foot">
        <button className="ghost" onClick={onRetry}><span><RefreshCw size={16} /></span> Search again</button>
        {confirmDelete ? (
          <span className="fx-confirm" role="alertdialog" aria-label="Confirm deletion">
            Delete this search and its match list now?
            <button className="ad-btn fx-danger" onClick={remove}><Trash2 size={15} /> Delete</button>
            <button className="text-link" onClick={() => setConfirmDelete(false)}><X size={15} /> Keep</button>
          </span>
        ) : (
          <button className="text-link fx-delete" onClick={() => setConfirmDelete(true)}><Trash2 size={15} /> Delete my search data</button>
        )}
      </footer>

      {open !== null && <PhotoLightbox photos={photos} index={open} onIndex={setOpen} onClose={() => setOpen(null)} />}
    </section>
  );
}
