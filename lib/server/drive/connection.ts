import { randomUUID } from "node:crypto";
import type { App } from "../app";
import { decryptSecret, encryptSecret, hmac, newToken } from "../crypto";
import { HttpError } from "../http";
import {
  authUrl, DRIVE_ID, DRIVE_SCOPES, DriveClient, exchangeCode, FOLDER_MIME, GoogleError, pkce, probeClient, refreshAccess, revokeToken, type ClientCreds
} from "../google/client";

export const CALLBACK_PATH = "/api/admin/integrations/google/callback";

export type Credentials = ClientCreds & { projectId: string; rootFolderId: string; updatedAt: Date };
export type Connection = {
  id: string; status: "connected" | "needs_reauth" | "disconnected"; account_email: string | null; account_name: string | null;
  scopes: string[]; root_folder_id: string | null; root_folder_name: string | null; connected_at: Date; last_checked_at: Date | null; last_error: string | null;
};

const AAD_SECRET = "google:client_secret";
const aadRefresh = (id: string) => `drive:refresh:${id}`;
const aadAccess = (id: string) => `drive:access:${id}`;

// ---------------------------------------------------------------- credentials

export async function getCredentials(app: App): Promise<Credentials | null> {
  const [row] = await app.db.query<{ project_id: string; client_id: string; client_secret_enc: Uint8Array; redirect_uri: string; root_folder_id: string; updated_at: Date }>(
    "select project_id, client_id, client_secret_enc, redirect_uri, root_folder_id, updated_at from sec_integration_credentials where provider = 'google'"
  );
  if (!row) return null;
  return {
    projectId: row.project_id, clientId: row.client_id, clientSecret: decryptSecret(row.client_secret_enc, app.secrets.integrationKey, AAD_SECRET),
    redirectUri: row.redirect_uri, rootFolderId: row.root_folder_id, updatedAt: row.updated_at
  };
}

const mask = (s: string, keep = 4) => (s.length <= keep ? "••••" : `••••••••${s.slice(-keep)}`);

/** What the admin screen may see: masked, never the secret itself. */
export async function maskedCredentials(app: App) {
  const c = await getCredentials(app);
  if (!c) return null;
  const [num] = c.clientId.split("-");
  return {
    projectId: c.projectId,
    clientId: `${num.slice(0, 4)}••••-••••.apps.googleusercontent.com`,
    clientSecret: mask(c.clientSecret),
    redirectUri: c.redirectUri,
    rootFolderId: c.rootFolderId,
    updatedAt: c.updatedAt
  };
}

export const CLIENT_ID_RE = /^\d{6,30}-[a-z0-9]{10,64}\.apps\.googleusercontent\.com$/;
const PROJECT_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const SECRET_RE = /^[\x21-\x7e]{16,128}$/;

export type CredentialInput = { projectId?: unknown; clientId?: unknown; clientSecret?: unknown; redirectUri?: unknown; rootFolderId?: unknown };

/** Checks every field; returns field-level problems so the form can show them in place. */
export function validateCredentials(input: CredentialInput, opts: { secretRequired: boolean }) {
  const errors: Record<string, string> = {};
  const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const projectId = s(input.projectId), clientId = s(input.clientId), clientSecret = s(input.clientSecret), redirectUri = s(input.redirectUri), rootFolderId = s(input.rootFolderId);
  if (projectId && !PROJECT_RE.test(projectId)) errors.projectId = "A project ID has 6–30 lowercase letters, digits or hyphens, starting with a letter.";
  if (!CLIENT_ID_RE.test(clientId)) errors.clientId = "Paste the OAuth Client ID ending in .apps.googleusercontent.com.";
  if (clientSecret ? !SECRET_RE.test(clientSecret) : opts.secretRequired) errors.clientSecret = "Paste the OAuth Client Secret (no spaces).";
  try {
    const u = new URL(redirectUri);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
    if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) errors.redirectUri = "The redirect URI must use https (http is allowed for localhost only).";
    else if (u.pathname !== CALLBACK_PATH || u.search || u.hash) errors.redirectUri = `The redirect URI must end with ${CALLBACK_PATH} and have no query string.`;
  } catch {
    errors.redirectUri = "Enter the full redirect URI, for example https://your-site" + CALLBACK_PATH;
  }
  if (rootFolderId && !DRIVE_ID.test(rootFolderId)) errors.rootFolderId = "A Drive folder ID is the part of the folder's link after /folders/.";
  return { errors, value: { projectId, clientId, clientSecret, redirectUri, rootFolderId } };
}

