# Phase 3: Google Drive integration and photo management

Technical reference for the Phase 3 work. The completion report with screenshots is [REPORT-PHASE3.html](REPORT-PHASE3.html); Phase 2 is in [PHASE2.md](PHASE2.md).

**Status in one paragraph.** The admin team can save a Google Cloud OAuth client in the dashboard, connect a Google account, choose a root folder, map event folders to albums, and let AJM import new photos automatically. Imports are validated, deduplicated, stored with the original unchanged, given previews, sent to the existing Phase 2 face index, and published to the gallery. Everything was tested end to end against a **local stand-in for Google** (the same HTTP endpoints, OAuth with PKCE, the Drive v3 files and changes APIs). **It has not yet been run against real Google**: that needs the organisation's own Google Cloud OAuth client, and is the first item of the go-live checklist below.

---

## 1. Architecture

```
Admin browser ──► /api/admin/integrations/google/*  (admin cookie + same-origin check, audited)
                      │
                      ├─ drive/connection.ts   OAuth client config, connect/callback (PKCE), token refresh, test, disconnect
                      ├─ drive/folders.ts      browse/search folders, root folder, folder → album mappings, auto-map
                      ├─ drive/sync.ts         discovery: Changes API (incremental) + full reconcile; decides import/update/move/remove
                      ├─ drive/importer.ts     download → verify → validate → store original + variants → metadata → Phase 2 index → publish
                      └─ google/client.ts      the only code that talks to Google (OAuth + Drive v3), retries, typed errors
Worker (lib/server/worker.ts)
   cpu lane: selfie searches, index_photo (Phase 2 engine, unchanged), purge     — one at a time
   io lane:  drive_sync (one at a time), drive_import (up to "Parallel imports")
Scheduler (app.ts): every 30 s asks "is a change check or full reconcile due?" per the saved sync settings
```

What was reused rather than rebuilt:

- **Face recognition.** Imported Drive photos become ordinary rows in `photos` and are queued with the existing `enqueueIndex` (YuNet + SFace, encrypted templates). There is no second face system.
- **Storage.** `storage.ts` gained one variant, `original`: the downloaded bytes, stored unchanged. `full.jpg` (metadata stripped, at most 4096 px) is still the working copy for indexing and display, and preview and thumbnail WebP files are derived from it.
- **Gallery and search visibility.** A new `photos.published` flag is respected by the gallery, face search results, downloads and ZIPs.
- **Admin auth and auditing.** Phase 3 uses the same team password session and `audit_log` as Phase 2.

## 2. Google Cloud setup (OAuth configuration requirements)

1. In Google Cloud Console, create or choose a project and **enable the Google Drive API**.
2. Open **Google Auth Platform**:
   - Under Branding, set the app name and support email.
   - Under Audience, choose:
     - **Internal** if AJM uses Google Workspace and the Drive belongs to that Workspace. There's no verification and no token expiry.
     - **External** otherwise. In *Testing* mode, add the team's Google accounts as test users. **Refresh tokens in Testing mode expire after 7 days**, so the team would have to reconnect every week. For permanent use the app must be published, and `drive.readonly` (a *restricted* scope) then requires Google's verification (security assessment).
3. Under **Data access**, add the scope `https://www.googleapis.com/auth/drive.readonly`. Add `https://www.googleapis.com/auth/drive.file` only if AJM should create event folders (it is requested only when the admin ticks "Also allow AJM to create event folders").
4. Under **Clients**, create an **OAuth client ID** of type **Web application**. Set its *Authorized redirect URI* to exactly what the API Credentials screen shows, for example `https://<your-domain>/api/admin/integrations/google/callback`. `http://localhost:3000/...` is accepted for local development.
5. In AJM: Admin → Integrations → API credentials. Paste the Client ID and Client Secret, Save, then Test credentials. Then go to Google Drive → Connect Google Drive, and use Select Drive folder to choose the root.

