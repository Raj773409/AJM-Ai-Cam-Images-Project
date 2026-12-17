import { createHash, randomBytes } from "node:crypto";
import type { Config } from "../config";

/**
 * Minimal Google OAuth 2.0 + Drive v3 client over fetch (no SDK). Every failure becomes a GoogleError with a
 * stable code that the admin screens turn into a plain message. Tokens travel only in request bodies and the
 * Authorization header; they are never put in URLs, error messages or logs.
 */

export type GoogleErrorCode =
  | "not_configured" | "invalid_client_id" | "invalid_client_secret" | "redirect_uri_mismatch" | "unauthorized_client"
  | "access_denied" | "invalid_grant" | "revoked" | "authorization_required" | "insufficient_scope" | "api_disabled"
  | "not_found" | "quota" | "rate_limited" | "server" | "network" | "too_large" | "bad_response" | "bad_request";

const RETRYABLE: GoogleErrorCode[] = ["quota", "rate_limited", "server", "network"];

export class GoogleError extends Error {
  readonly retryable: boolean;
  readonly permanent: boolean;
  constructor(public code: GoogleErrorCode, message: string, public status = 0) {
    super(message);
    this.retryable = RETRYABLE.includes(code);
    this.permanent = !this.retryable;
  }
}

export const DRIVE_SCOPES = {
  /** Read files and folders the account can see, including photos uploaded later through the Drive website. Restricted scope. */
  readonly: "https://www.googleapis.com/auth/drive.readonly",
  /** Create folders (and only touch files AJM created). Optional, used for "Create folder structure". */
  file: "https://www.googleapis.com/auth/drive.file"
} as const;

export const FOLDER_MIME = "application/vnd.google-apps.folder";
export const FILE_FIELDS = "id,name,mimeType,size,md5Checksum,modifiedTime,parents,trashed,driveId,imageMediaMetadata(width,height,time,cameraMake,cameraModel)";

export type DriveFile = {
  id: string; name: string; mimeType: string; size?: string; md5Checksum?: string; modifiedTime?: string; parents?: string[]; trashed?: boolean; driveId?: string;
  imageMediaMetadata?: { width?: number; height?: number; time?: string; cameraMake?: string; cameraModel?: string };
};
export type TokenSet = { access_token: string; expires_in: number; refresh_token?: string; scope?: string; token_type?: string };
export type ClientCreds = { clientId: string; clientSecret: string; redirectUri: string };

/** Pause between in-request retries. Tests shorten it. */
export const timing = { retryBaseMs: 400, maxTries: 3 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function send(url: string, init: RequestInit & { timeoutMs?: number }) {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(init.timeoutMs ?? 30_000), redirect: "manual" });
  } catch (e) {
    const timeout = (e as Error).name === "TimeoutError";
    throw new GoogleError("network", timeout ? "Google did not answer in time." : "Could not reach Google. Check the server's internet connection.");
  }
}

// ---------------------------------------------------------------- OAuth

export const pkce = () => {
  const verifier = randomBytes(48).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};

export function authUrl(cfg: Config["google"], c: { clientId: string; redirectUri: string }, state: string, challenge: string, scopes: string[]) {
  const q = new URLSearchParams({
    client_id: c.clientId,
    redirect_uri: c.redirectUri,
    response_type: "code",
    scope: scopes.join(" "),
    access_type: "offline",          // ask for a refresh token
    prompt: "consent",               // always return one, also on reconnect
    include_granted_scopes: "true",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256"
  });
  return `${cfg.authUrl}?${q}`;
}

function tokenError(status: number, body: { error?: string; error_description?: string }): GoogleError {
  const d = body.error_description || "";
  switch (body.error) {
    case "invalid_client":
      return /not found/i.test(d)
        ? new GoogleError("invalid_client_id", "Invalid Client ID: Google does not recognise this OAuth Client ID.", status)
        : new GoogleError("invalid_client_secret", "Invalid Client Secret: Google rejected the OAuth Client Secret for this Client ID.", status);
    case "redirect_uri_mismatch":
      return new GoogleError("redirect_uri_mismatch", "Redirect URI mismatch: the redirect URI is not listed for this OAuth client in Google Cloud Console.", status);
    case "unauthorized_client":
      return new GoogleError("unauthorized_client", "This OAuth client is not allowed to use this sign-in flow. Use a 'Web application' client.", status);
    case "invalid_grant":
      return /expired or revoked|revoked/i.test(d)
        ? new GoogleError("revoked", "Access revoked: Google access was revoked or has expired. Connect Google Drive again.", status)
        : new GoogleError("invalid_grant", "Google rejected the authorization code. Start the connection again.", status);
    case "access_denied":
      return new GoogleError("access_denied", "Access was not granted.", status);
    default:
      if (status === 429) return new GoogleError("rate_limited", "Google is limiting requests. Try again shortly.", status);
      if (status >= 500) return new GoogleError("server", "Google's sign-in service had a problem. Try again shortly.", status);
      return new GoogleError("bad_request", `Google refused the request (${body.error || status}).`, status);
  }
}