export async function saveCredentials(app: App, input: CredentialInput) {
  const existing = await getCredentials(app);
  // The form shows saved values masked: a blank Client ID (like a blank secret) keeps the stored one.
  if (existing && (typeof input.clientId !== "string" || !input.clientId.trim())) input = { ...input, clientId: existing.clientId };
  const { errors, value } = validateCredentials(input, { secretRequired: !existing });
  if (Object.keys(errors).length) throw Object.assign(new HttpError(400, "invalid_credentials", "Some fields need attention."), { fields: errors });
  const secret = value.clientSecret || existing!.clientSecret;
  const enc = encryptSecret(secret, app.secrets.integrationKey, AAD_SECRET);
  const clientChanged = !existing || existing.clientId !== value.clientId || existing.clientSecret !== secret;
  await app.db.query(
    `insert into sec_integration_credentials (provider, project_id, client_id, client_secret_enc, redirect_uri, root_folder_id, key_id, updated_at)
     values ('google', $1, $2, $3, $4, $5, $6, now()) as n
     on duplicate key update project_id = n.project_id, client_id = n.client_id, client_secret_enc = n.client_secret_enc,
       redirect_uri = n.redirect_uri, root_folder_id = n.root_folder_id, key_id = n.key_id, updated_at = now()`,
    [value.projectId, value.clientId, enc, value.redirectUri, value.rootFolderId, app.secrets.integrationKeyId]
  );
  // Tokens belong to an OAuth client. A new client means existing tokens no longer refresh: ask for a new sign-in.
  if (existing && clientChanged) await app.db.query("update drive_connections set status = 'needs_reauth', last_error = 'OAuth client changed. Connect Google Drive again.' where status = 'connected'");
  // MySQL applies SET assignments left to right: the name is decided before the id changes.
  if (value.rootFolderId) await app.db.query("update drive_connections set root_folder_name = case when root_folder_id = $1 then root_folder_name end, root_folder_id = $1 where status <> 'disconnected'", [value.rootFolderId]);
  return { clientChanged, secretUpdated: !!value.clientSecret };
}

export async function clearCredentials(app: App) {
  await disconnect(app, "Configuration cleared");
  await app.db.query("delete from sec_integration_credentials where provider = 'google'");
  await app.db.query("delete from sec_oauth_states");
}

async function requireCredentials(app: App) {
  const c = await getCredentials(app);
  if (!c) throw new GoogleError("not_configured", "Save the Google OAuth credentials first.");
  return c;
}

/** Live test of the saved Client ID and Secret against Google's token endpoint (no sign-in needed). */
export async function testCredentials(app: App) {
  const c = await requireCredentials(app);
  const r = await probeClient(app.cfg.google, c);
  return r.ok
    ? { ok: true, code: "ok", message: "Google accepted the Client ID and Client Secret. The redirect URI is checked when you connect." }
    : { ok: false, code: r.error.code, message: r.error.message };
}

// ---------------------------------------------------------------- connection

export async function liveConnection(app: App): Promise<Connection | null> {
  const [row] = await app.db.query<Connection>("select id, status, account_email, account_name, scopes, root_folder_id, root_folder_name, connected_at, last_checked_at, last_error from drive_connections where status <> 'disconnected' limit 1");
  return row ?? null;
}

/** Starts the OAuth flow: returns Google's consent URL. State and PKCE verifier are single-use and expire in 10 minutes. */
export async function startConnect(app: App, opts: { allowFolderCreation?: boolean } = {}) {
  const c = await requireCredentials(app);
  const scopes = [DRIVE_SCOPES.readonly, ...(opts.allowFolderCreation ? [DRIVE_SCOPES.file] : [])];
  const state = newToken();
  const { verifier, challenge } = pkce();
  await app.db.query("delete from sec_oauth_states where expires_at < now()");
  await app.db.query("insert into sec_oauth_states (state_hash, verifier_enc, scopes, expires_at) values ($1, $2, $3, now() + interval 10 minute)", [
    hmac(app.secrets.sessionSecret, `oauth:${state}`), encryptSecret(verifier, app.secrets.integrationKey, `oauth:${state}`), JSON.stringify(scopes)
  ]);
  return authUrl(app.cfg.google, c, state, challenge, scopes);
}

