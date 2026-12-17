'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Activity, AlertTriangle, CalendarDays, Check, FolderTree, HardDrive, Images, KeyRound, LayoutDashboard, LogOut, Menu, QrCode, ScanFace, ScrollText, Search, Settings, ShieldCheck, SlidersHorizontal, Trash2, UsersRound } from "lucide-react";
import { gsap } from "gsap";
import Brand from "./Logo";
import FaceSearchAdmin from "./admin/FaceSearchAdmin";
import LiveOverview, { type AdminView as View } from "./admin/LiveOverview";
import DriveConnection from "./admin/DriveConnection";
import DriveCredentials from "./admin/DriveCredentials";
import EventFolders from "./admin/EventFolders";
import SyncMonitor from "./admin/SyncMonitor";
import PhotoManager from "./admin/PhotoManager";
import ConnectionLogs from "./admin/ConnectionLogs";
import SyncSettingsView from "./admin/SyncSettingsView";
import People from "./admin/People";
import QrCodes from "./admin/QrCodes";
import { api, postJson } from "@/lib/client/api";

type Item = { id: View; label: string; icon: typeof LayoutDashboard; title?: string };
const groups: { label: string | null; items: Item[] }[] = [
  {
    label: null,
    items: [
      { id: "overview", label: "Overview", icon: LayoutDashboard },
      { id: "events", label: "Event folders", icon: FolderTree, title: "Event folder manager" },
      { id: "photos", label: "Photos", icon: Images, title: "Photo management" },
      { id: "people", label: "People", icon: UsersRound, title: "Photos by person" },
      { id: "phones", label: "Phones & QR codes", icon: QrCode, title: "Phones and QR codes" },
      { id: "sync", label: "Sync monitor", icon: Activity, title: "Synchronization monitor" },
      { id: "face", label: "AI indexing", icon: ScanFace, title: "AI indexing & face search" }
    ]
  },
  {
    label: "Integrations",
    items: [
      { id: "drive", label: "Google Drive", icon: HardDrive },
      { id: "credentials", label: "API credentials", icon: KeyRound },
      { id: "logs", label: "Connection logs", icon: ScrollText },
      { id: "syncsettings", label: "Sync settings", icon: SlidersHorizontal, title: "Synchronization settings" }
    ]
  },
  {
    label: "Phase 4 preview",
    items: [
      { id: "consent", label: "Guest requests", icon: ShieldCheck },
      { id: "settings", label: "Gallery settings", icon: Settings }
    ]
  }
];
const all = groups.flatMap((g) => g.items);
const SAMPLE: View[] = ["consent", "settings"];

/** Phase 4 placeholders: sample rows, clearly labelled, nothing saved. */
const firstRequests = [
  { id: 1, name: "Guest #2041", kind: "Remove a photo", when: "2 hours ago" },
  { id: 2, name: "Guest #1987", kind: "Delete my selfie", when: "Yesterday" },
  { id: 3, name: "Guest #1950", kind: "Remove a photo", when: "2 days ago" }
];

const greeting = () => { const h = new Date().getHours(); return h < 12 ? "Good morning, team" : h < 18 ? "Good afternoon, team" : "Good evening, team"; };

