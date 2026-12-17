'use client';

import { useEffect, useState, type FormEvent } from "react";
import { CheckCircle2, ClipboardCopy, ExternalLink, KeyRound, Loader2, Lock, Save, ShieldCheck, Trash2, XCircle } from "lucide-react";
import { api, ApiError, postJson } from "@/lib/client/api";
import { loadDrive, type DriveStatus } from "./DriveConnection";
import { Notice, Panel, useFlash, when } from "./ui";

const BASE = "/api/admin/integrations/google";
type Fields = { projectId: string; clientId: string; clientSecret: string; redirectUri: string; rootFolderId: string };
const EMPTY: Fields = { projectId: "", clientId: "", clientSecret: "", redirectUri: "", rootFolderId: "" };

/** Integrations → API Credentials: the Google Cloud OAuth client. Secrets go in, never come back out. */
export default function DriveCredentials() {
  const [status, setStatus] = useState<DriveStatus | null>(null);
  const [form, setForm] = useState<Fields>(EMPTY);
  const [errors, setErrors] = useState<Partial<Record<keyof Fields, string>>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [probe, setProbe] = useState<{ ok: boolean; message: string } | null>(null);
  const { flash, show } = useFlash();

  const load = async () => {
    const s = await loadDrive();
    setStatus(s);
    setForm({ projectId: s.credentials?.projectId ?? "", clientId: "", clientSecret: "", redirectUri: s.credentials?.redirectUri ?? s.suggestedRedirectUri, rootFolderId: s.credentials?.rootFolderId ?? "" });
    return s;
  };
  useEffect(() => { load().catch((e) => show("error", e.message)); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const saved = status?.credentials ?? null;
  const set = (k: keyof Fields) => (e: { target: { value: string } }) => { setForm({ ...form, [k]: e.target.value }); setErrors({ ...errors, [k]: undefined }); };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy("save");
    setErrors({});
    setProbe(null);
    try {
      const r = await postJson<{ clientChanged: boolean }>(`${BASE}/credentials`, form, "PUT");
      await load();
      show("ok", saved ? (r.clientChanged ? "Credentials updated. The OAuth client changed, so connect Google Drive again." : "Credentials updated.") : "Credentials saved and encrypted. Test them, then connect Google Drive.");
    } catch (err) {
      const fields = (err as ApiError & { fields?: Record<string, string> }).fields;
      if (fields) setErrors(fields);
      show("error", (err as Error).message);
    }
    setBusy(null);
  };
  const test = async () => {
    setBusy("test");
    setProbe(null);
    try {
      const r = await postJson<{ ok: boolean; message: string }>(`${BASE}/credentials/test`, {});
      setProbe(r);
    } catch (err) { show("error", (err as Error).message); }
    setBusy(null);
  };
  const clear = async () => {
    if (!window.confirm("Clear the Google API credentials? AJM disconnects Drive and revokes its access. Imported photos and folder mappings are kept.")) return;
    setBusy("clear");
    try { await api(`${BASE}/credentials`, { method: "DELETE" }); setProbe(null); await load(); show("ok", "Credentials cleared."); } catch (err) { show("error", (err as Error).message); }
    setBusy(null);
  };
  const copy = async (text: string) => { try { await navigator.clipboard.writeText(text); show("info", "Copied to the clipboard."); } catch { show("error", "Copy failed; select the text instead."); } };

  if (!status) return <div className="ad-panel ad-anim"><p className="af-muted">Loading credentials…</p><Notice flash={flash} /></div>;

  return (
    <div className="ai">
      <Notice flash={flash} />
      <div className="ai-two">
        <form className="ad-panel ad-anim ai-form" onSubmit={save} noValidate>
          <div className="ad-panel-head"><h2>Google OAuth client</h2><KeyRound size={18} /></div>
          {saved && <p className="ai-saved"><Lock size={14} /> Saved {when(saved.updatedAt)} · stored encrypted (AES-256-GCM). Leave Client ID or Client Secret blank to keep the saved value.</p>}
          <Field label="Google Cloud project ID" hint="Optional, for your records" error={errors.projectId}><input value={form.projectId} onChange={set("projectId")} placeholder="ajm-photos" autoComplete="off" spellCheck={false} /></Field>
          <Field label="OAuth Client ID" error={errors.clientId}><input value={form.clientId} onChange={set("clientId")} placeholder={saved ? saved.clientId : "1234567890-abc….apps.googleusercontent.com"} autoComplete="off" spellCheck={false} /></Field>
          <Field label="OAuth Client Secret" error={errors.clientSecret}><input type="password" value={form.clientSecret} onChange={set("clientSecret")} placeholder={saved ? saved.clientSecret : "GOCSPX-…"} autoComplete="new-password" spellCheck={false} /></Field>
          <Field label="Authorized redirect URI" error={errors.redirectUri} hint={form.redirectUri !== status.suggestedRedirectUri ? `This site's callback is ${status.suggestedRedirectUri}` : "Matches this site"}>
            <span className="ai-input-btn"><input value={form.redirectUri} onChange={set("redirectUri")} autoComplete="off" spellCheck={false} /><button type="button" className="ad-icon" onClick={() => copy(form.redirectUri)} aria-label="Copy redirect URI"><ClipboardCopy size={16} /></button></span>
          </Field>
          <Field label="Root folder ID" hint="Optional: the part of the folder link after /folders/. You can also pick it after connecting." error={errors.rootFolderId}><input value={form.rootFolderId} onChange={set("rootFolderId")} placeholder="1AbC…" autoComplete="off" spellCheck={false} /></Field>
          <div className="ai-actions">
            <button className="ad-btn" type="submit" disabled={!!busy}>{busy === "save" ? <Loader2 className="ai-spin" size={15} /> : <Save size={15} />} {saved ? "Update" : "Save"}</button>
            <button className="ad-btn af-ghost" type="button" onClick={test} disabled={!saved || !!busy} title={saved ? undefined : "Save the credentials first"}>{busy === "test" ? <Loader2 className="ai-spin" size={15} /> : <ShieldCheck size={15} />} Test credentials</button>
            <button className="ad-btn af-ghost ai-danger-text" type="button" onClick={clear} disabled={!saved || !!busy}><Trash2 size={15} /> Clear</button>
          </div>
          {probe && <p className={probe.ok ? "af-ok" : "af-error"} role="status">{probe.ok ? <CheckCircle2 size={15} /> : <XCircle size={15} />} {probe.message}</p>}
        </form>

        <Panel title="Set up in Google Cloud" icon={<ExternalLink size={18} />}>
          <ol className="ai-steps">
            <li>In <b>Google Cloud Console</b>, create or choose a project and enable the <b>Google Drive API</b>.</li>
            <li>On <b>Google Auth Platform → Branding/Audience</b>, set the app name and add the team&apos;s Google accounts as test users (or make it Internal for a Workspace domain).</li>
            <li>On <b>Data access</b>, add the scope <code>…/auth/drive.readonly</code> (and <code>…/auth/drive.file</code> only if AJM should create folders).</li>
            <li>On <b>Clients</b>, create an <b>OAuth client ID</b> of type <b>Web application</b> and add this exact Authorized redirect URI:
              <span className="ai-code"><code>{status.suggestedRedirectUri}</code><button type="button" className="ad-icon" onClick={() => copy(status.suggestedRedirectUri)} aria-label="Copy"><ClipboardCopy size={15} /></button></span>
            </li>
            <li>Paste the Client ID and Client Secret here, save, then <b>Test credentials</b> and connect on Google Drive.</li>
          </ol>
          <p className="af-muted">The secret is encrypted on the server and never sent back to the browser. Google tokens stay on the server too.</p>
        </Panel>
      </div>
    </div>
  );
}

function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: React.ReactNode }) {
  return (
    <label className={`af-field ${error ? "ai-invalid" : ""}`}>
      <span>{label}</span>
      {children}
      {error ? <small className="ai-field-error">{error}</small> : hint ? <small className="ai-hint">{hint}</small> : null}
    </label>
  );
}