**Why `drive.readonly`.** AJM must read photos that people uploaded to existing shared folders. `drive.file` only covers files the app itself created or that a user opened with it, so it cannot read those folders. AJM never writes to, moves or deletes anything in Drive, except creating folders when the optional `drive.file` permission was granted.

**Server secrets.**
- `INTEGRATION_KEY` (32 bytes, base64) encrypts the client secret and Google tokens. `npm run setup` now generates it. If it is unset, a key is derived from `SESSION_SECRET` with HKDF for this one purpose.
- Changing either key makes the stored credentials unreadable: save the credentials and connect again.
- `GOOGLE_ENDPOINTS_OVERRIDE` is for tests only, and the server refuses to start with it in production.

## 3. Database changes: `db/migrations/002_drive.sql`

Applied automatically at start-up, after `001_init.sql`. Existing data is kept, and all new columns have defaults.

| Brief's entity | Implemented as | Notes |
|---|---|---|
| drive_connections | `drive_connections` | One live connection (unique partial index). Status `connected` / `needs_reauth` / `disconnected`. Holds the account email and name, granted scopes, root folder, last check and last error. |
| (credentials) | `secure.integration_credentials` | Client ID, **encrypted** client secret, redirect URI, root folder ID and key ID. Lives in the `secure` schema, which the read-only role cannot see. |
| (tokens) | `secure.drive_tokens`, `secure.oauth_states` | Refresh and access tokens AES-256-GCM encrypted. OAuth state is stored HMAC-hashed, single use, with a 10-minute lifetime; the PKCE verifier is encrypted. |
| drive_folders | `drive_folders` | Drive folder → album mapping, with include-subfolders and enabled flags and the last error. Unique `(connection_id, drive_folder_id)`. |
| drive_sync_cursors | `drive_sync_cursors` | The Changes API page token per connection, plus last full-reconcile time. |
| drive_sync_jobs | `drive_sync_jobs` | One row per discovery run: mode, trigger, status, files seen/new/updated/removed/skipped, API calls, duration. |
| photo_assets | `photos` (extended) + `drive_files` | `photos` gains `source`, `mime_type`, `original_bytes/width/height`, `taken_at`, `metadata`, `published`, `archived_at`, `updated_at`. `drive_files` tracks every Drive file (status, stage, md5, attempts, error, link to the photo). Unique `(connection_id, drive_file_id)`. |
| photo_variants | files under `storage/<id>/` | `original`, `full.jpg`, `preview.webp`, `thumb.webp`. Variants are derived and kept on disk, not in rows. |
| photo_processing_jobs | `jobs` (extended) | Adds `stage`, `lane` (`cpu`/`io`) and `dedupe_key`, with a unique partial index on queued or running jobs, so a file is never queued twice. |
| photo_metadata | `photos.metadata`, `photos.taken_at`, `drive_files.drive_meta` | Format, colour space, orientation, density, capture time and camera. **GPS and location are not copied** into the database. |
| photo_indexing_status | `photos.status`, `photos.face_count`, `photos.indexed_at` | Phase 2 columns, reused. |
| photo_sync_logs | `photo_sync_logs` | Structured events: level, event, message, file, photo and sync run. No secrets or tokens. |
| (settings) | `app_settings` | Sync settings, stored as JSON and validated on save. |

`db/roles.sql` keeps the `secure` schema private to the application role.

## 4. Synchronization and workers

**Discovery.**
- **Incremental runs** use the Drive *Changes API* with the saved page token: a check with nothing new costs 1 API call. The first run stores `startPageToken` before its full listing, so nothing uploaded during the listing is missed.
- **Full reconcile** lists every mapped folder again (scheduled every *n* hours; manual from the Sync monitor). It catches anything the change feed missed, such as files deleted without a change record. Before removing anything, it first proves each folder is readable, so losing access to a folder never deletes photos.

