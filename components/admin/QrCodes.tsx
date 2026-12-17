'use client';

import { useEffect, useState, type FormEvent } from "react";
import { Camera, Copy, Download, Maximize2, Plus, Power, ScanFace, Smartphone, Upload, Wifi, X } from "lucide-react";
import { api, postJson } from "@/lib/client/api";
import QrCode, { downloadQrPng } from "../QrCode";
import { ago, bytes, Notice, num, Panel, Pill, Toggle, useFlash, usePoll } from "./ui";

type Link = {
  id: string; kind: "selfie" | "upload"; label: string; album: string | null; event: string | null; require_review: boolean; show_on_site: boolean;
  max_uploads: number | null; uploads: number; scans: number; expires_at: string | null; revoked_at: string | null; created_at: string; url: string; active: boolean;
};
type Device = { id: string; link_id: string; name: string; device: string; uploads: number; bytes: number; first_seen: string; last_seen: string; revoked_at: string | null; online: number };
type Recent = { id: string; original_name: string; width: number; height: number; status: string; published: boolean; created_at: string; device_id: string | null; album: string };
type Data = { base: string; https: boolean; links: Link[]; devices: Device[]; recent: Recent[] };
type EventRow = { id: string; title: string; albums: { id: string; title: string }[] };

const EXPIRY = [["", "Never"], ["6", "6 hours"], ["24", "1 day"], ["72", "3 days"], ["168", "1 week"]] as const;

/**
 * QR codes for phones: the selfie QR (visitors find their photos) and the upload QR (team phones and
 * helpers connect and send event photos straight into an album). Refreshes every few seconds so new
 * phones and new photos appear as they arrive.
 */
