'use client';

import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, CircleDashed, CloudDownload, FolderSearch, HardDrive, KeyRound, Link2, Link2Off, Loader2, RefreshCw, ScanFace, ShieldCheck, XCircle, Zap } from "lucide-react";
import { api, postJson } from "@/lib/client/api";
import FolderPicker from "./FolderPicker";
import { ago, Notice, num, Panel, Pill, usePoll, useFlash, when } from "./ui";

export type DriveStatus = {
  configured: boolean;
  credentials: { projectId: string | null; clientId: string; clientSecret: string; redirectUri: string; rootFolderId: string | null; updatedAt: string } | null;
  suggestedRedirectUri: string;
  redirectMatches: boolean | null;
  testEndpoints: boolean;
  connection: null | {
    status: "connected" | "needs_reauth"; email: string | null; name: string | null; scopes: string[]; connectedAt: string; lastCheckedAt: string | null; lastError: string | null;
    root: { id: string; name: string | null } | null; canCreateFolders: boolean;
  };
  stats: Record<string, number>;
  lastSync: null | { id: string; mode: string; trigger: string; status: string; files_seen: number; files_new: number; files_updated: number; files_removed: number; error: string | null; started_at: string; finished_at: string | null; duration_ms: number | null; api_calls: number };
  lastSuccessfulSync: string | null;
  queue: { imports_queued: number; running: number; syncing: number; dead: number };
  settings: { autoSync: boolean; intervalMinutes: number };
};
type Check = { id: string; label: string; ok: boolean | null; code: string; message: string };

const BASE = "/api/admin/integrations/google";
export const loadDrive = () => api<DriveStatus>(BASE);
const isBusy = (s: DriveStatus) => s.queue.syncing + s.queue.imports_queued + s.queue.running > 0;

export const CONNECT_ERRORS: Record<string, string> = {
  access_denied: "Google sign-in was cancelled, so nothing was connected.",
  insufficient_scope: "Drive read access was not granted. Connect again and tick the Drive permission.",
  invalid_grant: "The sign-in expired or was already used. Click Connect Google Drive again.",
  admin_required: "Your team session ended during sign-in. Sign in again, then connect.",
  invalid_client_id: "Invalid Client ID: Google does not recognise it.",
  invalid_client_secret: "Invalid Client Secret: Google rejected it.",
  redirect_uri_mismatch: "Redirect URI mismatch: add the redirect URI shown on API Credentials to your OAuth client.",
  google_error: "Google reported an error during sign-in. Try again.",
  not_configured: "Save the API credentials first."
};