/** Finishes the OAuth flow after Google redirects back: exchanges the code, checks scopes, stores encrypted tokens. */
export async function finishConnect(app: App, state: string, code: string) {
  const c = await requireCredentials(app);
  const key = hmac(app.secrets.sessionSecret, `oauth:${state}`);
  // Single use: read and delete in one transaction, so two callbacks with the same state cannot both pass.
  const st = await app.db.tx(async (t) => {
    const [row] = await t.query<{ verifier_enc: Uint8Array; scopes: string[] }>("select verifier_enc, scopes from sec_oauth_states where state_hash = $1 and expires_at > now() for update", [key]);
    if (row) await t.run("delete from sec_oauth_states where state_hash = $1", [key]);
    return row;
  });
  if (!st) throw new GoogleError("invalid_grant", "This sign-in link has expired or was already used. Click Connect Google Drive again.");
  const verifier = decryptSecret(st.verifier_enc, app.secrets.integrationKey, `oauth:${state}`);
  const tokens = await exchangeCode(app.cfg.google, c, code, verifier);
  const granted = (tokens.scope || "").split(/\s+/).filter(Boolean);
  if (!granted.includes(DRIVE_SCOPES.readonly)) {
    await revokeToken(app.cfg.google, tokens.refresh_token || tokens.access_token);
    throw new GoogleError("insufficient_scope", "Google Drive read access was not granted. Connect again and tick the Google Drive permission.");
  }
  if (!tokens.refresh_token) throw new GoogleError("bad_response", "Google did not return a refresh token. Remove AJM from your Google account's third-party access and connect again.");
  const drive = new DriveClient(app.cfg.google, async () => tokens.access_token);
  const about = await drive.about();

  return app.db.tx(async (t) => {
    const [old] = await t.query<{ id: string; root_folder_id: string | null; root_folder_name: string | null }>("select id, root_folder_id, root_folder_name from drive_connections where status <> 'disconnected' limit 1");
    let id: string;
    if (old) {
      // Reconnecting keeps folder mappings, the sync cursor and import history.
      id = old.id;
      await t.query("update drive_connections set status = 'connected', account_email = $2, account_name = $3, scopes = $4, connected_at = now(), last_error = null, last_checked_at = now() where id = $1", [id, about.user?.emailAddress ?? null, about.user?.displayName ?? null, JSON.stringify(granted)]);
    } else {
      id = randomUUID();
      await t.run(
        "insert into drive_connections (id, status, account_email, account_name, scopes, root_folder_id, last_checked_at) values ($1, 'connected', $2, $3, $4, $5, now())",
        [id, about.user?.emailAddress ?? null, about.user?.displayName ?? null, JSON.stringify(granted), c.rootFolderId || null]
      );
    }
    const k = app.secrets.integrationKey;
    await t.run(
      `insert into sec_drive_tokens (connection_id, refresh_token_enc, access_token_enc, access_expires_at, key_id, updated_at) values ($1, $2, $3, now() + interval $4 second, $5, now()) as n
       on duplicate key update refresh_token_enc = n.refresh_token_enc, access_token_enc = n.access_token_enc, access_expires_at = n.access_expires_at, key_id = n.key_id, updated_at = now()`,
      [id, encryptSecret(tokens.refresh_token!, k, aadRefresh(id)), encryptSecret(tokens.access_token, k, aadAccess(id)), Math.max(60, tokens.expires_in - 60), app.secrets.integrationKeyId]
    );
    return { id, email: about.user?.emailAddress ?? null, scopes: granted };
  });
}

const refreshing = new Map<string, Promise<string>>();

/** Access token for API calls: the cached one while valid, otherwise refreshed with the stored refresh token. */
export function tokenProvider(app: App, connectionId: string) {
  return async (force = false): Promise<string> => {
    if (!force) {
      const [row] = await app.db.query<{ access_token_enc: Uint8Array | null; valid: boolean }>("select access_token_enc, access_expires_at > now() as valid from sec_drive_tokens where connection_id = $1", [connectionId]);
      if (row?.access_token_enc && row.valid) return decryptSecret(row.access_token_enc, app.secrets.integrationKey, aadAccess(connectionId));
    }
    // One refresh at a time per connection, shared by concurrent imports.
    let p = refreshing.get(connectionId);
    if (!p) {
      p = doRefresh(app, connectionId).finally(() => refreshing.delete(connectionId));
      refreshing.set(connectionId, p);
    }
    return p;
  };
}