/** Team dashboard: live Phase 2 and Phase 3 data behind the team password. */
export default function AdminDashboard() {
  const root = useRef<HTMLDivElement>(null);
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [view, setView] = useState<View>("overview");
  const [menu, setMenu] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; code: string } | null>(null);
  const [search, setSearch] = useState("");
  const [photoQuery, setPhotoQuery] = useState("");
  const [requests, setRequests] = useState(firstRequests);
  const [settings, setSettings] = useState({ watermark: true, downloads: true, review: false });

  useEffect(() => {
    api<{ admin: boolean }>("/api/admin/session").then((r) => setAuthed(r.admin), () => setAuthed(false));
    // Google sends the browser back to /admin?view=drive&drive=connected (or &drive_error=code).
    const q = new URLSearchParams(window.location.search);
    const v = q.get("view") as View | null;
    if (v && all.some((i) => i.id === v)) setView(v);
    if (q.get("drive") === "connected") setNotice({ ok: true, code: "connected" });
    else if (q.get("drive_error")) setNotice({ ok: false, code: q.get("drive_error")! });
    if (window.location.search) window.history.replaceState(null, "", "/admin");
  }, []);

  useEffect(() => {
    if (!authed || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const ctx = gsap.context(() => {
      gsap.fromTo(".ad-anim", { y: 24, opacity: 0 }, { y: 0, opacity: 1, duration: 0.6, stagger: 0.04, ease: "power3.out", clearProps: "transform,opacity" });
    }, root);
    return () => ctx.revert();
  }, [view, authed]);

  const go = useCallback((next: View) => { setView(next); setMenu(false); window.scrollTo({ top: 0 }); }, []);
  const login = async (e: FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    try { await postJson("/api/admin/session", { password }); setPassword(""); setAuthed(true); } catch (err) { setLoginError((err as Error).message); }
  };
  const logout = async () => { await api("/api/admin/session", { method: "DELETE" }).catch(() => {}); setAuthed(false); };
  const find = (e: FormEvent) => { e.preventDefault(); setPhotoQuery(search.trim()); go("photos"); };

  const current = all.find((v) => v.id === view)!;

  if (authed === null) return <div className="ad-gate"><p className="af-muted">Checking your session…</p></div>;
  if (!authed) {
    return (
      <div className="ad-gate">
        <form className="ad-panel af-login ad-gate-card" onSubmit={login}>
          <Brand href="/" />
          <span className="af-login-icon"><KeyRound size={24} /></span>
          <h2>Team sign-in</h2>
          <p className="af-muted">The dashboard shows live photo, Drive and face-search data. Sign in with the team password.</p>
          <label className="af-field"><span>Password</span><input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required autoFocus /></label>
          {loginError && <p className="af-error" role="alert"><AlertTriangle size={15} /> {loginError}</p>}
          <button className="ad-btn" type="submit">Sign in</button>
          {notice && !notice.ok && notice.code === "admin_required" && <p className="af-muted">Your session ended during Google sign-in. Sign in, then connect again.</p>}
        </form>
      </div>
    );
  }

  return (
    <div ref={root} className={`ad ${menu ? "menu-on" : ""}`}>
      <aside className="ad-side">
        <Brand href="/" />
        <nav aria-label="Dashboard">
          {groups.map((g) => (
            <div key={g.label ?? "main"} className="ad-group">
              {g.label && <p className="ad-group-label">{g.label}</p>}
              {g.items.map(({ id, label, icon: Icon }) => (
                <button key={id} className={view === id ? "on" : undefined} aria-current={view === id ? "page" : undefined} onClick={() => go(id)}>
                  <Icon size={18} /> {label}{id === "consent" && requests.length > 0 && <span className="ad-count">{requests.length}</span>}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="ad-phase">
          <p><b>Phase 3 is live</b>Google Drive sync, photo management and AI indexing run on real data.</p>
        </div>
        <button className="ad-exit" onClick={logout}><LogOut size={17} /> Sign out</button>
      </aside>

      <div className="ad-main">
        <header className="ad-top">
          <button className="ad-menu" onClick={() => setMenu(!menu)} aria-label="Open menu" aria-expanded={menu}><Menu size={20} /></button>
          <div>
            <p className="ad-hello">{greeting()}</p>
            <h1>{current.title ?? current.label}</h1>
          </div>
          <form className="ad-search" onSubmit={find} role="search"><Search size={17} /><input placeholder="Find photos by file name" aria-label="Find photos" value={search} onChange={(e) => setSearch(e.target.value)} /></form>
          <span className={`ad-sample ${SAMPLE.includes(view) ? "" : "is-live"}`}>{SAMPLE.includes(view) ? "Sample · Phase 4" : "Live data"}</span>
          <a className="ad-icon" href="/" aria-label="Back to the website" title="Back to the website"><LogOut size={17} /></a>
        </header>

        {view === "overview" && <LiveOverview go={go} />}
        {view === "face" && <FaceSearchAdmin />}
        {view === "events" && <EventFolders go={go} />}
        {view === "photos" && <PhotoManager key={photoQuery} initialQuery={photoQuery} />}
        {view === "people" && <People />}
        {view === "phones" && <QrCodes />}
        {view === "sync" && <SyncMonitor />}
        {view === "drive" && <DriveConnection go={go} notice={notice} />}
        {view === "credentials" && <DriveCredentials />}
        {view === "logs" && <ConnectionLogs />}
        {view === "syncsettings" && <SyncSettingsView />}

        {view === "consent" && (
          <div className="ad-panel ad-anim">
            <div className="ad-panel-head"><h2>Guest requests</h2><ShieldCheck size={18} /></div>
            <p className="ai-info">Sample rows: guest requests are part of Phase 4. Selfie and search deletion already works on AI indexing.</p>
            {requests.length === 0 ? <p className="ad-empty"><Check size={18} /> All caught up. No open requests.</p> : (
              <ul className="ad-requests">
                {requests.map((r) => <li key={r.id}><span className="ad-avatar small">{r.name.slice(-2)}</span><p><b>{r.name}</b>{r.kind} · {r.when}</p><button className="ad-btn" onClick={() => setRequests((l) => l.filter((x) => x.id !== r.id))}><Check size={15} /> Done</button><button className="ad-icon" onClick={() => setRequests((l) => l.filter((x) => x.id !== r.id))} aria-label="Dismiss"><Trash2 size={16} /></button></li>)}
              </ul>
            )}
          </div>
        )}

        {view === "settings" && (
          <div className="ad-panel ad-anim">
            <div className="ad-panel-head"><h2>Gallery settings</h2><Settings size={18} /></div>
            <p className="ai-info">Preview only: these switches are not saved yet (Phase 4). Drive and publishing settings are on Sync settings.</p>
            <ul className="ad-settings">
              {([["watermark", "Add the AJM mark to downloads"], ["downloads", "Let guests download full-size photos"], ["review", "Review photos before they are published"]] as const).map(([key, label]) => (
                <li key={key}><span>{label}</span><button role="switch" aria-checked={settings[key]} aria-label={label} className={`ad-switch ${settings[key] ? "on" : ""}`} onClick={() => setSettings({ ...settings, [key]: !settings[key] })}><i /></button></li>
              ))}
            </ul>
          </div>
        )}
        <p className="ad-foot"><CalendarDays size={13} /> AJM Christmas Memories · team dashboard</p>
      </div>
      <button className="ad-scrim" aria-label="Close menu" tabIndex={menu ? 0 : -1} onClick={() => setMenu(false)} />
    </div>
  );
}
