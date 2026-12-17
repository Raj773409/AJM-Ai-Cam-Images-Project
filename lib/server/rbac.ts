import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import type { App } from "./app";
import type { Db } from "./db";
import { hmac, safeEqual } from "./crypto";
import { getCookie, HttpError, ipHash } from "./http";

/**
 * Phase 4 staff accounts and role-based access control. Every admin API checks a permission here on the
 * server; the dashboard only hides what the API would refuse anyway.
 */

export const PERMISSIONS = {
  "dashboard.view": ["Overview", "See the command center overview"],
  "events.view": ["Events & Albums", "See events and albums"],
  "events.manage": ["Events & Albums", "Create and edit events and albums, publish albums, link Drive folders"],
  "events.delete": ["Events & Albums", "Delete events (with their albums and photos)"],
  "photos.view": ["Photos", "See photos, their metadata and processing status"],
  "photos.manage": ["Photos", "Upload, publish, archive and re-index photos"],
  "photos.delete": ["Photos", "Delete photos with their files and face data"],
  "drive.view": ["Google Drive", "See the Drive connection, folders and sync history"],
  "drive.manage": ["Google Drive", "Run syncs, change folder mappings and sync settings"],
  "integrations.manage": ["Google Drive", "Change Google credentials, connect or disconnect Drive"],
  "faces.view": ["AI Face Indexing", "See indexing status and face-search analytics (never faces or selfies)"],
  "faces.manage": ["AI Face Indexing", "Delete face data and searches, run retention"],
  "visitors.view": ["Visitors", "See visitor activity"],
  "visitors.manage": ["Visitors", "Add notes, assign staff, anonymize or delete visitors"],
  "crm.view": ["CRM & Contacts", "See contacts and their history"],
  "crm.manage": ["CRM & Contacts", "Create, edit, assign, anonymize and delete contacts"],
  "enquiries.view": ["Enquiries", "See enquiries"],
  "enquiries.manage": ["Enquiries", "Log, assign and update enquiries and follow-ups"],
  "downloads.view": ["Downloads", "See download activity"],
  "reports.view": ["Reports", "See reports and analytics"],
  "data.export": ["Reports", "Export CSV files (contains personal data)"],
  "team.view": ["Team & Permissions", "See staff accounts and roles"],
  "team.manage": ["Team & Permissions", "Create staff accounts, change roles and permissions"],
  "audit.view": ["Activity Logs", "See the activity log"],
  "settings.view": ["Settings", "See settings"],
  "settings.manage": ["Settings", "Change general and retention settings"],
  "security.manage": ["Settings", "Change security settings and see security notifications"]
} as const satisfies Record<string, readonly [string, string]>;
export type Permission = keyof typeof PERMISSIONS;
const ALL = Object.keys(PERMISSIONS) as Permission[];

export const ROLES: { id: string; name: string; description: string; locked?: boolean; scoped?: boolean; permissions: Permission[] }[] = [
  { id: "super_admin", name: "Super Admin", locked: true, description: "Everything, including staff accounts, roles, integrations and security settings.", permissions: ALL },
  {
    id: "admin", name: "Admin", description: "Events, photos, visitors, CRM, enquiries and reports. No staff, integration or security settings.",
    permissions: ["dashboard.view", "events.view", "events.manage", "events.delete", "photos.view", "photos.manage", "photos.delete", "drive.view", "drive.manage", "faces.view",
      "visitors.view", "visitors.manage", "crm.view", "crm.manage", "enquiries.view", "enquiries.manage", "downloads.view", "reports.view", "data.export", "team.view", "audit.view", "settings.view"]
  },
  { id: "event_manager", name: "Event Manager", scoped: true, description: "Only the events assigned to them: their albums and photos.", permissions: ["dashboard.view", "events.view", "events.manage", "photos.view", "photos.manage", "photos.delete"] },
  { id: "photo_manager", name: "Photo Manager", description: "Photo processing, gallery publishing and indexing monitoring.", permissions: ["dashboard.view", "events.view", "photos.view", "photos.manage", "drive.view", "faces.view"] },
  {
    id: "viewer", name: "Viewer", description: "Read-only access. Cannot change anything or export data.",
    permissions: ["dashboard.view", "events.view", "photos.view", "drive.view", "faces.view", "visitors.view", "crm.view", "enquiries.view", "downloads.view", "reports.view"]
  }
];
export const SCOPED_ROLES = new Set(ROLES.filter((r) => r.scoped).map((r) => r.id));

