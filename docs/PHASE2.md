# Phase 2: face search technical reference

This document describes how the "Find my photos" feature works and how to run, configure and operate it. For results and the formal Phase 1 + 2 report, see [REPORT.html](REPORT.html).

## 1. Architecture

```
Browser (/find)                                Next.js server (Node runtime)
────────────────                               ──────────────────────────────────────────
Consent screen ── POST /api/consent ─────────▶ consent_records (token hashed, IP hashed)
Camera (getUserMedia, front)
  └ YuNet in onnxruntime-web (wasm)            
    live guidance only; nothing uploaded
Capture → "Use this photo"
  └ POST /api/search (multipart) ────────────▶ in-memory search queue (priority over indexing)
                                                 decode (sharp) → YuNet detect → quality gate
                                                 → align (5-pt similarity) → SFace 128-d
                                                 → compare against face index
                                                 → keep best face per photo, fold near-duplicates
                                                 → write ranked results; zero the selfie buffer
Poll GET /api/search/:id  (stage + progress) ◀─ search_sessions
GET /api/search/:id/results  (no scores)    ◀─ biometric.search_results ⨝ photos
GET /api/photos/:id/:variant (authorised)   ◀─ storage/{thumb.webp, preview.webp, full.jpg}
GET /api/download?ids=…  (streamed ZIP)

Admin (/admin → Face search) ── /api/admin/* ▶ upload → jobs(index_photo) → Worker
                                                 → biometric.faces (AES-256-GCM templates)
```

- **One process.** API routes, the job worker and the face index all run in the Next.js Node process (`lib/server/app.ts` keeps one instance per process).
- **Database.** Set `DATABASE_URL` to use PostgreSQL through `pg`. Without it, the app uses an embedded PGlite (PostgreSQL compiled to WASM) in `.data/pglite`, with pgvector loaded.
- **Background jobs.** Indexing runs from the `jobs` table: `index_photo` and `purge_expired`, with retries and backoff. Selfie searches skip the table and run in an in-memory queue that takes priority over indexing, because selfies must never be written to disk.
- **Face index.**
  - `FACE_INDEX_MODE=encrypted` (the default): templates are stored encrypted. They are decrypted into an in-memory matrix, and the server searches it by brute-force dot product. The matrix reloads when `biometric.index_state.version` changes.
  - `FACE_INDEX_MODE=pgvector`: a plaintext `vector(128)` column with an HNSW index (`db/pgvector.sql`). It is quicker to start on very large libraries, but the templates are then stored unencrypted. Use it only with database-level encryption and strict roles.

## 2. Schema and migrations

Migrations live in `db/migrations/` and run automatically at startup. They are tracked in `schema_migrations`.

| Table | Schema | Purpose |
|---|---|---|
| `events` | public | Events (name, slug, date, published) |
| `albums` | public | `visibility` (`public`, `match_only`, `hidden`) plus a `face_search` opt-in flag |
| `photos` | public | Files and status (`pending`, `processing`, `indexed`, `no_faces`, `failed`, `excluded`). Includes `content_hash` (unique, catches exact duplicates), `dhash` (near-duplicates) and `face_count` |
| `consent_records` | public | Hashed token, policy version, age confirmation, day-scoped IP hash, `withdrawn_at` |
| `search_sessions` | public | Status, stage, progress, quality issues, counts, timings, expiry. Holds no biometric data |
| `download_events` | public | Download audit (photo count, bytes) |
| `jobs` | public | Background queue (kind, payload, attempts, run_after, last_error) |
| `audit_log` | public | Admin actions |
| `faces` | **biometric** | Box, detection score, quality, model, key id, `embedding_enc` (AES-256-GCM) |
| `index_state` | **biometric** | Version counter that invalidates the in-memory index |
| `search_results` | **biometric** | Session → photo, score, tier, rank, folded duplicates |

`db/roles.sql` is for production PostgreSQL. It revokes the `biometric` schema from `PUBLIC` and grants it to the application role only. Reporting and read-only roles cannot see it.

## 3. Models and licensing

| Model | Use | Licence | Source |
|---|---|---|---|
| YuNet `face_detection_yunet_2023mar.onnx` | Detection plus 5 landmarks, on the server and in the browser | MIT | OpenCV Zoo |
| SFace `face_recognition_sface_2021dec.onnx` | 128-d identity embedding | Apache-2.0 | OpenCV Zoo |

- **Downloads.** `npm run setup` fetches both models and checks their SHA-256. They are not committed to the repository.
- **InsightFace rejected.** Its code is MIT, but its pretrained recognition models (buffalo_l, antelopev2) are licensed for non-commercial research only.
- **Unverified.** The provenance of the SFace training data has not been checked. Get legal review before commercial launch.
- **No training on visitors.** Visitor faces are never used to train or fine-tune any model.

**Thresholds** (cosine similarity, set by environment variables):

