'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Check, Info } from "lucide-react";

/** Shared pieces for the live admin screens. Every value shown comes from the server. */

export const ago = (iso: string | Date | null | undefined) => {
  if (!iso) return "never";
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 5) return "just now";
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`;
};
export const when = (iso: string | Date | null | undefined) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—");
export const bytes = (n: number | null | undefined) => (n == null ? "—" : n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
export const num = (n: number | null | undefined) => (n ?? 0).toLocaleString();

export type Flash = { kind: "ok" | "error" | "info"; text: string } | null;

/** A message that clears itself after a few seconds (errors stay until replaced). */
export function useFlash() {
  const [flash, setFlash] = useState<Flash>(null);
  const t = useRef<number | null>(null);
  const show = useCallback((kind: "ok" | "error" | "info", text: string) => {
    setFlash({ kind, text });
    if (t.current) window.clearTimeout(t.current);
    if (kind !== "error") t.current = window.setTimeout(() => setFlash(null), 4500);
  }, []);
  useEffect(() => () => { if (t.current) window.clearTimeout(t.current); }, []);
  return { flash, show, clear: () => setFlash(null) };
}

export function Notice({ flash }: { flash: Flash }) {
  if (!flash) return null;
  const Icon = flash.kind === "error" ? AlertTriangle : flash.kind === "ok" ? Check : Info;
  return <p className={flash.kind === "error" ? "af-error" : flash.kind === "ok" ? "af-ok" : "ai-info"} role={flash.kind === "error" ? "alert" : "status"}><Icon size={15} /> {flash.text}</p>;
}

export function Toggle({ on, label, onChange, disabled }: { on: boolean; label: string; onChange: (v: boolean) => void; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className={`ad-switch ${on ? "on" : ""}`} onClick={() => onChange(!on)}><i /></button>;
}

export function Panel({ title, icon, action, wide, className = "", children }: { title: string; icon?: ReactNode; action?: ReactNode; wide?: boolean; className?: string; children: ReactNode }) {
  return (
    <article className={`ad-panel ad-anim ${wide ? "ai-full" : ""} ${className}`}>
      <div className="ad-panel-head"><h2>{title}</h2>{action ?? icon}</div>
      {children}
    </article>
  );
}

export const Pill = ({ tone, children }: { tone: "ok" | "warn" | "bad" | "off" | "info"; children: ReactNode }) => <span className={`ai-pill ai-${tone}`}>{children}</span>;

/** Polls a loader: fast while `busy` says work is in flight, slow otherwise. */
export function usePoll<T>(load: () => Promise<T>, busy: (v: T) => boolean, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef(load);
  ref.current = load;
  const refresh = useCallback(async () => {
    try { const v = await ref.current(); setData(v); setError(null); return v; } catch (e) { setError((e as Error).message); return null; }
  }, []);
  useEffect(() => { void refresh(); }, [refresh, ...deps]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!data) return;
    const id = window.setTimeout(refresh, busy(data) ? 1500 : 10000);
    return () => window.clearTimeout(id);
  }, [data, busy, refresh]);
  return { data, error, refresh, setData };
}

export const FILE_STATUS: Record<string, { label: string; tone: "ok" | "warn" | "bad" | "off" | "info" }> = {
  queued: { label: "Queued", tone: "info" },
  downloading: { label: "Downloading", tone: "info" },
  processing: { label: "Processing", tone: "info" },
  imported: { label: "Imported", tone: "ok" },
  duplicate: { label: "Duplicate", tone: "off" },
  unsupported: { label: "Unsupported type", tone: "warn" },
  too_large: { label: "Too large", tone: "warn" },
  invalid: { label: "Invalid image", tone: "bad" },
  failed: { label: "Failed", tone: "bad" },
  removed: { label: "Removed", tone: "off" }
};
export const PHOTO_STATUS: Record<string, { label: string; tone: "ok" | "warn" | "bad" | "off" | "info" }> = {
  pending: { label: "Waiting to index", tone: "info" },
  processing: { label: "Indexing", tone: "info" },
  indexed: { label: "Indexed", tone: "ok" },
  no_faces: { label: "No faces", tone: "off" },
  failed: { label: "Index failed", tone: "bad" },
  excluded: { label: "Excluded", tone: "warn" }
};
export const RUN_STATUS: Record<string, "ok" | "warn" | "bad" | "off" | "info"> = { done: "ok", running: "info", queued: "info", failed: "bad", partial: "warn" };