**Per-file decisions.**
- **New supported image:** queued for import. If its md5 matches a photo already imported, it is marked a **duplicate** without downloading.
- **Content changed** (new md5): imported again *into the same photo id*. Its old faces and search results are removed first.
- **Moved** between mapped folders: the photo moves album.
- **Trashed or deleted in Drive, or moved out of mapped folders:**
  - The photo is deleted (or archived, per settings).
  - **Its face data is always deleted.**
  - If a duplicate copy of it still exists, that copy is imported instead.
- **Deleted in AJM by an admin:** never imported again.
- **Skipped folders:** `Processed Photos` and `Thumbnails` are never imported.
- **Not imported:**
  - Non-images.
  - Unsupported types (for example HEIC), reported "Unsupported type".
  - Files over `MAX_DRIVE_FILE_MB` (50 by default).

**Import stages** (shown in the monitor and logs):

| Stage | What happens |
|---|---|
| `DRIVE_DISCOVERY` | Found by a sync run. |
| `IMAGE_VALIDATION` | Type and size checked. |
| `IMAGE_DOWNLOAD` | Streamed with a size cap; the md5 is checked against Drive's. |
| `THUMBNAIL_GENERATION` | Full decode (integrity check); original, `full.jpg`, preview and thumbnail stored atomically. |
| `METADATA_EXTRACTION` | Dimensions, capture time and format recorded. |
| `FACE_DETECTION` / `EMBEDDING_GENERATION` | Phase 2 `index_photo` job. |
| `GALLERY_PUBLICATION` | Published if auto-publish is on; otherwise waits for review. |

**Reliability.**
- Retries with exponential backoff (`WORKER_BACKOFF_SECONDS × 2^attempt`) up to "Attempts before giving up". After that, the file is **dead-lettered** to Needs attention, where it can be retried one at a time or all at once.
- Google's `Retry-After` is honoured. A 401 triggers one forced token refresh.
- Revoked or expired consent sets the connection to `needs_reauth` and stops syncing. Mappings, photos and the change position are kept for reconnection.
- Restart recovery:
  - Jobs left `running` are re-queued.
  - Files mid-download are re-queued.
  - Interrupted sync runs are closed as failed.
  - Measured with a real on-disk database (`tests/drive-restart.test.ts`).
- Concurrency: one discovery at a time; imports in parallel up to the setting (1–8); face indexing in the existing single CPU lane.

## 5. API (all under `/api/admin/integrations/google`, admin session required)

| Method & path | Purpose |
|---|---|
| `GET /` | Status: masked credentials, suggested redirect URI, connection, stats, last sync, queue, settings |
| `PUT /credentials` | Save or update `{projectId, clientId, clientSecret, redirectUri, rootFolderId}`. Blank `clientId`/`clientSecret` keeps the saved value. Answers 400 with `fields` on validation errors |
| `DELETE /credentials` | Clear the configuration (revokes and disconnects; photos are kept) |
| `POST /credentials/test` | Real check of the Client ID and secret against Google's token endpoint |
| `POST /connect` `{allowFolderCreation?}` | Returns Google's consent URL (PKCE, state, offline access) |
| `GET /callback` | Google redirects here; answers 303 to `/admin?view=drive&drive=connected` or `&drive_error=<code>` |
| `POST /test` | Full connection test: configuration, redirect, client, authorization, refresh token, Drive API, scopes, root folder, every mapped folder |
| `POST /refresh` | Forces a token refresh and re-reads the account |
| `POST /disconnect` | Revokes the token at Google and deletes it; mappings and photos are kept |
| `GET /folders?parent=root\|shared\|drives\|<id>&q=` | Folder browser and search |
| `GET /folders/inspect?id=` | Access check plus photo, importable and subfolder counts |
| `PUT /root` `{folderId}` | Select the root folder |
| `GET /mappings`, `POST /mappings`, `POST /mappings/auto` | List, add (existing album, new album in an event, or new event) and auto-map `root/Events/<event>/Original Photos` |
| `PATCH /mappings/:id`, `DELETE /mappings/:id?deletePhotos=1` | Enable or pause, include subfolders, move to another album; disconnect, keeping or deleting the photos |
| `POST /structure` `{title}` | Create `Events/<title>/{Original Photos, Processed Photos, Thumbnails}` (needs `drive.file`) |
| `GET /sync`, `POST /sync` `{mode: changes\|full}` | Monitor data (runs, pipeline, recent files, failures, active jobs); start a sync |
| `POST /files/retry` `{id?}` | Retry failed or invalid files |
| `GET /settings`, `PUT /settings` | Sync settings (validated; unknown keys refused) |
| `GET /logs?level=&limit=&before=` | Sync log plus integration audit trail |

