'use client';

import { useState } from "react";
import { ArrowLeft, Download, Images, Info, UsersRound, X } from "lucide-react";
import { api } from "@/lib/client/api";
import { num, Panel, Pill, usePoll } from "./ui";

type PersonRow = { id: string; number: number; photos: number; faces: number };
type ListData = { people: PersonRow[]; faces: number; threshold: number };
type PhotoRow = { id: string; original_name: string; width: number; height: number; published: boolean; source: string; album: string; event: string };
type Detail = { person: { id: string; number: number; faces: number; photos: number }; photos: PhotoRow[] };

/**
 * Photos grouped by person. Groups are made by the face index, are anonymous ("Person 12") and are only
 * shown here, to the signed-in team. They update by themselves as new photos are indexed.
 */
export default function People() {
  const { data, error } = usePoll<ListData>(() => api<ListData>("/api/admin/people"), () => false);
  const [open, setOpen] = useState<Detail | null>(null);
  const [loading, setLoading] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [view, setView] = useState<PhotoRow | null>(null);
  const [minPhotos, setMinPhotos] = useState(1);

  const openPerson = async (id: string) => {
    setLoading(id);
    setDetailError(null);
    try { setOpen(await api<Detail>(`/api/admin/people?person=${encodeURIComponent(id)}`)); window.scrollTo({ top: 0 }); } catch (e) { setDetailError((e as Error).message); } finally { setLoading(null); }
  };

  if (open) {
    return (
      <div className="ad-grid">
        <Panel title={`Person ${open.person.number}`} wide action={<button className="ad-btn af-ghost" onClick={() => setOpen(null)}><ArrowLeft size={15} /> All people</button>}>
          <div className="pp-head">
            <img className="pp-avatar big" src={`/api/admin/people/face/${open.person.id}`} alt="" />
            <p><b>{num(open.person.photos)}</b> photos · {num(open.person.faces)} faces</p>
          </div>
          <ul className="pp-photos">
            {open.photos.map((p) => (
              <li key={p.id}>
                <button onClick={() => setView(p)} aria-label={`Open ${p.original_name}`}><img src={`/api/admin/photos/${p.id}/thumb`} alt="" loading="lazy" width={p.width} height={p.height} /></button>
                <span>{p.event} · {p.album}{!p.published && <> · <Pill tone="off">Unpublished</Pill></>}</span>
              </li>
            ))}
          </ul>
        </Panel>
        {view && (
          <div className="qr-full pp-view" role="dialog" aria-modal="true" aria-label={view.original_name} onClick={() => setView(null)}>
            <div onClick={(e) => e.stopPropagation()}>
              <img src={`/api/admin/photos/${view.id}/preview`} alt={view.original_name} />
              <p>{view.original_name} · {view.event} · {view.album}</p>
              <div className="qr-actions">
                <a className="ad-btn af-ghost" href={`/api/admin/photos/${view.id}/original`} download><Download size={14} /> Original</a>
                <button className="ad-btn af-ghost" onClick={() => setView(null)}><X size={15} /> Close</button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  const people = (data?.people ?? []).filter((p) => p.photos >= minPhotos);
  return (
    <div className="ad-grid">
      <Panel title="People" icon={<UsersRound size={18} />} wide>
        <p className="ai-info"><Info size={15} /> Photos are grouped by face, automatically. Groups have no names and are visible only to the team. A group can occasionally mix two similar-looking people or split one person into two, especially with small or blurred faces.</p>
        {error && <p className="af-error" role="alert">{error}</p>}
        {detailError && <p className="af-error" role="alert">{detailError}</p>}
        {data && (
          <div className="pp-bar">
            <span><b>{num(data.people.length)}</b> people found in <b>{num(data.faces)}</b> faces</span>
            <label>Show people in at least <select value={minPhotos} onChange={(e) => setMinPhotos(Number(e.target.value))}>{[1, 2, 3, 5, 10].map((n) => <option key={n} value={n}>{n} photo{n > 1 ? "s" : ""}</option>)}</select></label>
          </div>
        )}
        {!data && !error && <p className="af-muted">Grouping faces…</p>}
        {data && people.length === 0 && <p className="ad-empty"><Images size={18} /> No people yet. Groups appear once photos with faces are indexed.</p>}
        <ul className="pp-grid">
          {people.map((p) => (
            <li key={p.id}>
              <button onClick={() => openPerson(p.id)} disabled={loading === p.id} aria-label={`Person ${p.number}, ${p.photos} photos`}>
                <img className="pp-avatar" src={`/api/admin/people/face/${p.id}`} alt="" loading="lazy" />
                <b>Person {p.number}</b>
                <span>{loading === p.id ? "Opening…" : `${num(p.photos)} photo${p.photos === 1 ? "" : "s"}`}</span>
              </button>
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}
