import type { App } from "./app";
import { hmac } from "./crypto";

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string, public headers: Record<string, string> = {}) {
    super(message);
  }
}

export const json = (data: unknown, init: ResponseInit = {}) =>
  Response.json(data, { ...init, headers: { "Cache-Control": "no-store", ...(init.headers as Record<string, string>) } });

export function errorResponse(e: unknown) {
  if (e instanceof HttpError) {
    if (e.status === 403 && process.env.NODE_ENV !== "production") console.warn(`[api] 403 ${e.code}: ${e.message}`);
    const fields = (e as HttpError & { fields?: Record<string, string> }).fields;
    return json({ error: e.code, message: e.message, ...(fields ? { fields } : {}) }, { status: e.status, headers: e.headers });
  }
  console.error("[api] unexpected error", e);
  return json({ error: "server_error", message: "Something went wrong on our side. Please try again." }, { status: 500 });
}

export function getCookie(req: Request, name: string): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

export function cookie(app: App, name: string, value: string, maxAgeSeconds: number) {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${app.cfg.production ? "; Secure" : ""}`;
}
export const clearCookie = (app: App, name: string) => cookie(app, name, "", 0);

/** Client address from the reverse proxy (set TRUST_PROXY=0 if the app is exposed directly). */
export function clientIp(req: Request) {
  if (process.env.TRUST_PROXY !== "0") {
    const fwd = req.headers.get("x-forwarded-for");
    if (fwd) return fwd.split(",")[0].trim();
    const real = req.headers.get("x-real-ip");
    if (real) return real.trim();
  }
  return "local";
}

/** Keyed, day-scoped hash of the address: enough for abuse limits and statistics, useless for tracking people. */
export const ipHash = (app: App, req: Request) => hmac(app.secrets.sessionSecret, `${clientIp(req)}|${new Date().toISOString().slice(0, 10)}`).slice(0, 32);

export function rateLimit(app: App, req: Request, bucket: string, max: number) {
  const r = app.limiter.take(`${bucket}:${clientIp(req)}`, max, app.cfg.rateLimit.windowMs);
  if (!r.ok) throw new HttpError(429, "rate_limited", `Too many requests. Please wait ${Math.ceil(r.retryAfter / 60)} minute(s) and try again.`, { "Retry-After": String(r.retryAfter) });
}

/** Rejects cross-site form posts to state-changing endpoints (cookies are SameSite=Lax, this is belt and braces). */
export function sameOrigin(req: Request) {
  // Modern browsers say outright where a request comes from. Only another website ("cross-site") is refused.
  const site = req.headers.get("sec-fetch-site");
  if (site) {
    if (site === "same-origin" || site === "same-site" || site === "none") return;
    return refuse(req, `sec-fetch-site=${site}`);
  }
  // Older browsers: compare the Origin header with the address the request was sent to.
  const origin = req.headers.get("origin");
  if (!origin) return;
  const hosts = [req.headers.get("x-forwarded-host"), req.headers.get("host")].filter(Boolean).flatMap((h) => h!.split(",").map((s) => s.trim().toLowerCase()));
  let from = "";
  try { from = new URL(origin).host.toLowerCase(); } catch { /* "null" or garbage */ }
  if (!from || !hosts.includes(from)) refuse(req, `origin=${origin}`);
}

function refuse(req: Request, why: string): never {
  console.warn(`[security] refused a cross-site ${req.method} ${new URL(req.url).pathname} (${why}, host=${req.headers.get("host")})`);
  throw new HttpError(403, "bad_origin", "This request was blocked for security. Reload the page and try again.");
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function uuidParam(v: string | undefined | null, what = "id") {
  if (!v || !UUID.test(v)) throw new HttpError(404, "not_found", `Unknown ${what}.`);
  return v.toLowerCase();
}

export async function readJson<T>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new HttpError(400, "bad_json", "Request body must be JSON.");
  }
}
