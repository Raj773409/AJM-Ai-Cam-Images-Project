'use client';

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Lock } from "lucide-react";
import { api, type Photo } from "@/lib/client/api";
import PhotoGrid from "./PhotoGrid";
import PhotoLightbox from "./PhotoLightbox";

type EventInfo = { id: string; title: string; albums: { id: string; title: string; photos: number }[]; privatePhotos: number };

/** Manual browsing of public albums. No face recognition involved. */
export default function GalleryBrowser({ onFaceSearch }: { onFaceSearch: () => void }) {
  const [events, setEvents] = useState<EventInfo[]>([]);
  const [event, setEvent] = useState<string | null>(null);
  const [album, setAlbum] = useState<string | null>(null);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);

  useEffect(() => { api<{ events: EventInfo[] }>("/api/events").then((r) => setEvents(r.events), () => {}); }, []);

  const load = useCallback(async (more: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams({ limit: "24" });
      if (album) q.set("album", album);
      else if (event) q.set("event", event);
      if (more && cursor) q.set("cursor", cursor);
      const page = await api<{ photos: Photo[]; nextCursor: string | null }>(`/api/gallery?${q}`);
      setPhotos((list) => (more ? [...list, ...page.photos] : page.photos));
      setCursor(page.nextCursor);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [album, event, cursor]);

  useEffect(() => { setCursor(null); void load(false); }, [album, event]); // eslint-disable-line react-hooks/exhaustive-deps

  const withPhotos = events.filter((e) => e.albums.length > 0);
  const albums = (event ? withPhotos.filter((e) => e.id === event) : withPhotos).flatMap((e) => e.albums.map((a) => ({ ...a, event: e.title })));
  const pickEvent = (id: string | null) => { setEvent(id); setAlbum(null); };
  const hidden = events.reduce((s, e) => s + e.privatePhotos, 0);

  return (
    <section id="gallery" className="fp-gallery fx-browse" aria-labelledby="fx-gallery-title">
      <div className="fp-gallery-head">
        <div>
          <p className="eyebrow">Browse without face search</p>
          <h2 id="fx-gallery-title">The gallery</h2>
        </div>
        {withPhotos.length > 1 && (
          <label className="fx-event">
            <span>Event</span>
            <select value={event ?? ""} onChange={(e) => pickEvent(e.target.value || null)} aria-label="Filter by event">
              <option value="">All events</option>
              {withPhotos.map((e) => <option key={e.id} value={e.id}>{e.title}</option>)}
            </select>
          </label>
        )}
        <div className="chips" role="tablist" aria-label="Filter by album">
          <button role="tab" aria-selected={!album} className={!album ? "on" : undefined} onClick={() => setAlbum(null)}>All</button>
          {albums.map((a) => <button key={a.id} role="tab" aria-selected={album === a.id} className={album === a.id ? "on" : undefined} onClick={() => setAlbum(a.id)} title={a.event}>{a.title}</button>)}
        </div>
      </div>
      {hidden > 0 && (
        <p className="fx-note"><Lock size={15} /> {hidden} more photo{hidden === 1 ? " is" : "s are"} only shown to the people in them. <button className="text-link" onClick={onFaceSearch}>Use face search to find yours</button></p>
      )}
      {error && <p className="fx-error" role="alert"><AlertTriangle size={15} /> {error} <button className="text-link" onClick={() => load(false)}>Retry</button></p>}
      {!loading && !error && photos.length === 0 && <p className="fx-empty">No photos here yet. The team adds them after each celebration.</p>}
      <PhotoGrid photos={photos} loading={loading} onOpen={setOpen} onMore={() => load(true)} hasMore={!!cursor} />
      {open !== null && <PhotoLightbox photos={photos} index={open} onIndex={setOpen} onClose={() => setOpen(null)} />}
    </section>
  );
}