Photo management (Phase 2 routes, extended):
- `GET /api/admin/photos`, with filters `q`, `event`, `album`, `status`, `source`, `published`, `page`, `size`.
- `PATCH /api/admin/photos` `{ids, action}`, where action is publish, unpublish, archive, restore, reindex, exclude, or delete (delete needs `confirm: true`).
- `GET /api/admin/photos/:id/original` downloads the original.

Public routes:
- `GET /api/gallery?event=&album=`.
- `GET /api/photos/:id/original`: downloads the original, only when the visitor may see the photo.

Error codes shown to the admin use the wording from the brief:

| Code | Message starts with |
|---|---|
| `invalid_client_id` | "Invalid Client ID" |
| `invalid_client_secret` | "Invalid Client Secret" |
| `redirect_uri_mismatch` | "Redirect URI mismatch" |
| `authorization_required` | "Authorization required" |
| `revoked` | "Access revoked" |
| `folder_inaccessible` | "Folder inaccessible" |
| `quota`, `rate_limited` | "API quota exceeded" |

A successful test says "Connected successfully as …". Google only shows a redirect mismatch on its own consent page, so Test connection also compares the saved redirect URI with this site's callback and warns when they differ.

## 6. Admin screens

The sidebar has the main views (Overview, Event folders, Photos, Sync monitor, AI indexing), an **Integrations** group (Google Drive, API credentials, Connection logs, Sync settings), and a clearly labelled *Phase 4 preview* group (Guest requests, Gallery settings), which still shows sample rows. All other screens use live data only. The sign-in is now shared by the whole dashboard.

## 7. Security

- **Credentials and tokens.**
  - The client secret, refresh and access tokens, and the PKCE verifier are encrypted with AES-256-GCM, each with its own associated data.
  - They are never returned by any API, never written to logs or the audit trail, and never sent to the browser.
  - Tests check every response, log row and table for the raw values.
- **OAuth.**
  - PKCE S256, with a single-use, hashed state that expires in 10 minutes. The callback requires the admin session.
  - Read access must actually be granted: if it wasn't, the grant is revoked and refused.
- **Access control.**
  - Every integration route needs the admin session, and state changes also need a same-origin request.
  - IDs are validated: UUIDs for AJM rows, `[A-Za-z0-9_-]` for Drive IDs. Folder IDs go into Drive queries quoted and escaped.
  - Stored files are addressed by UUID only, so there is no path traversal.
  - Visitors get originals only for photos they are allowed to see.
- **Privacy.**
  - Deleting a photo, or a deletion in Drive, removes its face templates and search results.
  - Location data is not copied into the database. The original file itself is unchanged, so **GPS inside an original stays in that file when it is downloaded** (see limitations).
- **Audit.** Every integration action is written to `audit_log`.

## 8. Test results (all executed)

