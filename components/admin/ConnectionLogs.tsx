'use client';

import { useState } from "react";
import { AlertTriangle, CircleAlert, Info, ScrollText, Search, ShieldCheck } from "lucide-react";
import { api } from "@/lib/client/api";
import { ago, Panel, usePoll } from "./ui";

const BASE = "/api/admin/integrations/google";
type SyncLog = { id: number; level: "info" | "warn" | "error"; event: string; message: string; drive_file_id: string | null; photo_id: string | null; sync_job_id: string | null; created_at: string };
type Audit = { id: number; action: string; target: string | null; detail: Record<string, unknown> | null; created_at: string };

const ACTION_LABEL: Record<string, string> = {
  "integration.credentials.save": "API credentials saved", "integration.credentials.clear": "API credentials cleared", "integration.credentials.test": "Credentials tested",
  "integration.connect.start": "Google sign-in started", "integration.connected": "Google Drive connected", "integration.connect.failed": "Google sign-in failed",
  "integration.disconnect": "Google Drive disconnected", "integration.test": "Connection tested", "integration.refresh": "Connection refreshed",
  "drive.root.select": "Root folder selected", "drive.mapping.add": "Event folder connected", "drive.mapping.auto": "Event folders auto-mapped", "drive.mapping.update": "Event folder changed",
  "drive.mapping.remove": "Event folder disconnected", "drive.structure.create": "Folder structure created", "drive.sync.manual": "Synchronization started by hand",
  "drive.files.retry": "Failed files retried", "drive.settings.update": "Sync settings changed"
};
const detailText = (d: Record<string, unknown> | null) => (d ? Object.entries(d).filter(([, v]) => v !== null && v !== undefined && !(Array.isArray(v) && !v.length)).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : typeof v === "object" ? JSON.stringify(v) : String(v)}`).join(" · ") : "");

/** Integrations → Connection logs: the sync event log and the audit trail of admin actions. */
export default function ConnectionLogs() {
  const [level, setLevel] = useState("");
  const [q, setQ] = useState("");
  const { data, error } = usePoll(() => api<{ sync: SyncLog[]; audit: Audit[] }>(`${BASE}/logs?limit=300${level ? `&level=${level}` : ""}`), () => false, [level]);
  const rows = data ? (q ? data.sync.filter((l) => `${l.event} ${l.message}`.toLowerCase().includes(q.toLowerCase())) : data.sync) : [];

  return (
    <div className="ai">
      {error && <p className="af-error">{error}</p>}
      <div className="ai-two ai-logs-grid">
        <section className="ad-panel ad-anim">
          <div className="ad-panel-head">
            <h2>Sync log</h2>
            <div className="ai-actions ai-tight">
              <label className="ad-search ai-small-search"><Search size={15} /><input placeholder="Filter events" aria-label="Filter log" value={q} onChange={(e) => setQ(e.target.value)} /></label>
              <select className="ai-mini-select" aria-label="Level" value={level} onChange={(e) => setLevel(e.target.value)}><option value="">All levels</option><option value="info">Info</option><option value="warn">Warnings</option><option value="error">Errors</option></select>
            </div>
          </div>
          {!data ? <p className="af-muted">Loading…</p> : rows.length === 0 ? <p className="af-muted">No log entries{level || q ? " match" : " yet"}.</p> : (
            <ol className="ai-log">
              {rows.map((l) => (
                <li key={l.id} className={`is-${l.level}`}>
                  {l.level === "error" ? <CircleAlert size={15} /> : l.level === "warn" ? <AlertTriangle size={15} /> : <Info size={15} />}
                  <p><code>{l.event}</code> {l.message}</p>
                  <time dateTime={l.created_at} title={new Date(l.created_at).toLocaleString()}>{ago(l.created_at)}</time>
                </li>
              ))}
            </ol>
          )}
        </section>
        <Panel title="Admin actions" icon={<ShieldCheck size={18} />}>
          {!data ? <p className="af-muted">Loading…</p> : data.audit.length === 0 ? <p className="af-muted">No integration actions yet.</p> : (
            <ol className="ai-log ai-audit">
              {data.audit.map((a) => (
                <li key={a.id}>
                  <ScrollText size={15} />
                  <p><b>{ACTION_LABEL[a.action] ?? a.action}</b>{detailText(a.detail) && <small>{detailText(a.detail)}</small>}</p>
                  <time dateTime={a.created_at} title={new Date(a.created_at).toLocaleString()}>{ago(a.created_at)}</time>
                </li>
              ))}
            </ol>
          )}
        </Panel>
      </div>
    </div>
  );
}
