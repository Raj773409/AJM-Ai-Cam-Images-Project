-- AJM Phase 3: Google Drive integration and the automated photo pipeline.
-- Extends the Phase 2 tables (photos, jobs) instead of duplicating them, and adds the Drive tables.
-- OAuth client secrets and tokens live only in the "secure" schema, encrypted (AES-256-GCM) by the application.
-- On a real PostgreSQL server, run db/roles.sql after migrating so only the application role can read "secure" and "biometric".

create schema if not exists secure;

-- ---------- Photos: provenance, originals, metadata, publication ----------
alter table photos add column source text not null default 'upload' check (source in ('upload', 'drive'));
alter table photos add column mime_type text;                       -- of the stored original
alter table photos add column original_bytes bigint;                -- size of the unchanged original file
alter table photos add column original_width integer;               -- pixel size of the original (before any resize)
alter table photos add column original_height integer;
alter table photos add column taken_at timestamptz;                 -- capture time from Drive or EXIF, when known
alter table photos add column metadata jsonb not null default '{}'; -- camera, format, orientation. Never GPS.
alter table photos add column published boolean not null default true; -- GALLERY_PUBLICATION: false keeps it admin-only
alter table photos add column archived_at timestamptz;
alter table photos add column updated_at timestamptz not null default now();
create index photos_published_idx on photos (album_id, published, created_at, id);
create index photos_source_idx on photos (source);

-- ---------- Jobs: stage tracking and de-duplication ----------
-- status 'failed' after max_attempts is the dead-letter state: kept, visible in the admin, retryable by hand.
alter table jobs add column stage text;
alter table jobs add column dedupe_key text;
alter table jobs add column lane text not null default 'cpu' check (lane in ('cpu', 'io'));
create unique index jobs_dedupe_idx on jobs (dedupe_key) where dedupe_key is not null and status in ('queued', 'running');
create index jobs_lane_pick_idx on jobs (lane, status, priority desc, run_after, id);

-- ---------- Settings (non-secret) ----------
create table app_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

-- ---------- Google credentials (secret parts encrypted) ----------
create table secure.integration_credentials (
  provider text primary key check (provider in ('google')),
  project_id text not null default '',
  client_id text not null,
  client_secret_enc bytea not null,          -- AES-256-GCM, AAD = 'google:client_secret'
  redirect_uri text not null,
  root_folder_id text not null default '',
  key_id integer not null,
  updated_at timestamptz not null default now()
);

-- ---------- Drive connection ----------
create table drive_connections (
  id uuid primary key default gen_random_uuid(),
  status text not null check (status in ('connected', 'needs_reauth', 'disconnected')),
  account_email text,
  account_name text,
  scopes text[] not null default '{}',
  root_folder_id text,
  root_folder_name text,
  connected_at timestamptz not null default now(),
  disconnected_at timestamptz,
  last_checked_at timestamptz,
  last_error text
);
-- At most one live connection.
create unique index drive_connections_live_idx on drive_connections ((true)) where status <> 'disconnected';

create table secure.drive_tokens (
  connection_id uuid primary key references drive_connections(id) on delete cascade,
  refresh_token_enc bytea not null,          -- AAD = 'drive:refresh:<connection id>'
  access_token_enc bytea,                    -- AAD = 'drive:access:<connection id>'
  access_expires_at timestamptz,
  key_id integer not null,
  updated_at timestamptz not null default now()
);

-- Single-use OAuth state for the authorization redirect (PKCE verifier encrypted).
create table secure.oauth_states (
  state_hash text primary key,
  verifier_enc bytea not null,
  scopes text[] not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

-- ---------- Drive folders mapped to albums ----------
create table drive_folders (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid not null references drive_connections(id) on delete cascade,
  drive_folder_id text not null,
  name text not null,
  path text not null default '',
  album_id uuid references albums(id) on delete set null,
  include_subfolders boolean not null default true,
  enabled boolean not null default true,
  last_synced_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  unique (connection_id, drive_folder_id)
);
create index drive_folders_album_idx on drive_folders (album_id);

-- Saved Changes API page token: incremental sync resumes from here.
create table drive_sync_cursors (
  connection_id uuid primary key references drive_connections(id) on delete cascade,
  page_token text not null,
  updated_at timestamptz not null default now()
);

-- One row per synchronization run (DRIVE_DISCOVERY).
create table drive_sync_jobs (
  id bigserial primary key,
  connection_id uuid references drive_connections(id) on delete set null,
  mode text not null check (mode in ('changes', 'full')),
  trigger text not null check (trigger in ('manual', 'schedule', 'reconcile', 'initial')),
  status text not null default 'running' check (status in ('running', 'done', 'failed')),
  files_seen integer not null default 0,
  files_new integer not null default 0,
  files_updated integer not null default 0,
  files_removed integer not null default 0,
  files_skipped integer not null default 0,
  api_calls integer not null default 0,
  error text,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  duration_ms integer
);
create index drive_sync_jobs_started_idx on drive_sync_jobs (started_at desc);

-- Every Drive file AJM knows about, and what happened to it. Unique per Drive file: no duplicate imports.
create table drive_files (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid not null references drive_connections(id) on delete cascade,
  drive_file_id text not null,
  folder_id uuid references drive_folders(id) on delete set null,
  name text not null default '',
  mime_type text not null default '',
  size bigint,
  md5 text,
  modified_time timestamptz,
  drive_meta jsonb not null default '{}',     -- width, height, capture time, camera (no location)
  status text not null default 'queued' check (status in ('queued', 'downloading', 'processing', 'imported', 'duplicate', 'unsupported', 'too_large', 'invalid', 'failed', 'removed')),
  stage text,
  photo_id uuid references photos(id) on delete set null,
  duplicate_of uuid references photos(id) on delete set null,
  error text,
  attempts integer not null default 0,
  discovered_at timestamptz not null default now(),
  imported_at timestamptz,
  removed_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (connection_id, drive_file_id)
);
create index drive_files_status_idx on drive_files (status);
create index drive_files_folder_idx on drive_files (folder_id);
create index drive_files_photo_idx on drive_files (photo_id);
create index drive_files_md5_idx on drive_files (md5) where md5 is not null;

-- Structured log of pipeline events (no secrets, no tokens).
create table photo_sync_logs (
  id bigserial primary key,
  sync_job_id bigint references drive_sync_jobs(id) on delete set null,
  drive_file_id text,
  photo_id uuid,
  level text not null check (level in ('info', 'warn', 'error')),
  event text not null,
  message text not null,
  detail jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index photo_sync_logs_created_idx on photo_sync_logs (created_at desc);
create index photo_sync_logs_level_idx on photo_sync_logs (level, created_at desc);
