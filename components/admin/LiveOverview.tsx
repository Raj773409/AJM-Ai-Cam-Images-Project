'use client';

import { BarChart3, CalendarDays, Download, HardDrive, Images, ScanFace, Users } from "lucide-react";
import { api } from "@/lib/client/api";
import { ago, num, Pill, usePoll } from "./ui";

type Overview = {
  photos: Record<string, number>;
  faces: number;
  searches: { last7Days: Record<string, number> };
  downloads: { kind: string; n: number; photos: number; bytes: number }[];
  downloadsDaily: { day: string; n: number; photos: number }[];
  library: { events: number; albums: number; photos: number; drive: number; uploads: number; published: number; new7d: number };
  recentPhotos: { id: string; original_name: string; source: string; album: string }[];
  drive: { status: string; account_email: string | null; root_folder_name: string | null; last_sync: string | null } | null;
  indexQueue: number;
  consents7d: number;
};
export type AdminView = "overview" | "face" | "people" | "phones" | "events" | "photos" | "sync" | "drive" | "credentials" | "logs" | "syncsettings" | "consent" | "settings";

/** Admin → Overview, from the live backend (no sample figures). */
export default function LiveOverview({ go }: { go: (v: AdminView) => void }) {
  const { data, error } = usePoll(() => api<Overview>("/api/admin/overview"), (o) => o.indexQueue > 0);
  if (!data) return <div className="ad-panel ad-anim"><p className="af-muted">{error ?? "Loading overview…"}</p></div>;
  const l = data.library;
  const indexed = (data.photos.indexed ?? 0) + (data.photos.no_faces ?? 0);
  const dl7 = data.downloadsDaily.reduce((s, d) => s + d.photos, 0);
  const searches = Object.values(data.searches.last7Days).reduce((s, n) => s + n, 0);
  const maxDl = Math.max(1, ...data.downloadsDaily.map((d) => d.photos));
  const stats = [
    { label: "Photos", value: l.photos, icon: Images, note: `${num(l.new7d)} new this week · ${num(l.published)} published` },
    { label: "Events", value: l.events, icon: CalendarDays, note: `${num(l.albums)} albums` },
    { label: "Photos downloaded (7 days)", value: dl7, icon: Download, note: `${num(data.downloadsDaily.reduce((s, d) => s + d.n, 0))} downloads` },
    { label: "Selfie searches (7 days)", value: searches, icon: Users, note: `${num(data.consents7d)} consents given` }
  ];

  return (
    <div className="ad-grid">
      {stats.map(({ label, value, icon: Icon, note }) => (
        <article className="ad-stat ad-anim" key={label}>
          <span><Icon size={20} /></span>
          <p>{label}</p>
          <b>{num(value)}</b>
          <small>{note}</small>
        </article>
      ))}
      <article className="ad-panel ad-wide ad-anim">
        <div className="ad-panel-head"><h2>Photos downloaded this week</h2><BarChart3 size={18} /></div>
        <div className="ad-bar af-bars">
          {data.downloadsDaily.map((d) => <span key={d.day} title={`${d.day}: ${d.photos} photos in ${d.n} downloads`}><i style={{ height: `${Math.max(2, (d.photos / maxDl) * 100)}%` }} /><small>{new Date(d.day).toLocaleDateString(undefined, { weekday: "short" }).slice(0, 2)}</small></span>)}
        </div>
        {dl7 === 0 && <p className="af-muted">No downloads in the last 7 days.</p>}
      </article>
      <article className="ad-panel ad-anim">
        <div className="ad-panel-head"><h2>Integrations</h2></div>
        <ul className="ad-integrations">
          <li>
            <HardDrive size={20} />
            <p><b>Google Drive</b>{data.drive ? `${data.drive.account_email ?? "Connected"}${data.drive.root_folder_name ? ` · ${data.drive.root_folder_name}` : ""} · synced ${ago(data.drive.last_sync)}` : "Not connected"} · {num(l.drive)} photos</p>
            <button className="ai-pill-btn" onClick={() => go("drive")}><Pill tone={data.drive?.status === "connected" ? "ok" : data.drive ? "bad" : "off"}>{data.drive?.status === "connected" ? "Connected" : data.drive ? "Reconnect" : "Set up"}</Pill></button>
          </li>
          <li>
            <ScanFace size={20} />
            <p><b>Selfie search</b>{num(indexed)} photos indexed · {num(data.faces)} faces{data.indexQueue ? ` · ${data.indexQueue} waiting` : ""}</p>
            <button className="ai-pill-btn" onClick={() => go("face")}><Pill tone="ok">Live</Pill></button>
          </li>
        </ul>
      </article>
      <article className="ad-panel ad-wide ad-anim">
        <div className="ad-panel-head"><h2>Recent photos</h2><button className="text-link" onClick={() => go("photos")}>See all</button></div>
        {data.recentPhotos.length === 0 ? <p className="af-muted">No photos yet. Connect Google Drive or upload on AI Indexing.</p> : (
          <div className="ad-recent">{data.recentPhotos.map((p) => <img key={p.id} src={`/api/admin/photos/${p.id}/thumb`} alt={p.original_name} title={`${p.original_name} · ${p.album}`} loading="lazy" />)}</div>
        )}
      </article>
    </div>
  );
}