| Suite | Result |
|---|---|
| `npm test` (all 7 files: unit, API, Drive integration, restart recovery, face evaluation, performance, Drive performance) | **112 / 112 passed** (17 December 2026, 510 s) |
| Phase 1–2 tests within that run | 58 / 58 (one test updated on purpose: the `original` variant now exists for public photos) |
| `tests/drive.test.ts` | 50 tests: OAuth (PKCE, state, denied, wrong scope, redirect mismatch, wrong ID or secret), folders, mappings, first sync, duplicates, updates, moves, trash, silent deletion, retries and dead letter, token expiry, quota, inaccessible folder, revoked access, reconnect, settings, logs, disconnect, no secret leaks |
| `tests/drive-restart.test.ts` | Import interrupted by closing the server mid-job (on-disk database); every file finished exactly once after restart; the Changes position survived |
| `tests/drive-perf.test.ts` | `tests/results/drive-performance.json` |
| Browser end to end (`tests/e2e/p3-e2e.mjs`) | **42 / 42 checks passed**, `tests/results/e2e-phase3.json`; screenshots `docs/screenshots/p3-*.jpg` |
| `npx tsc --noEmit`, `npm run build` | Pass |

**Drive performance** (i5-8250U laptop, 60 synthetic 2400×1600 JPEGs of about 1.6 MB each; local stand-in with 30 ms added to every Drive request):

| Parallel imports | Time for 60 photos (saved run) | Photos per minute | Earlier run |
|---|---|---|---|
| 1 | 91.4 s | 39 | 81.7 s |
| 2 | 66.1 s | 54 | 44.8 s |
| 4 | 37.1 s | 97 | 34.2 s |

The saved run is in `tests/results/drive-performance.json`. The two runs differ because the laptop was shared with other work, so treat the figures as a range.

- **Discovery of 60 files in 3 folders:** 0.6 s, 6 API calls.
- **Change check with nothing new:** 1 API call, about 0.06 s.
- **One new photo:** found with 1 Changes call and in the gallery 1.3 to 2.7 s after the check started.
- **Full reconcile:** 6 calls.
- **End to end with face indexing** (18 small test photos): 0.42 to 0.55 s per photo.
- Real Google adds network latency, bandwidth limits and per-user quotas, so expect slower imports on a real connection.

## 9. Limitations and open items

1. **Not yet verified against real Google.** All OAuth and Drive behaviour was tested against the local stand-in. Before go-live, run the checklist below with the real OAuth client.
2. **Restricted scope.** `drive.readonly` needs Google's verification for an External app in production, or a Workspace Internal app. In Testing mode, tokens expire every 7 days.
3. **Polling, not push.** Changes are checked on a schedule (5 minutes by default) plus manual "Synchronize now". Drive push notifications (`changes.watch`) need a public HTTPS webhook and were not added.
4. **Single process.** The worker and scheduler run inside the web server process, as in Phase 2. Several server instances would need a shared job lock (the database job claim is already atomic, but the scheduler is per process).
5. **Losing access to a folder** stops its sync and shows "Folder inaccessible". Photos are not deleted until a full reconcile succeeds on a folder AJM can read but that no longer contains them.
6. **GPS in originals.** Originals are kept byte-for-byte, as the brief requires, so a downloaded original still has its camera GPS if the photographer's camera recorded it. Stripping it would alter the original. The gallery's normal views (`full`, `preview`, `thumb`) have no metadata.
7. **HEIC/RAW** photos are listed as unsupported rather than converted.
8. **Phase 4** (CRM, guest requests, gallery settings) has not been started. Those two views remain labelled sample screens.

### Go-live checklist (real Google)

1. Create the OAuth client (section 2) with the production redirect URI. Set `INTEGRATION_KEY` on the server.
2. API credentials → Save → **Test credentials**: expect "Google accepted the Client ID and Client Secret".
3. Google Drive → **Connect**, sign in with the account that owns or can see the AJM folders, and grant Drive access.
4. **Select Drive folder** → the AJM root. Then Event folders → **Auto-map** or **Add Drive folder**.
5. **Test connection**: all checks should be green. Watch the Sync monitor until Pending reaches 0.
6. Upload one new photo to an event's Original Photos folder in Drive. Press **Synchronize now**, or wait for the interval, and check that it appears in Photos and in the gallery.
7. Move that photo to the Drive bin, synchronize, and check that it disappeared from AJM.
8. In Google Account → Security → Third-party access, remove AJM. **Test connection** should say "Access revoked". Reconnect.
