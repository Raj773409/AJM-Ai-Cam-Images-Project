'use client';

import { useEffect, useState } from "react";
import { AlertTriangle, CalendarDays, Folder, FolderPlus, Loader2, Plus, Trash2, Wand2, X } from "lucide-react";
import { api, postJson } from "@/lib/client/api";
import FolderPicker, { type InspectedFolder } from "./FolderPicker";
import { loadDrive, type DriveStatus } from "./DriveConnection";
import { ago, Notice, num, Pill, Toggle, usePoll, useFlash } from "./ui";

const BASE = "/api/admin/integrations/google";
type Mapping = {
  id: string; drive_folder_id: string; name: string; path: string; include_subfolders: boolean; enabled: boolean; last_synced_at: string | null; last_error: string | null;
  album_id: string | null; album: string | null; visibility: string | null; face_search: boolean | null; event_id: string | null; event: string | null;
  imported: number; pending: number; problems: number; duplicates: number; cover: string | null;
};
type Ev = { id: string; title: string; event_date: string | null; albums: { id: string; title: string; visibility: string; photos: number }[] };
const VIS: Record<string, string> = { public: "Public gallery", match_only: "Matched guests only", hidden: "Hidden" };

/** Admin → Events: connects Drive event folders to AJM events and albums. */
export default function EventFolders({ go }: { go: (v: "drive" | "credentials" | "photos") => void }) {
  const [drive, setDrive] = useState<DriveStatus | null>(null);
  const { data, error, refresh } = usePoll(async () => {
    const [m, e] = await Promise.all([api<{ mappings: Mapping[] }>(`${BASE}/mappings`), api<{ events: Ev[] }>("/api/admin/events")]);
    return { mappings: m.mappings, events: e.events };
  }, (d) => d.mappings.some((m) => m.pending > 0));
  const { flash, show } = useFlash();
  const [picked, setPicked] = useState<InspectedFolder | null>(null);
  const [picker, setPicker] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [newEvent, setNewEvent] = useState("");

  useEffect(() => { loadDrive().then(setDrive, () => setDrive(null)); }, []);

  const act = async (name: string, fn: () => Promise<unknown>, done: (r: never) => string) => {
    setBusy(name);
    try { const r = await fn(); await refresh(); show("ok", done(r as never)); } catch (e) { show("error", (e as Error).message); }
    setBusy(null);
  };
  const connected = drive?.connection?.status === "connected";

  return (
    <div className="ai">
      <Notice flash={flash} />
      {drive && !connected && (
        <p className="ai-info"><AlertTriangle size={15} /> {drive.configured ? "Google Drive is not connected, so folders can't be added or synchronized." : "Google Drive is not set up yet."} <button className="text-link" onClick={() => go(drive.configured ? "drive" : "credentials")}>{drive.configured ? "Connect Google Drive" : "Add API credentials"}</button></p>
      )}

      <section className="ad-panel ad-anim ai-full">
        <div className="ad-panel-head">
          <h2>Event folders</h2>
          <div className="ai-actions ai-tight">
            <button className="ad-btn af-ghost" disabled={!connected || !!busy || !drive?.connection?.root} title={drive?.connection?.root ? `Map folders inside ${drive.connection.root.name}` : "Select a root folder on Google Drive first"}
              onClick={() => act("auto", () => postJson<{ created: unknown[]; scanned: number }>(`${BASE}/mappings/auto`, {}), (r: { created: unknown[]; scanned: number }) => r.created.length ? `Connected ${r.created.length} event folder${r.created.length === 1 ? "" : "s"}. Synchronization started.` : `Checked ${r.scanned} event folders: all are connected already.`)}>
              {busy === "auto" ? <Loader2 className="ai-spin" size={15} /> : <Wand2 size={15} />} Auto-map from root
            </button>
            <button className="ad-btn" disabled={!connected || !!busy} onClick={() => setPicker(true)}><Plus size={15} /> Add Drive folder</button>
          </div>
        </div>
        <p className="af-muted ai-lead">Each Drive folder feeds one album. Recommended layout: <code>AJM root / Events / &lt;event&gt; / Original Photos</code>. Folders named Processed Photos or Thumbnails are never imported.</p>
        {error && <p className="af-error">{error}</p>}
        {!data ? <p className="af-muted">Loading…</p> : data.mappings.length === 0 ? (
          <p className="ai-empty"><Folder size={18} /> No Drive folders connected yet.</p>
        ) : (
          <div className="ai-scroll">
            <table className="ad-table ai-table">
              <thead><tr><th>Drive folder</th><th>Event · album</th><th>Photos</th><th>Status</th><th>Subfolders</th><th>Sync</th><th /></tr></thead>
              <tbody>
                {data.mappings.map((m) => (
                  <tr key={m.id} className={m.enabled ? undefined : "is-off"}>
                    <td>
                      {m.cover ? <img src={`/api/admin/photos/${m.cover}/thumb`} alt="" loading="lazy" /> : <span className="ai-folder-ico"><Folder size={18} /></span>}
                      <span className="ai-cell"><b>{m.name}</b><small title={m.path}>{m.path}</small></span>
                    </td>
                    <td>
                      <span className="ai-cell"><b>{m.event ?? "—"}</b><small>{m.album ?? "No album"} · {VIS[m.visibility ?? ""] ?? "—"}</small></span>
                      {data.events.length > 0 && (
                        <select className="ai-mini-select" aria-label={`Album for ${m.name}`} value={m.album_id ?? ""} onChange={(e) => act(`album-${m.id}`, () => postJson(`${BASE}/mappings/${m.id}`, { albumId: e.target.value }, "PATCH"), () => "Folder moved to the chosen album, with its photos.")}>
                          {data.events.flatMap((ev) => ev.albums.map((a) => <option key={a.id} value={a.id}>{ev.title} · {a.title}</option>))}
                        </select>
                      )}
                    </td>
                    <td><span className="ai-cell"><b>{num(m.imported)}</b><small>{m.pending ? `${m.pending} pending` : ""}{m.duplicates ? ` ${m.duplicates} duplicates` : ""}</small></span></td>
                    <td>
                      {m.last_error ? <Pill tone="bad">Inaccessible</Pill> : m.problems ? <Pill tone="warn">{m.problems} problem{m.problems === 1 ? "" : "s"}</Pill> : m.pending ? <Pill tone="info">Importing</Pill> : m.last_synced_at ? <Pill tone="ok">Synced</Pill> : <Pill tone="off">Waiting</Pill>}
                      {m.last_error && <small className="ai-row-error" title={m.last_error}>{m.last_error}</small>}
                    </td>
                    <td><Toggle on={m.include_subfolders} label={`Include subfolders of ${m.name}`} onChange={(v) => act(`sub-${m.id}`, () => postJson(`${BASE}/mappings/${m.id}`, { includeSubfolders: v }, "PATCH"), () => (v ? "Subfolders included; a full sync started." : "Subfolders excluded for new photos."))} /></td>
                    <td>
                      <span className="ai-cell"><Toggle on={m.enabled} label={`Synchronize ${m.name}`} onChange={(v) => act(`en-${m.id}`, () => postJson(`${BASE}/mappings/${m.id}`, { enabled: v }, "PATCH"), () => (v ? "Folder enabled; a full sync started." : "Folder paused. Its photos stay."))} /><small>{m.last_synced_at ? ago(m.last_synced_at) : "never"}</small></span>
                    </td>
                    <td>
                      <button className="ad-icon" aria-label={`Disconnect ${m.name}`} title="Disconnect this folder" onClick={() => {
                        if (!window.confirm(`Disconnect "${m.name}" from AJM? Nothing in Google Drive is changed.`)) return;
                        const del = m.imported > 0 && window.confirm(`Also delete its ${m.imported} imported photos and their face data from AJM?\n\nOK: delete them.  Cancel: keep them.`);
                        void act(`rm-${m.id}`, () => api(`${BASE}/mappings/${m.id}${del ? "?deletePhotos=1" : ""}`, { method: "DELETE" }), () => (del ? "Folder disconnected; its photos and face data were deleted." : "Folder disconnected; its photos were kept."));
                      }}><Trash2 size={16} /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="ai-two">
        <section className="ad-panel ad-anim">
          <div className="ad-panel-head"><h2>Events</h2><CalendarDays size={18} /></div>
          {data && data.events.length === 0 && <p className="af-muted">No events yet.</p>}
          <ul className="ai-events">
            {data?.events.map((ev) => (
              <li key={ev.id}>
                <b>{ev.title}</b><small>{ev.event_date ?? "No date"} · {ev.albums.length} album{ev.albums.length === 1 ? "" : "s"} · {num(ev.albums.reduce((s, a) => s + Number(a.photos), 0))} photos</small>
              </li>
            ))}
          </ul>
          <button className="text-link" onClick={() => go("photos")}>Manage photos</button>
        </section>
        <section className="ad-panel ad-anim">
          <div className="ad-panel-head"><h2>Create folder structure</h2><FolderPlus size={18} /></div>
          <p className="af-muted ai-lead">Creates <code>Events / &lt;name&gt; / Original Photos, Processed Photos, Thumbnails</code> in the root folder and connects Original Photos.{drive?.connection && !drive.connection.canCreateFolders && " This needs the folder-creation permission: reconnect with “Also allow AJM to create event folders”."}</p>
          <form className="ai-inline" onSubmit={(e) => { e.preventDefault(); void act("structure", () => postJson(`${BASE}/structure`, { title: newEvent }), () => { setNewEvent(""); return `Folders for "${newEvent}" created in Drive and connected.`; }); }}>
            <label className="af-field"><span>Event name</span><input value={newEvent} onChange={(e) => setNewEvent(e.target.value)} placeholder="Christmas Celebration 2027" maxLength={120} required /></label>
            <button className="ad-btn" disabled={!connected || !drive?.connection?.canCreateFolders || !newEvent.trim() || !!busy}>{busy === "structure" ? <Loader2 className="ai-spin" size={15} /> : <FolderPlus size={15} />} Create in Drive</button>
          </form>
        </section>
      </div>

      {picker && !picked && <FolderPicker title="Choose an event photo folder" confirmLabel="Next" onClose={() => setPicker(false)} onPick={(f) => { setPicked(f); setPicker(false); }} />}
      {picked && data && <MapDialog folder={picked} events={data.events} onClose={() => setPicked(null)} onSaved={async (msg) => { setPicked(null); await refresh(); show("ok", msg); }} />}
    </div>
  );
}

function MapDialog({ folder, events, onClose, onSaved }: { folder: InspectedFolder; events: Ev[]; onClose: () => void; onSaved: (msg: string) => void }) {
  const [mode, setMode] = useState<"new" | "event" | "album">(events.length ? "event" : "new");
  const guess = folder.path.split(" / ").slice(-2, -1)[0] ?? folder.name;
  const [eventTitle, setEventTitle] = useState(folder.name.toLowerCase() === "original photos" ? guess : folder.name);
  const [eventDate, setEventDate] = useState("");
  const [eventId, setEventId] = useState(events[0]?.id ?? "");
  const [albumId, setAlbumId] = useState(events[0]?.albums[0]?.id ?? "");
  const [albumTitle, setAlbumTitle] = useState("");
  const [subfolders, setSubfolders] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = mode === "album" ? { albumId } : mode === "event" ? { eventId, albumTitle: albumTitle || undefined } : { eventTitle, eventDate: eventDate || undefined, albumTitle: albumTitle || undefined };
      await postJson(`${BASE}/mappings`, { driveFolderId: folder.id, includeSubfolders: subfolders, ...body });
      onSaved(`"${folder.name}" connected. Its ${folder.supported} importable photos are being synchronized.`);
    } catch (e) { setError((e as Error).message); setBusy(false); }
  };

  return (
    <div className="ai-modal" role="dialog" aria-modal="true" aria-label="Connect folder" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="ai-modal-card">
        <div className="ad-panel-head"><h2>Connect “{folder.name}”</h2><button className="ad-icon" onClick={onClose} aria-label="Close"><X size={18} /></button></div>
        <p className="af-muted">{folder.path} · {folder.supported} importable photos · {folder.subfolders} subfolders</p>
        <div className="ai-seg" role="radiogroup" aria-label="Where should these photos go?">
          <button role="radio" aria-checked={mode === "new"} className={mode === "new" ? "on" : ""} onClick={() => setMode("new")}>New event</button>
          <button role="radio" aria-checked={mode === "event"} className={mode === "event" ? "on" : ""} onClick={() => setMode("event")} disabled={!events.length}>New album in an event</button>
          <button role="radio" aria-checked={mode === "album"} className={mode === "album" ? "on" : ""} onClick={() => setMode("album")} disabled={!events.some((e) => e.albums.length)}>Existing album</button>
        </div>
        {mode === "new" && (
          <div className="ai-two ai-tight-two">
            <label className="af-field"><span>Event name</span><input value={eventTitle} onChange={(e) => setEventTitle(e.target.value)} maxLength={120} /></label>
            <label className="af-field"><span>Event date (optional)</span><input type="date" value={eventDate} onChange={(e) => setEventDate(e.target.value)} /></label>
          </div>
        )}
        {mode === "event" && <label className="af-field"><span>Event</span><select value={eventId} onChange={(e) => setEventId(e.target.value)}>{events.map((e) => <option key={e.id} value={e.id}>{e.title}</option>)}</select></label>}
        {mode !== "album" && <label className="af-field"><span>Album name (optional)</span><input value={albumTitle} onChange={(e) => setAlbumTitle(e.target.value)} placeholder={folder.name.toLowerCase() === "original photos" ? "Photos" : folder.name} maxLength={120} /></label>}
        {mode === "album" && <label className="af-field"><span>Album</span><select value={albumId} onChange={(e) => setAlbumId(e.target.value)}>{events.flatMap((ev) => ev.albums.map((a) => <option key={a.id} value={a.id}>{ev.title} · {a.title}</option>))}</select></label>}
        <label className="ai-check"><input type="checkbox" checked={subfolders} onChange={(e) => setSubfolders(e.target.checked)} /> Include photos in subfolders</label>
        {error && <p className="af-error" role="alert">{error}</p>}
        <div className="ai-modal-foot">
          <button className="ad-btn af-ghost" onClick={onClose}>Cancel</button>
          <button className="ad-btn" onClick={save} disabled={busy || (mode === "new" && !eventTitle.trim())}>{busy && <Loader2 className="ai-spin" size={14} />} Connect and synchronize</button>
        </div>
      </div>
    </div>
  );
}