/** Inserts the built-in roles and permissions. A role's permission set is seeded once; later edits by a super admin are kept. */
export async function syncRbac(db: Db) {
  await db.run("insert into admin_permissions (id, module, description) values $1 as n on duplicate key update module = n.module, description = n.description",
    [ALL.map((p) => [p, PERMISSIONS[p][0], PERMISSIONS[p][1]])]);
  for (const [i, r] of ROLES.entries()) {
    await db.run("insert into admin_roles (id, name, description, rank_order, locked) values ($1, $2, $3, $4, $5) as n on duplicate key update name = n.name, description = n.description, rank_order = n.rank_order, locked = n.locked",
      [r.id, r.name, r.description, i, !!r.locked]);
    const [{ n }] = await db.query<{ n: number }>("select count(*) as n from admin_role_permissions where role_id = $1", [r.id]);
    if (r.locked) await db.run("insert ignore into admin_role_permissions (role_id, permission_id) values $1", [ALL.map((p) => [r.id, p])]);
    else if (!n) await db.run("insert into admin_role_permissions (role_id, permission_id) values $1", [r.permissions.map((p) => [r.id, p])]);
  }
}

// ---------------------------------------------------------------- passwords (scrypt)

const SCRYPT = { N: 1 << 15, r: 8, p: 1, len: 32 };
const scryptAsync = (pw: string, salt: Buffer, n: number, r: number, p: number, len: number) =>
  new Promise<Buffer>((res, rej) => scrypt(pw.normalize("NFKC"), salt, len, { N: n, r, p, maxmem: 128 * n * r * 2 }, (e, k) => (e ? rej(e) : res(k))));

