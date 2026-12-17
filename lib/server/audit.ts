import type { App } from "./app";
import type { Db } from "./db";
import { ipHash } from "./http";
import type { AdminUser } from "./rbac";

export type Actor = Pick<AdminUser, "id" | "email"> | "system" | "website";
export type AuditStatus = "success" | "denied" | "failed";

/** Keys that could hold secrets, credentials or biometric data are never written to the log. */
const BLOCKED = /pass|secret|token|cookie|verifier|embedding|selfie|template|descriptor|authorization|credential|otp/i;

export function scrub(v: unknown, depth = 0): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return v.length > 300 ? `${v.slice(0, 300)}…` : v;
  if (typeof v !== "object") return v;
  if (depth > 3) return "[…]";
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => scrub(x, depth + 1));
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return "[binary]";
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) out[k] = BLOCKED.test(k) ? "[removed]" : scrub(x, depth + 1);
  return out;
}

/** One activity-log row: actor, action, target, status, time. */
export async function audit(app: App, actor: Actor, action: string, target: string | null, detail: Record<string, unknown> = {}, status: AuditStatus = "success", req?: Request) {
  const who = typeof actor === "string" ? { id: null, label: actor } : { id: actor.id, label: actor.email };
  await app.db.run(
    "insert into audit_log (actor, actor_id, action, target, detail, status, ip_hash) values ($1, $2, $3, $4, $5, $6, $7)",
    [who.label.slice(0, 190), who.id, action.slice(0, 100), target ? String(target).slice(0, 190) : null, JSON.stringify(scrub(detail)), status, req ? ipHash(app, req) : null]
  );
}

export type NotificationInput = {
  type: "sync_failed" | "index_failed" | "enquiry_new" | "event_new" | "processing_error" | "security" | "follow_up_due";
  severity?: "info" | "warning" | "critical";
  title: string;
  body?: string;
  view?: string;
  target?: string | null;
  /** Only staff with this permission see it. */
  permission: string;
  /** One notification per incident: a second call with the same key is ignored. */
  dedupeKey?: string;
};

export async function notify(db: Db, n: NotificationInput) {
  await db.run(
    "insert ignore into notifications (type, severity, title, body, view, target, permission, dedupe_key) values ($1, $2, $3, $4, $5, $6, $7, $8)",
    [n.type, n.severity ?? "info", n.title.slice(0, 200), (n.body ?? "").slice(0, 500), n.view ?? null, n.target ?? null, n.permission, n.dedupeKey ?? null]
  ).catch((e) => console.error("[notify]", (e as Error).message));
}
