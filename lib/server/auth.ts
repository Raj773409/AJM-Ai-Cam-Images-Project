import type { App } from "./app";
import { hmac, safeEqual } from "./crypto";
import { getCookie, HttpError, UUID } from "./http";

export const COOKIE = { consent: "ajm_consent", search: "ajm_search", admin: "ajm_admin" } as const;
const ADMIN_TTL_S = 8 * 3600;

export const tokenHash = (app: App, token: string) => hmac(app.secrets.sessionSecret, `token:${token}`);

/** Cookie value "<uuid>.<token>", checked against the stored keyed hash. */
function parsePair(value: string | null) {
  if (!value) return null;
  const [id, token] = value.split(".");
  return id && token && UUID.test(id) ? { id: id.toLowerCase(), token } : null;
}

/** The visitor's live consent, or a 403 that sends them back to the consent step. */
export async function requireConsent(app: App, req: Request) {
  const pair = parsePair(getCookie(req, COOKIE.consent));
  if (pair) {
    const [row] = await app.db.query<{ id: string; token_hash: string; age_confirmed: boolean }>(
      "select id, token_hash, age_confirmed from consent_records where id = $1 and withdrawn_at is null and granted_at > now() - interval $2 minute",
      [pair.id, app.cfg.consentWindowMinutes]
    );
    if (row && row.age_confirmed && safeEqual(row.token_hash, tokenHash(app, pair.token))) return row.id;
  }
  throw new HttpError(403, "consent_required", "Please read and accept the photo search consent before we use your photo.");
}

/** The search session the browser holds a token for, if it matches `id` (or any, when id is omitted). */
export async function searchSessionFromCookie(app: App, req: Request, id?: string) {
  const pair = parsePair(getCookie(req, COOKIE.search));
  if (!pair || (id && pair.id !== id)) return null;
  const [row] = await app.db.query<{ id: string; token_hash: string }>("select id, token_hash from search_sessions where id = $1 and deleted_at is null and expires_at > now()", [pair.id]);
  return row && row.token_hash && safeEqual(row.token_hash, tokenHash(app, pair.token)) ? row.id : null;
}

export async function requireSearchSession(app: App, req: Request, id: string) {
  const sid = await searchSessionFromCookie(app, req, id);
  if (!sid) throw new HttpError(404, "not_found", "This search has expired or was deleted. Start a new search.");
  return sid;
}

export function adminCookieValue(app: App) {
  const exp = Math.floor(Date.now() / 1000) + ADMIN_TTL_S;
  return { value: `${exp}.${hmac(app.secrets.sessionSecret, `admin:${exp}`)}`, maxAge: ADMIN_TTL_S };
}

export function isAdmin(app: App, req: Request) {
  const v = getCookie(req, COOKIE.admin);
  if (!v) return false;
  const [exp, sig] = v.split(".");
  return Number(exp) > Date.now() / 1000 && !!sig && safeEqual(sig, hmac(app.secrets.sessionSecret, `admin:${exp}`));
}

export function requireAdmin(app: App, req: Request) {
  if (!isAdmin(app, req)) throw new HttpError(401, "admin_required", "Sign in to the team dashboard first.");
}

export function checkAdminPassword(app: App, password: string) {
  // Compare keyed hashes so the comparison is constant-time whatever the lengths.
  return safeEqual(hmac(app.secrets.sessionSecret, `pw:${password}`), hmac(app.secrets.sessionSecret, `pw:${app.secrets.adminPassword}`));
}