async function doRefresh(app: App, connectionId: string) {
  const c = await requireCredentials(app);
  const [row] = await app.db.query<{ refresh_token_enc: Uint8Array }>("select refresh_token_enc from sec_drive_tokens where connection_id = $1", [connectionId]);
  if (!row) throw new GoogleError("authorization_required", "Google Drive is not connected.");
  const refresh = decryptSecret(row.refresh_token_enc, app.secrets.integrationKey, aadRefresh(connectionId));
  try {
    const t = await refreshAccess(app.cfg.google, c, refresh);
    await app.db.query("update sec_drive_tokens set access_token_enc = $2, access_expires_at = now() + interval $3 second, updated_at = now() where connection_id = $1", [
      connectionId, encryptSecret(t.access_token, app.secrets.integrationKey, aadAccess(connectionId)), Math.max(60, t.expires_in - 60)
    ]);
    if (t.scope) await app.db.query("update drive_connections set scopes = $2 where id = $1", [connectionId, JSON.stringify(t.scope.split(/\s+/).filter(Boolean))]);
    return t.access_token;
  } catch (e) {
    const g = e as GoogleError;
    if (["revoked", "invalid_grant", "invalid_client_id", "invalid_client_secret", "unauthorized_client"].includes(g.code)) {
      await app.db.query("update drive_connections set status = 'needs_reauth', last_error = $2 where id = $1", [connectionId, g.message]);
    }
    throw e;
  }
}

/** Drive API client for the live connection. Throws authorization_required when there is none. */
export async function driveFor(app: App) {
  const conn = await liveConnection(app);
  if (!conn) throw new GoogleError("authorization_required", "Google Drive is not connected. Open Integrations → Google Drive and click Connect.");
  if (conn.status === "needs_reauth") throw new GoogleError("authorization_required", conn.last_error || "Google Drive needs to be connected again.");
  return { conn, drive: new DriveClient(app.cfg.google, tokenProvider(app, conn.id)) };
}

/** Forces a token refresh ("Refresh connection"). */
export async function refreshConnection(app: App) {
  const conn = await liveConnection(app);
  if (!conn) throw new GoogleError("authorization_required", "Google Drive is not connected.");
  await tokenProvider(app, conn.id)(true);
  const about = await new DriveClient(app.cfg.google, tokenProvider(app, conn.id)).about();
  await app.db.query("update drive_connections set status = 'connected', last_error = null, last_checked_at = now(), account_email = coalesce($2, account_email) where id = $1", [conn.id, about.user?.emailAddress ?? null]);
  return { ok: true, email: about.user?.emailAddress ?? null };
}

/** Disconnects: revokes the refresh token at Google (where possible) and deletes stored tokens. Imported photos stay. */
export async function disconnect(app: App, reason = "Disconnected by an administrator") {
  const conn = await liveConnection(app);
  if (!conn) return { revoked: false, wasConnected: false };
  let revoked = false;
  const [row] = await app.db.query<{ refresh_token_enc: Uint8Array }>("select refresh_token_enc from sec_drive_tokens where connection_id = $1", [conn.id]);
  if (row) {
    try { revoked = await revokeToken(app.cfg.google, decryptSecret(row.refresh_token_enc, app.secrets.integrationKey, aadRefresh(conn.id))); } catch { /* key or token unreadable: still delete */ }
  }
  await app.db.tx(async (t) => {
    await t.query("delete from sec_drive_tokens where connection_id = $1", [conn.id]);
    await t.query("update drive_connections set status = 'disconnected', disconnected_at = now(), last_error = $2 where id = $1", [conn.id, reason]);
    // Stop pending Drive work; history and imported photos are kept.
    await t.query("delete from jobs where lane = 'io' and status = 'queued'");
  });
  return { revoked, wasConnected: true };
}

// ---------------------------------------------------------------- connection test

export type Check = { id: string; label: string; ok: boolean | null; code: string; message: string };