/** Integrations → Google Drive: live connection status and actions. */
export default function DriveConnection({ go, notice }: { go: (v: "credentials" | "events" | "sync" | "logs") => void; notice?: { ok: boolean; code: string } | null }) {
  const { data: s, error, refresh } = usePoll(loadDrive, isBusy);
  const { flash, show } = useFlash();
  const [busy, setBusy] = useState<string | null>(null);
  const [checks, setChecks] = useState<{ ok: boolean; checks: Check[]; at: Date } | null>(null);
  const [picker, setPicker] = useState(false);
  const [creation, setCreation] = useState(false);
  useEffect(() => {
    if (notice) show(notice.ok ? "ok" : "error", notice.ok ? "Google Drive is connected. The first synchronization has started." : CONNECT_ERRORS[notice.code] ?? `Connection failed (${notice.code}).`);
  }, [notice, show]);

  const run = async (name: string, fn: () => Promise<unknown>, done?: (r: never) => string) => {
    setBusy(name);
    try { const r = await fn(); await refresh(); if (done) show("ok", done(r as never)); } catch (e) { show("error", (e as Error).message); }
    setBusy(null);
  };
  const connect = () => run("connect", async () => {
    const { url } = await postJson<{ url: string }>(`${BASE}/connect`, { allowFolderCreation: creation });
    window.location.assign(url);
    await new Promise(() => {}); // stay busy while the browser leaves for Google
  });
  const test = () => run("test", async () => {
    const r = await postJson<{ ok: boolean; checks: Check[] }>(`${BASE}/test`, {});
    setChecks({ ...r, at: new Date() });
    show(r.ok ? "ok" : "error", r.ok ? r.checks.find((c) => c.id === "drive")?.message ?? "Connected successfully." : r.checks.find((c) => c.ok === false)?.message ?? "The connection test did not pass.");
  });

  if (!s) return <div className="ad-panel ad-anim"><p className="af-muted">{error ?? "Loading Google Drive status…"}</p></div>;
  const c = s.connection;
  const state = !s.configured ? "unconfigured" : !c ? "disconnected" : c.status;
  const st = s.stats;
  const busyNow = isBusy(s);
  const pct = st.total ? Math.round(((st.imported + st.duplicates + st.unsupported + st.failed) / st.total) * 100) : 0;

  return (
    <div className="ai">
      <Notice flash={flash} />
      {s.testEndpoints && <p className="ai-info"><AlertTriangle size={15} /> Test mode: this server talks to a local Google stand-in (GOOGLE_ENDPOINTS_OVERRIDE), not to Google.</p>}

      <section className="ad-panel ad-anim ai-hero">
        <div className="ai-hero-main">
          <span className="ai-logo" aria-hidden="true"><DriveLogo /></span>
          <div>
            <p className="ai-eyebrow">Integrations · Google Drive</p>
            <h2>{state === "connected" ? "Connected" : state === "needs_reauth" ? "Needs attention" : state === "disconnected" ? "Not connected" : "Not configured"}</h2>
            <p className="af-muted">
              {state === "unconfigured" && "Add your Google Cloud OAuth client on API Credentials, then connect."}
              {state === "disconnected" && "Credentials are saved. Connect a Google account that can see the AJM event folders."}
              {state === "needs_reauth" && (c?.lastError ?? "Google no longer accepts AJM's sign-in. Connect again; mappings and photos are kept.")}
              {state === "connected" && <>Signed in as <b>{c!.email ?? "unknown account"}</b>{c!.name ? ` (${c!.name})` : ""} · since {when(c!.connectedAt)}</>}
            </p>
          </div>
          <Pill tone={state === "connected" ? "ok" : state === "needs_reauth" ? "bad" : "off"}>{state === "connected" ? (busyNow ? "Syncing" : "Active") : state === "needs_reauth" ? "Reconnect" : "Offline"}</Pill>
        </div>
        <dl className="ai-facts">
          <div><dt>Account</dt><dd>{c?.email ?? "—"}</dd></div>
          <div><dt>Root folder</dt><dd>{c?.root ? c.root.name ?? c.root.id : "Not selected"}</dd></div>
          <div><dt>Last successful sync</dt><dd>{s.lastSuccessfulSync ? ago(s.lastSuccessfulSync) : "Never"}</dd></div>
          <div><dt>Automatic sync</dt><dd>{s.settings.autoSync ? `Every ${s.settings.intervalMinutes} min` : "Off"}</dd></div>
          <div><dt>Permissions</dt><dd>{c ? (c.canCreateFolders ? "Read + create folders" : "Read only") : "—"}</dd></div>
          <div><dt>Last checked</dt><dd>{c?.lastCheckedAt ? ago(c.lastCheckedAt) : "—"}</dd></div>
        </dl>
        <div className="ai-actions">
          {state === "unconfigured" ? (
            <button className="ad-btn" onClick={() => go("credentials")}><KeyRound size={15} /> Add API credentials</button>
          ) : state !== "connected" ? (
            <>
              <button className="ad-btn" onClick={connect} disabled={!!busy}>{busy === "connect" ? <Loader2 className="ai-spin" size={15} /> : <Link2 size={15} />} {state === "needs_reauth" ? "Reconnect Google Drive" : "Connect Google Drive"}</button>
              <label className="ai-check"><input type="checkbox" checked={creation} onChange={(e) => setCreation(e.target.checked)} /> Also allow AJM to create event folders</label>
            </>
          ) : (
            <>
              <button className="ad-btn" onClick={() => run("sync", () => postJson<{ message: string }>(`${BASE}/sync`, { mode: "changes" }), (r: { message: string }) => r.message)} disabled={!!busy}>{busy === "sync" ? <Loader2 className="ai-spin" size={15} /> : <RefreshCw size={15} />} Synchronize now</button>
              <button className="ad-btn af-ghost" onClick={() => setPicker(true)} disabled={!!busy}><FolderSearch size={15} /> Select Drive folder</button>
              <button className="ad-btn af-ghost" onClick={() => run("refresh", () => postJson<{ email: string }>(`${BASE}/refresh`, {}), (r: { email: string }) => `Connection refreshed for ${r.email ?? "the account"}.`)} disabled={!!busy}>{busy === "refresh" ? <Loader2 className="ai-spin" size={15} /> : <Zap size={15} />} Refresh connection</button>
            </>
          )}
          {state !== "unconfigured" && <button className="ad-btn af-ghost" onClick={test} disabled={!!busy}>{busy === "test" ? <Loader2 className="ai-spin" size={15} /> : <ShieldCheck size={15} />} Test connection</button>}
          {c && <button className="ad-btn af-ghost ai-danger-text" onClick={() => window.confirm("Disconnect Google Drive? AJM revokes its access with Google. Imported photos and folder mappings are kept.") && run("disconnect", () => postJson(`${BASE}/disconnect`, {}), () => "Google Drive disconnected and access revoked.")} disabled={!!busy}><Link2Off size={15} /> Disconnect</button>}
        </div>
      </section>

      {checks && (
        <Panel title="Connection test" wide action={<span className="af-muted">{checks.at.toLocaleTimeString()}</span>}>
          <ul className="ai-checks">
            {checks.checks.map((k) => (
              <li key={k.id} className={k.ok === true ? "is-ok" : k.ok === false ? "is-bad" : "is-warn"}>
                {k.ok === true ? <CheckCircle2 size={18} /> : k.ok === false ? <XCircle size={18} /> : <CircleDashed size={18} />}
                <p><b>{k.label}</b>{k.message}</p>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <div className="ad-grid">
        <article className="ad-stat ad-anim"><span><HardDrive size={20} /></span><p>Drive photos found</p><b>{num(st.total)}</b><small>{num(st.albums)} event folders connected</small></article>
        <article className="ad-stat ad-anim"><span><CloudDownload size={20} /></span><p>Imported</p><b>{num(st.imported)}</b><small>{num(st.duplicates)} duplicates skipped</small></article>
        <article className="ad-stat ad-anim"><span><RefreshCw size={20} /></span><p>Pending</p><b>{num(st.pending)}</b><small className={st.pending ? "ai-warn-text" : undefined}>{st.pending ? `${s.queue.running} in progress` : "Nothing waiting"}</small></article>
        <article className="ad-stat ad-anim"><span><AlertTriangle size={20} /></span><p>Failed</p><b>{num(st.failed)}</b><small className={st.failed ? "ai-bad-text" : undefined}>{st.failed ? <button className="text-link" onClick={() => go("sync")}>Review failures</button> : `${num(st.unsupported)} unsupported files`}</small></article>
      </div>

      <Panel title="Processing pipeline" wide action={<button className="text-link" onClick={() => go("sync")}>Open sync monitor</button>}>
        <ol className="ai-pipe">
          {[
            ["Discover", st.total, HardDrive], ["Import", st.imported, CloudDownload], ["Index faces", st.indexed, ScanFace], ["Publish", st.published, CheckCircle2]
          ].map(([label, n, Icon]) => {
            const I = Icon as typeof HardDrive;
            return <li key={label as string}><span><I size={18} /></span><b>{num(n as number)}</b><small>{label as string}</small></li>;
          })}
        </ol>
        <div className="ai-progress" aria-label={`${pct}% of discovered files settled`}><i style={{ transform: `scaleX(${pct / 100})` }} /></div>
        <p className="af-muted">{st.total ? `${pct}% of discovered files are settled · ${num(st.awaiting_index)} photos waiting for face indexing · ${num(st.faces)} faces found` : "No Drive photos yet. Map an event folder to start."}</p>
        {s.lastSync && (
          <p className="af-muted ai-last">
            Last run: <Pill tone={s.lastSync.status === "done" ? "ok" : s.lastSync.status === "failed" ? "bad" : "info"}>{s.lastSync.status}</Pill> {s.lastSync.mode} sync ({s.lastSync.trigger}) {ago(s.lastSync.started_at)} · {s.lastSync.files_new} new, {s.lastSync.files_updated} updated, {s.lastSync.files_removed} removed
            {s.lastSync.duration_ms != null && ` · ${(s.lastSync.duration_ms / 1000).toFixed(1)} s`}{s.lastSync.error && ` · ${s.lastSync.error}`}
          </p>
        )}
      </Panel>

      {picker && (
        <FolderPicker
          title="Select the AJM root folder"
          confirmLabel="Use this folder"
          onClose={() => setPicker(false)}
          onPick={async (f) => {
            await api(`${BASE}/root`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folderId: f.id }) });
            setPicker(false);
            // Connect the folder's event subfolders, or its own photos, straight away and start the import.
            const auto = await api<{ created: { event: string }[] }>(`${BASE}/mappings/auto`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).catch(() => null);
            await refresh();
            const n = auto?.created.length ?? 0;
            show("ok", n
              ? `Root folder set to "${f.name}". ${n} folder${n === 1 ? "" : "s"} connected (${auto!.created.map((c) => c.event).join(", ")}); photos are importing now.`
              : `Root folder set to "${f.name}". Its folders were already connected, or it holds no photos yet; check Event Folders.`);
          }}
        />
      )}
    </div>
  );
}

function DriveLogo() {
  return (
    <svg viewBox="0 0 87.3 78" width="30" height="27">
      <path d="m6.6 66.85 3.85 6.65c.8 1.4 1.95 2.5 3.3 3.3l13.75-23.8h-27.5c0 1.55.4 3.1 1.2 4.5z" fill="#0066da" />
      <path d="m43.65 25-13.75-23.8c-1.35.8-2.5 1.9-3.3 3.3l-25.4 44a9.06 9.06 0 0 0 -1.2 4.5h27.5z" fill="#00ac47" />
      <path d="m73.55 76.8c1.35-.8 2.5-1.9 3.3-3.3l1.6-2.75 7.65-13.25c.8-1.4 1.2-2.95 1.2-4.5h-27.502l5.852 11.5z" fill="#ea4335" />
      <path d="m43.65 25 13.75-23.8c-1.35-.8-2.9-1.2-4.5-1.2h-18.5c-1.6 0-3.15.45-4.5 1.2z" fill="#00832d" />
      <path d="m59.8 53h-32.3l-13.75 23.8c1.35.8 2.9 1.2 4.5 1.2h50.8c1.6 0 3.15-.45 4.5-1.2z" fill="#2684fc" />
      <path d="m73.4 26.5-12.7-22c-.8-1.4-1.95-2.5-3.3-3.3l-13.75 23.8 16.15 28h27.45c0-1.55-.4-3.1-1.2-4.5z" fill="#ffba00" />
    </svg>
  );
}