async function tokenRequest(cfg: Config["google"], form: Record<string, string>): Promise<TokenSet> {
  for (let attempt = 1; ; attempt++) {
    const res = await send(cfg.tokenUrl, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: new URLSearchParams(form) });
    const body = await res.json().catch(() => ({}));
    if (res.ok && body.access_token) return body as TokenSet;
    const err = res.ok ? new GoogleError("bad_response", "Google sent an unexpected answer.") : tokenError(res.status, body);
    if (!err.retryable || attempt >= timing.maxTries) throw err;
    await sleep(timing.retryBaseMs * 2 ** (attempt - 1));
  }
}

export const exchangeCode = (cfg: Config["google"], c: ClientCreds, code: string, verifier: string) =>
  tokenRequest(cfg, { grant_type: "authorization_code", code, code_verifier: verifier, client_id: c.clientId, client_secret: c.clientSecret, redirect_uri: c.redirectUri });

export const refreshAccess = (cfg: Config["google"], c: ClientCreds, refreshToken: string) =>
  tokenRequest(cfg, { grant_type: "refresh_token", refresh_token: refreshToken, client_id: c.clientId, client_secret: c.clientSecret });

/**
 * Checks a Client ID and Secret without signing anyone in: Google answers a deliberately invalid
 * authorization code with invalid_client when the client is wrong, and invalid_grant when the client is right.
 */
export async function probeClient(cfg: Config["google"], c: ClientCreds) {
  try {
    await tokenRequest(cfg, { grant_type: "authorization_code", code: "ajm-credential-check", client_id: c.clientId, client_secret: c.clientSecret, redirect_uri: c.redirectUri });
    return { ok: true as const };
  } catch (e) {
    const g = e as GoogleError;
    if (g.code === "invalid_grant" || g.code === "revoked") return { ok: true as const };
    return { ok: false as const, error: g };
  }
}

/** Revokes a token at Google. Best effort: a token that is already invalid counts as revoked. */
export async function revokeToken(cfg: Config["google"], token: string) {
  try {
    const res = await send(cfg.revokeUrl, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token }) });
    return res.ok || res.status === 400;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- Drive

function driveError(status: number, body: { error?: { message?: string; status?: string; errors?: { reason?: string }[] } }): GoogleError {
  const reason = body.error?.errors?.[0]?.reason || body.error?.status || "";
  if (status === 401) return new GoogleError("authorization_required", "Authorization required: Google needs you to sign in again.", status);
  if (/insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficientFilePermissions/i.test(reason) || /insufficient.*scope/i.test(body.error?.message || ""))
    return new GoogleError("insufficient_scope", "AJM does not have the Google Drive permission this needs. Reconnect and grant access.", status);
  if (/accessNotConfigured|SERVICE_DISABLED/i.test(reason) || /has not been used|is disabled/i.test(body.error?.message || ""))
    return new GoogleError("api_disabled", "The Google Drive API is not enabled for this Google Cloud project.", status);
  if (/dailyLimitExceeded|quotaExceeded/i.test(reason)) return new GoogleError("quota", "API quota exceeded: the Google Drive API quota is used up. Sync resumes automatically later.", status);
  if (status === 429 || /rateLimitExceeded|userRateLimitExceeded|RESOURCE_EXHAUSTED/i.test(reason)) return new GoogleError("rate_limited", "API quota exceeded: Google Drive is limiting requests. Sync slows down and retries.", status);
  if (status === 404) return new GoogleError("not_found", "The file or folder does not exist, or this Google account cannot open it.", status);
  if (status === 403) return new GoogleError("not_found", "This Google account cannot open that file or folder.", status);
  if (status >= 500) return new GoogleError("server", "Google Drive had a temporary problem.", status);
  return new GoogleError("bad_request", `Google Drive refused the request (${reason || status}).`, status);
}

