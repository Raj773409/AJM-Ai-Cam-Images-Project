// Local stand-in for Google's OAuth 2.0 and Drive v3 HTTP endpoints, for automated tests ONLY.
// It follows the request/response shapes AJM relies on (token endpoint, PKCE, files.list queries, alt=media,
// Changes API page tokens, error bodies) so the real client code is exercised over HTTP. It is not Google:
// the consent screen is skipped (auto-approve or auto-deny), and only the query forms AJM sends are understood.
// The production server refuses to point at it (GOOGLE_ENDPOINTS_OVERRIDE is rejected when NODE_ENV=production).
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";

const FOLDER = "application/vnd.google-apps.folder";
const READONLY = "https://www.googleapis.com/auth/drive.readonly";
const FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const tok = (p) => `${p}${randomBytes(18).toString("base64url")}`;
const md5 = (b) => createHash("md5").update(b).digest("hex");

export function createFakeGoogle() {
  const s = {
    clients: new Map(),              // clientId -> { secret, redirectUris:Set }
    codes: new Map(),                // code -> { clientId, redirectUri, challenge, scopes, used }
    refresh: new Map(),              // token -> { clientId, scopes, revoked }
    access: new Map(),               // token -> { expiresAt, scopes, refresh }
    files: new Map(),                // id -> file
    changes: [],                     // { seq, fileId, removed }
    seq: 1,
    user: { emailAddress: "ajm.events@example.org", displayName: "AJM Events" },
    consent: "allow",                // allow | deny
    grantScopes: null,               // override what the user "grants"
    accessTtl: 3600,
    faults: { downloadFail: new Map(), quota: false, daily: false, apiDisabled: false, slowMs: 0 },
    requests: [],                    // log of { method, path } for assertions (no bodies, no tokens)
    nextId: 1
  };

  const id = () => `f${String(s.nextId++).padStart(6, "0")}${randomBytes(6).toString("hex")}`;
  const record = (fileId, removed = false) => s.changes.push({ seq: ++s.seq, fileId, removed });
  s.files.set("root", { id: "root", name: "My Drive", mimeType: FOLDER, parents: [], trashed: false, modifiedTime: new Date().toISOString() });

  const api = {
    state: s,
    addClient(clientId, secret, redirectUris) { s.clients.set(clientId, { secret, redirectUris: new Set(redirectUris) }); },
    addFolder(name, parent = "root") { const f = { id: id(), name, mimeType: FOLDER, parents: [parent], trashed: false, modifiedTime: new Date().toISOString() }; s.files.set(f.id, f); record(f.id); return f.id; },
    addFile(name, parent, bytes, mimeType = "image/jpeg", meta = {}) {
      const f = { id: id(), name, mimeType, parents: [parent], trashed: false, bytes, size: String(bytes.length), md5Checksum: md5(bytes), modifiedTime: new Date().toISOString(), imageMediaMetadata: meta };
      s.files.set(f.id, f); record(f.id); return f.id;
    },
    updateFile(fileId, bytes) { const f = s.files.get(fileId); f.bytes = bytes; f.size = String(bytes.length); f.md5Checksum = md5(bytes); f.modifiedTime = new Date(Date.now() + 1000).toISOString(); record(fileId); },
    rename(fileId, name) { s.files.get(fileId).name = name; record(fileId); },
    move(fileId, parent) { s.files.get(fileId).parents = [parent]; record(fileId); },
    trash(fileId) { s.files.get(fileId).trashed = true; record(fileId); },
    untrash(fileId) { s.files.get(fileId).trashed = false; record(fileId); },
    deleteForever(fileId) { s.files.delete(fileId); record(fileId, true); },
    /** Deleted without a change record: only a full reconciliation can notice. */
    deleteSilently(fileId) { s.files.delete(fileId); },
    hide(fileId) { s.files.get(fileId).hidden = true; },
    failDownloads(fileId, times, status = 503) { s.faults.downloadFail.set(fileId, { times, status }); },
    expireAccessTokens() { for (const a of s.access.values()) a.expiresAt = 0; },
    revokeAll() { for (const r of s.refresh.values()) r.revoked = true; for (const a of s.access.values()) a.expiresAt = 0; },
    countRequests(pred) { return s.requests.filter(pred).length; }
  };

  const send = (res, status, body, headers = {}) => {
    const data = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    res.writeHead(status, { "Content-Type": typeof body === "string" ? "text/html" : Buffer.isBuffer(body) ? "application/octet-stream" : "application/json", ...headers });
    res.end(data);
  };
  const driveErr = (res, code, reason, message, status) => send(res, code, { error: { code, message, errors: [{ reason, message }], status } });
  const readBody = (req) => new Promise((r) => { const c = []; req.on("data", (d) => c.push(d)); req.on("end", () => r(Buffer.concat(c))); });

  const visible = (f) => f && !f.hidden;
  const pub = (f) => { const { bytes, hidden, ...rest } = f; return rest; };

  function authed(req, res, needScope = READONLY) {
    const h = req.headers.authorization || "";
    const a = s.access.get(h.replace(/^Bearer /, ""));
    if (!a || a.expiresAt < Date.now()) { driveErr(res, 401, "authError", "Request had invalid authentication credentials.", "UNAUTHENTICATED"); return null; }
    if (s.faults.apiDisabled) { driveErr(res, 403, "accessNotConfigured", "Google Drive API has not been used in project 1 before or it is disabled.", "PERMISSION_DENIED"); return null; }
    if (s.faults.daily) { driveErr(res, 403, "dailyLimitExceeded", "Daily Limit Exceeded", "PERMISSION_DENIED"); return null; }
    if (s.faults.quota) { driveErr(res, 429, "rateLimitExceeded", "Rate Limit Exceeded", "RESOURCE_EXHAUSTED"); return null; }
    if (needScope && !a.scopes.includes(needScope)) { driveErr(res, 403, "insufficientPermissions", "Insufficient Permission: Request had insufficient authentication scopes.", "PERMISSION_DENIED"); return null; }
    return a;
  }

  function query(q) {
    const unq = (v) => v.replace(/\\'/g, "'").replace(/\\\\/g, "\\");
    const clauses = q.split(/ and (?=(?:[^']*'[^']*')*[^']*$)/);
    const tests = clauses.map((c) => {
      let m;
      if ((m = c.match(/^'((?:[^'\\]|\\.)*)' in parents$/))) { const p = unq(m[1]); return (f) => (f.parents || []).includes(p); }
      if ((m = c.match(/^trashed = (true|false)$/))) { const t = m[1] === "true"; return (f) => !!f.trashed === t; }
      if ((m = c.match(/^mimeType = '((?:[^'\\]|\\.)*)'$/))) { const t = unq(m[1]); return (f) => f.mimeType === t; }
      if (c === "sharedWithMe = true") return (f) => !!f.shared;
      if ((m = c.match(/^name contains '((?:[^'\\]|\\.)*)'$/))) { const t = unq(m[1]).toLowerCase(); return (f) => f.name.toLowerCase().includes(t); }
      if ((m = c.match(/^name = '((?:[^'\\]|\\.)*)'$/))) { const t = unq(m[1]); return (f) => f.name === t; }
      throw new Error(`fake-google: unsupported query clause: ${c}`);
    });
    return [...s.files.values()].filter((f) => f.id !== "root" && visible(f) && tests.every((t) => t(f)));
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const p = url.pathname;
    s.requests.push({ method: req.method, path: p });
    if (s.faults.slowMs) await new Promise((r) => setTimeout(r, s.faults.slowMs));
    try {
      // ---------- OAuth consent (auto-answered) ----------
      if (req.method === "GET" && p === "/o/oauth2/v2/auth") {
        const q = url.searchParams;
        const c = s.clients.get(q.get("client_id"));
        if (!c) return send(res, 401, "<h1>Error 401: invalid_client</h1><p>The OAuth client was not found.</p>");
        const redirect = q.get("redirect_uri");
        if (!c.redirectUris.has(redirect)) return send(res, 400, "<h1>Error 400: redirect_uri_mismatch</h1>");
        if (q.get("code_challenge_method") !== "S256" || !q.get("code_challenge")) return send(res, 400, "<h1>Error 400: invalid_request</h1>");
        const target = new URL(redirect);
        target.searchParams.set("state", q.get("state") || "");
        if (s.consent === "deny") { target.searchParams.set("error", "access_denied"); return send(res, 302, "", { Location: target.toString() }); }
        const scopes = s.grantScopes ?? (q.get("scope") || "").split(" ");
        const code = tok("4/0");
        s.codes.set(code, { clientId: q.get("client_id"), redirectUri: redirect, challenge: q.get("code_challenge"), scopes, used: false });
        target.searchParams.set("code", code);
        target.searchParams.set("scope", scopes.join(" "));
        return send(res, 302, "", { Location: target.toString() });
      }
      // ---------- token endpoint ----------
      if (req.method === "POST" && p === "/token") {
        const f = new URLSearchParams((await readBody(req)).toString());
        const c = s.clients.get(f.get("client_id"));
        if (!c) return send(res, 401, { error: "invalid_client", error_description: "The OAuth client was not found." });
        if (c.secret !== f.get("client_secret")) return send(res, 401, { error: "invalid_client", error_description: "Unauthorized" });
        if (f.get("grant_type") === "authorization_code") {
          const code = s.codes.get(f.get("code"));
          if (!code || code.used || code.clientId !== f.get("client_id")) return send(res, 400, { error: "invalid_grant", error_description: "Malformed auth code." });
          if (code.redirectUri !== f.get("redirect_uri")) return send(res, 400, { error: "redirect_uri_mismatch", error_description: "Bad Request" });
          const verifier = f.get("code_verifier") || "";
          if (createHash("sha256").update(verifier).digest("base64url") !== code.challenge) return send(res, 400, { error: "invalid_grant", error_description: "Missing code verifier." });
          code.used = true;
          const refresh = tok("1//r"), access = tok("ya29.a");
          s.refresh.set(refresh, { clientId: code.clientId, scopes: code.scopes, revoked: false });
          s.access.set(access, { expiresAt: Date.now() + s.accessTtl * 1000, scopes: code.scopes, refresh });
          return send(res, 200, { access_token: access, expires_in: s.accessTtl, refresh_token: refresh, scope: code.scopes.join(" "), token_type: "Bearer" });
        }
        if (f.get("grant_type") === "refresh_token") {
          const r = s.refresh.get(f.get("refresh_token"));
          if (!r || r.revoked || r.clientId !== f.get("client_id")) return send(res, 400, { error: "invalid_grant", error_description: "Token has been expired or revoked." });
          const access = tok("ya29.a");
          s.access.set(access, { expiresAt: Date.now() + s.accessTtl * 1000, scopes: r.scopes, refresh: f.get("refresh_token") });
          return send(res, 200, { access_token: access, expires_in: s.accessTtl, scope: r.scopes.join(" "), token_type: "Bearer" });
        }
        return send(res, 400, { error: "unsupported_grant_type" });
      }
      if (req.method === "POST" && p === "/revoke") {
        const t = new URLSearchParams((await readBody(req)).toString()).get("token");
        const r = s.refresh.get(t);
        if (r) r.revoked = true;
        const a = s.access.get(t);
        if (a) { a.expiresAt = 0; const rr = s.refresh.get(a.refresh); if (rr) rr.revoked = true; }
        return send(res, r || a ? 200 : 400, r || a ? {} : { error: "invalid_token" });
      }
      // ---------- Drive v3 ----------
      if (p.startsWith("/drive/v3/")) {
        const rest = p.slice("/drive/v3".length);
        if (req.method === "POST" && rest === "/files") {
          if (!authed(req, res, FILE_SCOPE)) return;
          const body = JSON.parse((await readBody(req)).toString());
          const parent = body.parents?.[0];
          if (!visible(s.files.get(parent))) return driveErr(res, 404, "notFound", `File not found: ${parent}.`, "NOT_FOUND");
          return send(res, 200, { id: api.addFolder(body.name, parent), name: body.name });
        }
        if (!authed(req, res)) return;
        if (rest === "/about") return send(res, 200, { user: s.user });
        if (rest === "/drives") return send(res, 200, { drives: [] });
        if (rest === "/changes/startPageToken") return send(res, 200, { startPageToken: String(s.seq + 1) });
        if (rest === "/changes") {
          const from = Number(url.searchParams.get("pageToken"));
          const size = Number(url.searchParams.get("pageSize") || 100);
          if (!Number.isFinite(from)) return driveErr(res, 400, "invalid", "Invalid pageToken", "INVALID_ARGUMENT");
          const list = s.changes.filter((c) => c.seq >= from).slice(0, size);
          const more = s.changes.some((c) => c.seq > (list.at(-1)?.seq ?? Infinity));
          const out = list.map((c) => {
            const f = s.files.get(c.fileId);
            return c.removed || !visible(f) ? { fileId: c.fileId, removed: true } : { fileId: c.fileId, removed: false, file: pub(f) };
          });
          return send(res, 200, more ? { changes: out, nextPageToken: String(list.at(-1).seq + 1) } : { changes: out, newStartPageToken: String(s.seq + 1) });
        }
        if (rest === "/files") {
          const all = query(url.searchParams.get("q") || "trashed = false");
          const size = Math.min(1000, Number(url.searchParams.get("pageSize") || 100));
          const off = Number(url.searchParams.get("pageToken") || 0);
          const page = all.slice(off, off + size);
          return send(res, 200, { files: page.map(pub), ...(off + size < all.length ? { nextPageToken: String(off + size) } : {}) });
        }
        const m = rest.match(/^\/files\/([^/]+)$/);
        if (m) {
          const f = s.files.get(decodeURIComponent(m[1]));
          if (!visible(f)) return driveErr(res, 404, "notFound", `File not found: ${m[1]}.`, "NOT_FOUND");
          if (url.searchParams.get("alt") === "media") {
            const fail = s.faults.downloadFail.get(f.id);
            if (fail && fail.times > 0) { fail.times--; return driveErr(res, fail.status, "backendError", "Backend Error", "UNAVAILABLE"); }
            if (!f.bytes) return driveErr(res, 403, "fileNotDownloadable", "Only files with binary content can be downloaded.", "PERMISSION_DENIED");
            return send(res, 200, f.bytes, { "Content-Type": f.mimeType, "Content-Length": String(f.bytes.length) });
          }
          return send(res, 200, pub(f));
        }
      }
      send(res, 404, { error: { code: 404, message: `fake-google: no route ${req.method} ${p}` } });
    } catch (e) {
      send(res, 500, { error: { code: 500, message: String(e?.message || e), errors: [{ reason: "backendError" }] } });
    }
  });

  api.listen = async (port = 0) => {
    await new Promise((r) => server.listen(port, "127.0.0.1", r));
    api.url = `http://127.0.0.1:${server.address().port}`;
    return api.url;
  };
  api.close = () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); });
  return api;
}