export default function QrCodes() {
  const { flash, show } = useFlash();
  const { data, error, refresh } = usePoll<Data>(() => api<Data>("/api/admin/qr"), () => true);
  const [events, setEvents] = useState<EventRow[]>([]);
  const [big, setBig] = useState<Link | null>(null);
  const [selfie, setSelfie] = useState({ label: "Find your photos", showOnSite: true, expires: "" });
  const [upload, setUpload] = useState({ label: "Event photographers", albumId: "", review: true, expires: "24", max: "", showOnSite: false });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ events: EventRow[] }>("/api/admin/events").then((r) => {
      setEvents(r.events);
      const first = r.events.flatMap((e) => e.albums)[0];
      if (first) setUpload((u) => (u.albumId ? u : { ...u, albumId: first.id }));
    }, () => {});
  }, []);

  const create = async (e: FormEvent, kind: "selfie" | "upload") => {
    e.preventDefault();
    setBusy(true);
    try {
      const body = kind === "selfie"
        ? { kind, label: selfie.label, showOnSite: selfie.showOnSite, expiresHours: selfie.expires ? Number(selfie.expires) : undefined, requireReview: true }
        : { kind, label: upload.label, albumId: upload.albumId, requireReview: upload.review, showOnSite: upload.showOnSite, expiresHours: upload.expires ? Number(upload.expires) : undefined, maxUploads: upload.max ? Number(upload.max) : undefined };
      await postJson("/api/admin/qr", body);
      show("ok", kind === "selfie" ? "Selfie QR code ready." : "Upload QR code ready. Phones that scan it can start sending photos.");
      await refresh();
    } catch (err) { show("error", (err as Error).message); } finally { setBusy(false); }
  };
  const patch = async (body: Record<string, unknown>, done: string) => {
    try { await postJson("/api/admin/qr", body, "PATCH"); show("ok", done); await refresh(); } catch (err) { show("error", (err as Error).message); }
  };
  const copy = async (l: Link) => {
    try { await navigator.clipboard.writeText(l.url); show("ok", "Link copied."); } catch { show("info", l.url); }
  };

  const links = data?.links ?? [];
  const live = links.filter((l) => !l.revoked_at);
  const selfies = live.filter((l) => l.kind === "selfie");
  const uploads = live.filter((l) => l.kind === "upload");
  const devices = data?.devices ?? [];
  const online = devices.filter((d) => d.online && !d.revoked_at).length;

  const card = (l: Link) => (
    <li key={l.id} className={`qr-card ${l.active ? "" : "is-off"}`}>
      <button className="qr-frame" onClick={() => setBig(l)} aria-label={`Show ${l.label} full screen`}><QrCode value={l.url} size={168} label={`QR code: ${l.label}`} /></button>
      <div className="qr-body">
        <b>{l.label}</b>
        <p className="af-muted">
          {l.kind === "selfie" ? <>{num(l.scans)} scans</> : <>{l.event} · {l.album} · {num(l.uploads)}{l.max_uploads ? ` / ${num(l.max_uploads)}` : ""} photos</>}
          {l.expires_at && <> · {l.active ? "ends" : "ended"} {new Date(l.expires_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</>}
        </p>
        <div className="qr-pills">
          {l.active ? <Pill tone="ok">Active</Pill> : <Pill tone="off">Closed</Pill>}
          {l.kind === "upload" && (l.require_review ? <Pill tone="info">Team reviews photos</Pill> : <Pill tone="warn">Published straight away</Pill>)}
        </div>
        <label className="qr-toggle"><Toggle on={l.show_on_site} label="Show on the website" onChange={(v) => patch({ id: l.id, showOnSite: v }, v ? "Now shown on the website." : "Removed from the website.")} /> Show on the website</label>
        {l.kind === "upload" && <label className="qr-toggle"><Toggle on={l.require_review} label="Review photos before publishing" onChange={(v) => patch({ id: l.id, requireReview: v }, "Saved.")} /> Review before publishing</label>}
        <div className="qr-actions">
          <button className="ad-btn af-ghost" onClick={() => setBig(l)}><Maximize2 size={14} /> Full screen</button>
          <button className="ad-btn af-ghost" onClick={() => downloadQrPng(l.url, l.label, `ajm-qr-${l.kind}.png`)}><Download size={14} /> PNG</button>
          <button className="ad-btn af-ghost" onClick={() => copy(l)}><Copy size={14} /> Copy link</button>
          <button className="ad-btn af-danger" onClick={() => { if (window.confirm(`Switch off "${l.label}"? Phones can no longer use it.`)) void patch({ id: l.id, revoke: true }, "QR code switched off."); }}><Power size={14} /> Switch off</button>
        </div>
        {l.kind === "upload" && (
          <ul className="qr-devices">
            {devices.filter((d) => d.link_id === l.id).length === 0 && <li className="af-muted">No phones connected yet. Scan the code with a phone to connect it.</li>}
            {devices.filter((d) => d.link_id === l.id).map((d) => (
              <li key={d.id} className={d.revoked_at ? "is-off" : ""}>
                <i className={`qr-dot ${d.online && !d.revoked_at ? "on" : ""}`} aria-hidden="true" />
                <Smartphone size={16} />
                <span><b>{d.name || "Unnamed phone"}</b><em>{d.device} · {num(d.uploads)} photos · {bytes(d.bytes)} · {d.revoked_at ? "disconnected" : d.online ? "online" : `seen ${ago(d.last_seen)}`}</em></span>
                {!d.revoked_at && <button className="ad-icon" aria-label={`Disconnect ${d.name || "this phone"}`} title="Disconnect" onClick={() => patch({ deviceId: d.id, revoke: true }, "Phone disconnected.")}><X size={15} /></button>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </li>
  );

  return (
    <div className="ad-grid qr-view">
      <Panel title="Phones and QR codes" icon={<Wifi size={18} />} wide>
        <Notice flash={flash} />
        {error && <p className="af-error" role="alert">{error}</p>}
        {data && (
          <div className="qr-intro">
            <p>Phones open <code>{data.base}</code>. {data.base.includes("://192.168.") || data.base.includes("://10.") ? "They must be on the same Wi-Fi as this computer." : ""}</p>
            {!data.https && <p className="ai-info">This address is not https, so phones use their own camera app for selfies and photos. Everything still works. On the live https site, the camera also opens inside the page.</p>}
            <p className="qr-stats"><span><b>{num(online)}</b> phones online</span><span><b>{num(devices.filter((d) => !d.revoked_at).length)}</b> connected</span><span><b>{num(uploads.reduce((s, l) => s + l.uploads, 0))}</b> photos from phones</span><span><b>{num(selfies.reduce((s, l) => s + l.scans, 0))}</b> selfie scans</span></p>
          </div>
        )}
      </Panel>

      <Panel title="Selfie QR: find your photos" icon={<ScanFace size={18} />} wide>
        <p className="af-muted">Guests scan it, agree to the face search, and their phone camera opens to take a selfie. Their photos appear in seconds.</p>
        <form className="qr-form" onSubmit={(e) => create(e, "selfie")}>
          <label className="af-field"><span>Title</span><input value={selfie.label} maxLength={200} onChange={(e) => setSelfie({ ...selfie, label: e.target.value })} /></label>
          <label className="af-field"><span>Works for</span><select value={selfie.expires} onChange={(e) => setSelfie({ ...selfie, expires: e.target.value })}>{EXPIRY.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>
          <label className="qr-toggle"><Toggle on={selfie.showOnSite} label="Show on the website" onChange={(v) => setSelfie({ ...selfie, showOnSite: v })} /> Show on the website</label>
          <button className="ad-btn" disabled={busy}><Plus size={15} /> Generate selfie QR</button>
        </form>
        {selfies.length > 0 && <ul className="qr-list">{selfies.map(card)}</ul>}
      </Panel>

      <Panel title="Connect phones: upload QR" icon={<Upload size={18} />} wide>
        <p className="af-muted">Team members and helpers scan it to connect their phone. They can take photos of the event and upload them straight into the album you choose. You can see every connected phone and disconnect any of them.</p>
        <form className="qr-form" onSubmit={(e) => create(e, "upload")}>
          <label className="af-field"><span>Title</span><input value={upload.label} maxLength={200} onChange={(e) => setUpload({ ...upload, label: e.target.value })} /></label>
          <label className="af-field"><span>Upload into</span>
            <select value={upload.albumId} onChange={(e) => setUpload({ ...upload, albumId: e.target.value })} required>
              {events.length === 0 && <option value="">Create an event and album first</option>}
              {events.map((ev) => <optgroup key={ev.id} label={ev.title}>{ev.albums.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}</optgroup>)}
            </select>
          </label>
          <label className="af-field"><span>Works for</span><select value={upload.expires} onChange={(e) => setUpload({ ...upload, expires: e.target.value })}>{EXPIRY.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>
          <label className="af-field"><span>Photo limit (optional)</span><input type="number" min={1} max={100000} value={upload.max} onChange={(e) => setUpload({ ...upload, max: e.target.value })} placeholder="No limit" /></label>
          <label className="qr-toggle"><Toggle on={upload.review} label="Review photos before publishing" onChange={(v) => setUpload({ ...upload, review: v })} /> Review before publishing</label>
          <label className="qr-toggle"><Toggle on={upload.showOnSite} label="Show on the website" onChange={(v) => setUpload({ ...upload, showOnSite: v })} /> Show on the website</label>
          <button className="ad-btn" disabled={busy || !upload.albumId}><Plus size={15} /> Generate upload QR</button>
        </form>
        {upload.showOnSite && <p className="ai-info">Shown on the website, anyone who visits can upload into this album. Keep "Review before publishing" on so nothing goes public until your team checks it.</p>}
        {uploads.length > 0 && <ul className="qr-list">{uploads.map(card)}</ul>}
      </Panel>

      <Panel title="Latest photos from phones" icon={<Camera size={18} />} wide>
        {!data?.recent.length ? <p className="ad-empty">No photos from phones yet. They appear here within seconds of being taken.</p> : (
          <ul className="qr-recent">
            {data.recent.map((p) => {
              const d = devices.find((x) => x.id === p.device_id);
              return (
                <li key={p.id}>
                  <img src={`/api/admin/photos/${p.id}/thumb`} alt="" loading="lazy" width={p.width} height={p.height} />
                  <span>{d?.name || d?.device || "Phone"} · {ago(p.created_at)}{p.published ? "" : " · awaiting review"}</span>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      {big && (
        <div className="qr-full" role="dialog" aria-modal="true" aria-label={big.label} onClick={() => setBig(null)}>
          <div onClick={(e) => e.stopPropagation()}>
            <h2>{big.label}</h2>
            <p>{big.kind === "selfie" ? "Scan with your phone camera to find your photos" : "Scan to connect your phone and upload event photos"}</p>
            <QrCode value={big.url} size={Math.min(560, typeof window !== "undefined" ? Math.min(window.innerWidth, window.innerHeight) - 220 : 480)} />
            <button className="ad-btn af-ghost" onClick={() => setBig(null)}><X size={15} /> Close</button>
          </div>
        </div>
      )}
    </div>
  );
}