export type TokenProvider = (forceRefresh?: boolean) => Promise<string>;

export class DriveClient {
  calls = 0;
  constructor(private cfg: Config["google"], private token: TokenProvider) {}

  private async raw(pathAndQuery: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Response> {
    let forced = false;
    for (let attempt = 1; ; attempt++) {
      const access = await this.token(forced);
      this.calls++;
      const res = await send(`${this.cfg.driveApi}${pathAndQuery}`, { ...init, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${access}` } });
      if (res.ok) return res;
      const body = await res.json().catch(() => ({}));
      const err = driveError(res.status, body);
      // An expired access token: refresh once and repeat.
      if (err.code === "authorization_required" && !forced) { forced = true; attempt--; continue; }
      if (!err.retryable || attempt >= timing.maxTries) throw err;
      const after = Number(res.headers.get("retry-after"));
      await sleep(Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 10_000) : timing.retryBaseMs * 2 ** (attempt - 1) + Math.random() * 100);
    }
  }

  private async get<T>(p: string, q: Record<string, string> = {}): Promise<T> {
    const res = await this.raw(`${p}?${new URLSearchParams(q)}`);
    try { return (await res.json()) as T; } catch { throw new GoogleError("bad_response", "Google Drive sent an unexpected answer."); }
  }

  about() {
    return this.get<{ user?: { emailAddress?: string; displayName?: string } }>("/about", { fields: "user(displayName,emailAddress)" });
  }

  getFile(id: string) {
    return this.get<DriveFile>(`/files/${encodeURIComponent(id)}`, { fields: FILE_FIELDS, supportsAllDrives: "true" });
  }

  /** One page of a files.list query, across My Drive, shared-with-me and shared drives. */
  listFiles(q: string, pageToken?: string, pageSize = 1000) {
    const params: Record<string, string> = {
      q, pageSize: String(pageSize), fields: `nextPageToken,files(${FILE_FIELDS})`,
      supportsAllDrives: "true", includeItemsFromAllDrives: "true", corpora: "allDrives", orderBy: "folder,name"
    };
    if (pageToken) params.pageToken = pageToken;
    return this.get<{ files: DriveFile[]; nextPageToken?: string }>("/files", params);
  }

  sharedDrives() {
    return this.get<{ drives?: { id: string; name: string }[] }>("/drives", { pageSize: "100" });
  }

  startPageToken() {
    return this.get<{ startPageToken: string }>("/changes/startPageToken", { supportsAllDrives: "true" });
  }

  listChanges(pageToken: string) {
    return this.get<{ changes: { fileId: string; removed?: boolean; file?: DriveFile }[]; nextPageToken?: string; newStartPageToken?: string }>("/changes", {
      pageToken, pageSize: "1000", includeRemoved: "true", spaces: "drive", supportsAllDrives: "true", includeItemsFromAllDrives: "true",
      fields: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${FILE_FIELDS}))`
    });
  }

  async createFolder(name: string, parent: string) {
    const res = await this.raw(`/files?${new URLSearchParams({ supportsAllDrives: "true", fields: "id,name" })}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parent] })
    });
    return (await res.json()) as { id: string; name: string };
  }

  /** Downloads a file's bytes, refusing anything over maxBytes while it streams in. */
  async download(id: string, maxBytes: number): Promise<Buffer> {
    const res = await this.raw(`/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`, { timeoutMs: 180_000 });
    const declared = Number(res.headers.get("content-length"));
    if (declared > maxBytes) { await res.body?.cancel(); throw new GoogleError("too_large", "The file is larger than the import limit."); }
    if (!res.body) return Buffer.alloc(0);
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let got = 0;
    for (;;) {
      let part: ReadableStreamReadResult<Uint8Array>;
      try { part = await reader.read(); } catch { throw new GoogleError("network", "The download from Google Drive was interrupted."); }
      if (part.done) break;
      got += part.value.length;
      if (got > maxBytes) { await reader.cancel(); throw new GoogleError("too_large", "The file is larger than the import limit."); }
      chunks.push(part.value);
    }
    return Buffer.concat(chunks);
  }
}

/** Escapes a value for a Drive query string literal. */
export const qstr = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
export const DRIVE_ID = /^[A-Za-z0-9_-]{6,200}$/;