/** Runs every check for real against Google and reports each one. Nothing is assumed to work. */
export async function testConnection(app: App, expectedRedirect?: string): Promise<{ ok: boolean; checks: Check[] }> {
  const checks: Check[] = [];
  const add = (id: string, label: string, ok: boolean | null, code: string, message: string) => checks.push({ id, label, ok, code, message });
  const done = () => ({ ok: checks.every((c) => c.ok !== false) && checks.some((c) => c.id === "drive" && c.ok), checks });

  const c = await getCredentials(app);
  if (!c) { add("config", "OAuth configuration", false, "not_configured", "No credentials saved yet."); return done(); }
  add("config", "OAuth configuration", true, "ok", "Client ID, secret and redirect URI are saved.");
  if (expectedRedirect && c.redirectUri !== expectedRedirect) add("redirect", "Redirect URI", null, "redirect_uri_check", `This site's callback is ${expectedRedirect}, but ${c.redirectUri} is saved. If Google shows "redirect_uri_mismatch", add the saved URI to the OAuth client in Google Cloud Console or correct it here.`);

  const probe = await probeClient(app.cfg.google, c);
  if (!probe.ok) { add("client", "Client ID and secret", false, probe.error.code, probe.error.message); return done(); }
  add("client", "Client ID and secret", true, "ok", "Google accepted the OAuth client.");

  const conn = await liveConnection(app);
  if (!conn) { add("auth", "Authorization", false, "authorization_required", "Authorization required: click Connect Google Drive."); return done(); }

  try {
    await tokenProvider(app, conn.id)(true);
    await app.db.query("update drive_connections set status = 'connected', last_error = null where id = $1", [conn.id]);
    add("refresh", "Refresh token", true, "ok", "The stored refresh token produced a new access token.");
  } catch (e) {
    const g = e as GoogleError;
    add("refresh", "Refresh token", false, g.code === "invalid_grant" ? "revoked" : g.code, g.code === "revoked" || g.code === "invalid_grant" ? "Access revoked: Google no longer accepts AJM's sign-in. Connect Google Drive again." : g.message);
    return done();
  }

  const drive = new DriveClient(app.cfg.google, tokenProvider(app, conn.id));
  try {
    const about = await drive.about();
    add("drive", "Drive API", true, "ok", `Connected successfully as ${about.user?.emailAddress ?? "the authorised account"}.`);
  } catch (e) {
    const g = e as GoogleError;
    add("drive", "Drive API", false, g.code, g.message);
    return done();
  }

  const [fresh] = await app.db.query<{ scopes: string[] }>("select scopes from drive_connections where id = $1", [conn.id]);
  const scopes = fresh?.scopes ?? conn.scopes;
  add("scopes", "Permissions", scopes.includes(DRIVE_SCOPES.readonly), scopes.includes(DRIVE_SCOPES.readonly) ? "ok" : "insufficient_scope",
    scopes.includes(DRIVE_SCOPES.readonly) ? `Read access to Drive granted${scopes.includes(DRIVE_SCOPES.file) ? ", plus folder creation" : ""}.` : "Drive read access is missing. Connect again and grant it.");

  const root = conn.root_folder_id || c.rootFolderId;
  if (!root) add("root", "Root folder", null, "no_folder", "No root folder selected yet.");
  else {
    try {
      const f = await drive.getFile(root);
      if (f.mimeType !== FOLDER_MIME) add("root", "Root folder", false, "not_folder", `"${f.name}" is a file, not a folder.`);
      else {
        add("root", "Root folder", true, "ok", `"${f.name}" is accessible.`);
        await app.db.query("update drive_connections set root_folder_id = $2, root_folder_name = $3 where id = $1", [conn.id, f.id, f.name]);
      }
    } catch (e) {
      const g = e as GoogleError;
      add("root", "Root folder", false, g.code === "not_found" ? "folder_inaccessible" : g.code, g.code === "not_found" ? "Folder inaccessible: it was deleted, moved to the bin or is not shared with this account." : g.message);
    }
  }

  const folders = await app.db.query<{ id: string; drive_folder_id: string; name: string }>("select id, drive_folder_id, name from drive_folders where connection_id = $1 and enabled order by name", [conn.id]);
  let bad = 0;
  for (const f of folders) {
    try { await drive.getFile(f.drive_folder_id); await app.db.query("update drive_folders set last_error = null where id = $1", [f.id]); }
    catch (e) { bad++; await app.db.query("update drive_folders set last_error = $2 where id = $1", [f.id, (e as Error).message]); }
  }
  if (folders.length) add("folders", "Event folders", bad === 0, bad ? "folder_inaccessible" : "ok", bad ? `${bad} of ${folders.length} event folders are inaccessible.` : `All ${folders.length} event folders are accessible.`);

  await app.db.query("update drive_connections set last_checked_at = now(), last_error = $2 where id = $1", [conn.id, checks.find((x) => x.ok === false)?.message ?? null]);
  return done();
}