| Variable | Default | Meaning |
|---|---|---|
| `MATCH_POSSIBLE` | 0.36 | Shown only when the visitor turns on "Show possible matches" |
| `MATCH_THRESHOLD` | 0.42 | "Likely you" |
| `MATCH_STRONG` | 0.55 | "Strong match" |

The UI shows tiers only, never raw scores, and always describes results as likely matches, never as certain.

## 4. API endpoints

**Public.** All state-changing routes need a same-origin check.

| Method and path | Auth | Notes |
|---|---|---|
| `GET /api/events` | none | Published events and their albums |
| `GET /api/gallery?album=&cursor=` | none | Public albums only, paginated |
| `POST /api/consent` | none | Body `{accepted, ageConfirmed}`. Sets the `ajm_consent` cookie. Rate-limited |
| `GET /api/consent` | consent cookie | Consent status |
| `DELETE /api/consent` | consent cookie | Withdraws consent and deletes the visitor's searches |
| `POST /api/search` | consent | Multipart `selfie` (≤10 MB). Returns 202 with the session id and sets the `ajm_search` cookie. Rate-limited |
| `GET /api/search/:id` | search cookie | Status, stage, progress, issues, counts |
| `GET /api/search/:id/results?cursor=&include=possible&album=` | search cookie | Ranked photos with tiers and duplicate counts. No scores or embeddings |
| `DELETE /api/search/:id` | search cookie | Deletes the results and token immediately |
| `GET /api/photos/:id/:variant` | public album, admin, or a match in the caller's search | `thumb`, `preview` or `full`. Returns **404** for photos the caller may not see |
| `GET /api/download?ids=…` | same as photos | Streamed ZIP with exact Content-Length, ≤200 photos. Rate-limited |

**Admin.** Uses the `ajm_admin` cookie, an HMAC-signed expiry issued for `ADMIN_PASSWORD`.

| Method and path | Purpose |
|---|---|
| `POST/GET/DELETE /api/admin/session` | Login, session info, logout |
| `GET /api/admin/overview` | Indexing status, queue, failed jobs, search activity and latency, match stats |
| `GET/POST/PATCH /api/admin/events` | Events and albums, album visibility and face-search opt-in |
| `GET/POST /api/admin/photos` | List and upload (multipart, ≤40 MB each) |
| `PATCH/DELETE /api/admin/photos/:id` | Re-index, exclude, delete |
| `GET /api/admin/photos/:id/:variant` | Admin preview of any photo |
| `GET/POST /api/admin/jobs` | Failed jobs, retry |
| `POST /api/admin/biometric` | `delete_faces` (photo, album, event, or all with typed confirmation), `reindex_excluded`, `delete_search`, `purge_searches`, `run_retention` |

## 5. Privacy and security controls

| Requirement | Implementation |
|---|---|
| Explicit consent | Checkbox plus an 18+ confirmation, recorded with the policy version. Searches without consent get 401 |
| Children | Under-18s cannot use face search and are pointed to manual browsing. A verified guardian flow is not built (see limitations) |
| No automatic capture | The camera only gives guidance. Capturing, then confirming with "Use this photo", are two separate deliberate clicks |
| Raw selfies not retained | Processed in memory and zero-filled afterwards. Only an HMAC of the bytes is kept, for two minutes, to collapse double-submits |
| Encrypted biometrics | AES-256-GCM per template, AAD = `faceId:photoId`, key from `BIOMETRIC_KEY` |
| Embeddings never sent to the frontend | Results contain photo ids, tiers and ranks only. Tests check that no float arrays appear in responses |
| Restricted access | `biometric` schema, `db/roles.sql`, server-side `canSee` check on every photo and ZIP request |
| Deletion | The visitor can delete a search or withdraw consent. Admins can delete faces by photo, album or event, or all of them |
| Retention | Searches expire after `SEARCH_RETENTION_HOURS` (24). Face templates are purged after `FACE_RETENTION_DAYS` (365). A purge runs every 10 minutes |
| Rate limits | search 6, consent 20, ZIP 10 per 15 minutes per hashed IP (in memory, per process) |
| Headers | `Permissions-Policy: camera=(self)`, nosniff, a strict referrer policy, noindex on `/api` |

## 6. Running and operating

```bash
npm install
npm run setup        # downloads models (sha256-checked), writes .env.local with random secrets
npm run dev          # http://localhost:3000/find  and  /admin → "Face search"
npm test             # 58 tests: unit, API, face evaluation, performance
EVAL_DIR=/path/to/consented-set npm run test:eval   # evaluate on real labelled data
```

**Required in production:** `BIOMETRIC_KEY` (32-byte base64), `SESSION_SECRET` and `ADMIN_PASSWORD`. The server refuses to start without them. Set `AJM_DEMO_SEED=0` to turn off the demo event.

Out of scope for Phase 2: Google Drive sync and large-scale ingestion (Phase 3), and the CRM (Phase 4).