export async function hashPassword(pw: string) {
  const salt = randomBytes(16);
  const key = await scryptAsync(pw, salt, SCRYPT.N, SCRYPT.r, SCRYPT.p, SCRYPT.len);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(pw: string, stored: string) {
  const [alg, n, r, p, salt, key] = stored.split("$");
  if (alg !== "scrypt" || !key) return false;
  const want = Buffer.from(key, "base64");
  const got = await scryptAsync(pw, Buffer.from(salt, "base64"), Number(n), Number(r), Number(p), want.length);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** A dummy hash so that an unknown email takes as long as a wrong password. */
let dummyHash: Promise<string> | null = null;
export const timingDummy = () => (dummyHash ??= hashPassword(randomBytes(12).toString("hex")));

export function passwordProblem(pw: unknown, minLength = 10) {
  if (typeof pw !== "string" || pw.length < minLength) return `Use at least ${minLength} characters.`;
  if (pw.length > 200) return "Use at most 200 characters.";
  if (!/[a-zA-Z]/.test(pw) || !/[^a-zA-Z]/.test(pw)) return "Mix letters with digits or symbols.";
  return null;
}

// ---------------------------------------------------------------- settings used by sessions

export type SecuritySettings = { sessionHours: number; idleMinutes: number; lockoutAttempts: number; lockoutMinutes: number; passwordMinLength: number };
export const DEFAULT_SECURITY: SecuritySettings = { sessionHours: 12, idleMinutes: 120, lockoutAttempts: 5, lockoutMinutes: 15, passwordMinLength: 10 };

export async function securitySettings(db: Db): Promise<SecuritySettings> {
  const [row] = await db.query<{ value: Partial<SecuritySettings> }>("select value from app_settings where `key` = 'security'");
  return { ...DEFAULT_SECURITY, ...(row?.value ?? {}) };
}

// ---------------------------------------------------------------- sessions

export const ADMIN_COOKIE = "ajm_admin";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
/** The CSRF token is derived from the session token: the browser reads it from GET /api/admin/session. */
const csrfFor = (app: App, token: string) => hmac(app.secrets.sessionSecret, `csrf:${token}`).slice(0, 43);

export async function createSession(app: App, userId: string, req: Request) {
  const s = await securitySettings(app.db);
  const token = randomBytes(32).toString("base64url");
  const csrf = csrfFor(app, token);
  await app.db.run(
    "insert into admin_sessions (id, user_id, csrf_hash, ip_hash, user_agent, expires_at) values ($1, $2, $3, $4, $5, now() + interval $6 hour)",
    [sha(token), userId, sha(csrf), ipHash(app, req), (req.headers.get("user-agent") || "").slice(0, 200), s.sessionHours]
  );
  return { token, csrf, maxAge: s.sessionHours * 3600 };
}

export async function revokeSession(app: App, req: Request) {
  const token = getCookie(req, ADMIN_COOKIE);
  if (token) await app.db.run("update admin_sessions set revoked_at = now() where id = $1 and revoked_at is null", [sha(token)]);
}

export type AdminUser = {
  id: string; email: string; name: string; role: string; roleName: string; permissions: Set<string>;
  /** Event ids an event manager may touch; null means every event. */
  events: string[] | null; mustChangePassword: boolean; sessionId: string; csrf: string;
};

type SessionRow = { sid: string; id: string; email: string; name: string; role_id: string; role_name: string; must_change_password: boolean; status: string; idle: number; expired: number };

/** The signed-in staff member, or null. Sessions end at expires_at, after idleMinutes without use, or when revoked. */
export async function currentUser(app: App, req: Request): Promise<AdminUser | null> {
  const token = getCookie(req, ADMIN_COOKIE);
  if (!token || token.length > 100) return null;
  const s = await securitySettings(app.db);
  const [row] = await app.db.query<SessionRow>(
    `select s.id as sid, u.id, u.email, u.name, u.role_id, r.name as role_name, u.must_change_password, u.status,
       s.last_seen_at < now() - interval $2 minute as idle, s.expires_at <= now() as expired
     from admin_sessions s join admin_users u on u.id = s.user_id join admin_roles r on r.id = u.role_id
     where s.id = $1 and s.revoked_at is null`,
    [sha(token), s.idleMinutes]
  );
  if (!row || row.status !== "active" || row.expired || row.idle) return null;
  // Sliding idle timeout, written at most once a minute.
  await app.db.run("update admin_sessions set last_seen_at = now() where id = $1 and last_seen_at < now() - interval 1 minute", [row.sid]);
  const perms = await app.db.query<{ permission_id: string }>("select permission_id from admin_role_permissions where role_id = $1", [row.role_id]);
  const events = SCOPED_ROLES.has(row.role_id) ? (await app.db.query<{ event_id: string }>("select event_id from admin_user_events where user_id = $1", [row.id])).map((r) => r.event_id) : null;
  return {
    id: row.id, email: row.email, name: row.name, role: row.role_id, roleName: row.role_name, permissions: new Set(perms.map((p) => p.permission_id)),
    events, mustChangePassword: !!row.must_change_password, sessionId: row.sid, csrf: csrfFor(app, token)
  };
}

export const can = (u: AdminUser | null, p: Permission) => !!u && u.permissions.has(p);

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * The signed-in user, after checking the session, CSRF (for changes) and, when given, a permission.
 * A refused permission is written to the activity log.
 */
export async function requireUser(app: App, req: Request, perm?: Permission | Permission[], opts: { allowPasswordChange?: boolean } = {}) {
  const user = await currentUser(app, req);
  if (!user) throw new HttpError(401, "admin_required", "Sign in to the team dashboard first.");
  if (!SAFE.has(req.method)) {
    const header = req.headers.get("x-csrf-token") || "";
    if (!header || !safeEqual(sha(header), sha(user.csrf))) throw new HttpError(403, "csrf_failed", "This request did not come from the dashboard. Reload the page and try again.");
  }
  if (user.mustChangePassword && !opts.allowPasswordChange) throw new HttpError(403, "password_change_required", "Choose a new password before continuing.");
  const need = perm === undefined ? [] : Array.isArray(perm) ? perm : [perm];
  if (need.length && !need.some((p) => user.permissions.has(p))) {
    const { audit } = await import("./audit");
    await audit(app, user, "access.denied", new URL(req.url).pathname.slice(0, 190), { method: req.method, needs: need }, "denied", req);
    throw new HttpError(403, "forbidden", "Your role does not allow this.");
  }
  return user;
}

/** Event managers may only touch their assigned events. */
export function requireEvent(user: AdminUser, eventId: string | null | undefined) {
  if (user.events === null) return;
  if (!eventId || !user.events.includes(eventId)) throw new HttpError(403, "forbidden", "This event is not assigned to you.");
}

/** SQL fragment limiting rows to the user's events (empty when unrestricted). `col` is an event id column. */
export function eventScopeSql(user: AdminUser, col: string, params: unknown[]) {
  if (user.events === null) return "";
  params.push(user.events.length ? user.events : ["00000000-0000-0000-0000-000000000000"]);
  return ` and ${col} in ($${params.length})`;
}

export const publicUser = (u: AdminUser) => ({
  id: u.id, email: u.email, name: u.name, role: u.role, roleName: u.roleName, permissions: [...u.permissions].sort(), events: u.events, mustChangePassword: u.mustChangePassword
});

// ---------------------------------------------------------------- first administrator

/** Creates the first super administrator from ADMIN_EMAIL / ADMIN_PASSWORD when there is no staff account yet. */
export async function seedFirstAdmin(app: App) {
  const [{ n }] = await app.db.query<{ n: number }>("select count(*) as n from admin_users");
  if (n > 0) return false;
  const email = app.cfg.secrets.adminEmail.trim().toLowerCase();
  const password = app.cfg.secrets.adminPassword;
  if (!email || !password) {
    if (app.cfg.production) throw new Error("No admin account exists: set ADMIN_EMAIL and ADMIN_PASSWORD for the first start.");
    return false;
  }
  await app.db.run("insert into admin_users (id, email, name, role_id, password_hash, password_changed_at) values ($1, $2, $3, 'super_admin', $4, now())",
    [randomUUID(), email, "Super Admin", await hashPassword(password)]);
  console.log(`[ajm] created the first super administrator (${email}).`);
  return true;
}
