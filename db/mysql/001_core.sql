-- AJM on MySQL 8.4: the Phase 2 (face search) and Phase 3 (Google Drive) schema.
-- Translated from the PostgreSQL migrations in db/migrations (kept for reference and for the one-time data copy).
--  * UUIDs are CHAR(36); times are DATETIME(3) in UTC (every connection runs with time_zone = '+00:00').
--  * PostgreSQL schemas become table-name prefixes: bio_ (face templates, match scores) and sec_ (OAuth secrets, tokens).
--    db/mysql-grants.sql shows how to keep them away from reporting accounts.
--  * PostgreSQL partial unique indexes become a STORED generated column with a unique index.
--  * Columns holding identifiers or hashes from elsewhere (Drive ids, MD5, HMACs) use a binary collation: they are case-sensitive.

create table events (
  id char(36) not null default (uuid()),
  slug varchar(191) not null,
  title varchar(300) not null,
  event_date date null,
  description text not null default (''),
  created_at datetime(3) not null default current_timestamp(3),
  primary key (id),
  unique key events_slug_uq (slug)
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

create table albums (
  id char(36) not null default (uuid()),
  event_id char(36) not null,
  slug varchar(191) not null,
  title varchar(300) not null,
  -- public: anyone can browse it. match_only: a photo is shown only to a visitor whose search matched it. hidden: admins only.
  visibility varchar(20) not null default 'public',
  face_search tinyint(1) not null default 1,
  sort int not null default 0,
  created_at datetime(3) not null default current_timestamp(3),
  primary key (id),
  unique key albums_event_slug_uq (event_id, slug),
  key albums_event_idx (event_id, sort),
  constraint albums_event_fk foreign key (event_id) references events(id) on delete cascade,
  constraint albums_visibility_ck check (visibility in ('public', 'match_only', 'hidden'))
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

create table photos (
  id char(36) not null default (uuid()),
  album_id char(36) not null,
  content_hash varchar(64) collate utf8mb4_bin not null,   -- SHA-256 of the original bytes: exact duplicate detection
  dhash varchar(32) collate utf8mb4_bin null,              -- 64-bit difference hash: near-duplicate detection
  original_name varchar(300) not null default '',
  caption varchar(300) not null default '',
  width int not null,
  height int not null,
  bytes int not null,
  status varchar(20) not null default 'pending',
  face_count int not null default 0,
  error text null,
  indexed_at datetime(3) null,
  created_at datetime(3) not null default current_timestamp(3),
  -- Phase 3: provenance, originals, metadata, publication
  source varchar(10) not null default 'upload',
  mime_type varchar(100) null,
  original_bytes bigint null,
  original_width int null,
  original_height int null,
  taken_at datetime(3) null,
  metadata json not null default (json_object()),          -- camera, format, orientation. Never GPS.
  published tinyint(1) not null default 1,                 -- false keeps it admin-only
  archived_at datetime(3) null,
  updated_at datetime(3) not null default current_timestamp(3),
  primary key (id),
  unique key photos_content_hash_uq (content_hash),
  key photos_album_idx (album_id, created_at, id),
  key photos_status_idx (status),
  key photos_published_idx (album_id, published, created_at, id),
  key photos_source_idx (source),
  key photos_created_idx (created_at, id),
  constraint photos_album_fk foreign key (album_id) references albums(id) on delete cascade,
  constraint photos_status_ck check (status in ('pending', 'processing', 'indexed', 'no_faces', 'failed', 'excluded')),
  constraint photos_source_ck check (source in ('upload', 'drive'))
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

create table bio_faces (
  id char(36) not null default (uuid()),
  photo_id char(36) not null,
  face_no int not null,
  box json not null,                                       -- [x, y, w, h] in the stored image's pixels
  det_score double not null,
  quality double not null,                                 -- 0..1 heuristic from size and sharpness
  model varchar(100) not null,
  key_id int not null,
  embedding_enc varbinary(1024) not null,                  -- AES-256-GCM(iv | tag | float32[128]), bound to (id, photo_id)
  created_at datetime(3) not null default current_timestamp(3),
  primary key (id),
  unique key bio_faces_photo_face_uq (photo_id, face_no),
  key bio_faces_created_idx (created_at),
  constraint bio_faces_photo_fk foreign key (photo_id) references photos(id) on delete cascade
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

-- Bumped whenever faces change so every server process can tell that its in-memory index is stale.
create table bio_index_state (
  id int not null,
  version bigint not null,
  primary key (id),
  constraint bio_index_state_one_ck check (id = 1)
) engine=InnoDB;
insert into bio_index_state (id, version) values (1, 1);

create table consent_records (
  id char(36) not null default (uuid()),
  token_hash varchar(128) collate utf8mb4_bin not null,   -- HMAC of the browser's consent token; the token itself is never stored
  purpose varchar(40) not null default 'face_search',
  policy_version varchar(40) not null,
  age_confirmed tinyint(1) not null,
  ip_hash varchar(128) collate utf8mb4_bin not null,
  granted_at datetime(3) not null default current_timestamp(3),
  withdrawn_at datetime(3) null,
  primary key (id),
  key consent_granted_idx (granted_at)
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

create table search_sessions (
  id char(36) not null default (uuid()),
  token_hash varchar(128) collate utf8mb4_bin not null,
  consent_id char(36) null,
  status varchar(20) not null default 'queued',
  stage varchar(20) not null default 'queued',
  progress int not null default 0,
  error_code varchar(40) null,
  issues json not null default (json_array()),
  result_count int not null default 0,
  possible_count int not null default 0,
  best_score double null,
  selfie_hmac varchar(128) collate utf8mb4_bin null,       -- keyed hash of the selfie bytes for request de-duplication; removed with the session
  ip_hash varchar(128) collate utf8mb4_bin not null,
  timings json not null default (json_object()),
  created_at datetime(3) not null default current_timestamp(3),
  completed_at datetime(3) null,
  expires_at datetime(3) not null,
  deleted_at datetime(3) null,
  primary key (id),
  key search_sessions_created_idx (created_at),
  key search_sessions_expires_idx (deleted_at, expires_at),
  key search_sessions_dedupe_idx (selfie_hmac),
  constraint search_sessions_consent_fk foreign key (consent_id) references consent_records(id) on delete set null,
  constraint search_sessions_status_ck check (status in ('queued', 'processing', 'completed', 'no_match', 'no_face', 'rejected', 'failed', 'deleted', 'expired'))
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

create table bio_search_results (
  session_id char(36) not null,
  photo_id char(36) not null,
  face_id char(36) null,
  score double not null,
  tier varchar(10) not null,
  `rank` int not null,
  duplicates int not null default 0,
  primary key (session_id, photo_id),
  key bio_search_results_rank_idx (session_id, `rank`),
  key bio_search_results_photo_idx (photo_id),
  constraint bio_search_results_session_fk foreign key (session_id) references search_sessions(id) on delete cascade,
  constraint bio_search_results_photo_fk foreign key (photo_id) references photos(id) on delete cascade,
  constraint bio_search_results_face_fk foreign key (face_id) references bio_faces(id) on delete set null,
  constraint bio_search_results_tier_ck check (tier in ('strong', 'likely', 'possible'))
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

create table download_events (
  id bigint not null auto_increment,
  session_id char(36) null,
  kind varchar(10) not null,
  photo_count int not null,
  bytes bigint not null default 0,
  ip_hash varchar(128) collate utf8mb4_bin not null,
  created_at datetime(3) not null default current_timestamp(3),
  primary key (id),
  key download_events_created_idx (created_at),
  constraint download_events_session_fk foreign key (session_id) references search_sessions(id) on delete set null,
  constraint download_events_kind_ck check (kind in ('single', 'zip'))
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

-- Background jobs. status 'failed' after max_attempts is the dead-letter state: kept, visible in the admin, retryable by hand.
create table jobs (
  id bigint not null auto_increment,
  type varchar(40) not null,
  payload json not null default (json_object()),
  status varchar(10) not null default 'queued',
  priority int not null default 0,
  attempts int not null default 0,
  max_attempts int not null default 3,
  run_after datetime(3) not null default current_timestamp(3),
  locked_at datetime(3) null,
  error text null,
  duration_ms int null,
  created_at datetime(3) not null default current_timestamp(3),
  finished_at datetime(3) null,
  stage varchar(40) null,
  dedupe_key varchar(191) collate utf8mb4_bin null,
  lane varchar(5) not null default 'cpu',
  -- One live (queued or running) job per dedupe_key: what PostgreSQL did with a partial unique index.
  dedupe_live varchar(191) collate utf8mb4_bin generated always as (case when status in ('queued', 'running') then dedupe_key end) stored,
  primary key (id),
  unique key jobs_dedupe_uq (dedupe_live),
  key jobs_pick_idx (status, priority desc, run_after, id),
  key jobs_lane_pick_idx (lane, status, priority desc, run_after, id),
  key jobs_type_idx (type, status),
  constraint jobs_status_ck check (status in ('queued', 'running', 'done', 'failed')),
  constraint jobs_lane_ck check (lane in ('cpu', 'io'))
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

create table audit_log (
  id bigint not null auto_increment,
  actor varchar(191) not null,
  action varchar(100) not null,
  target varchar(191) null,
  detail json not null default (json_object()),
  created_at datetime(3) not null default current_timestamp(3),
  primary key (id),
  key audit_created_idx (created_at),
  key audit_action_idx (action, created_at)
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

-- ---------- Phase 3: settings (non-secret) ----------
create table app_settings (
  `key` varchar(100) not null,
  value json not null,
  updated_at datetime(3) not null default current_timestamp(3),
  primary key (`key`)
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

-- ---------- Google credentials (secret parts encrypted by the application, AES-256-GCM) ----------
create table sec_integration_credentials (
  provider varchar(20) not null,
  project_id varchar(100) not null default '',
  client_id varchar(300) not null,
  client_secret_enc varbinary(1024) not null,              -- AAD = 'google:client_secret'
  redirect_uri varchar(500) not null,
  root_folder_id varchar(191) collate utf8mb4_bin not null default '',
  key_id int not null,
  updated_at datetime(3) not null default current_timestamp(3),
  primary key (provider),
  constraint sec_credentials_provider_ck check (provider in ('google'))
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

create table drive_connections (
  id char(36) not null default (uuid()),
  status varchar(20) not null,
  account_email varchar(320) null,
  account_name varchar(300) null,
  scopes json not null default (json_array()),
  root_folder_id varchar(191) collate utf8mb4_bin null,
  root_folder_name varchar(300) null,
  connected_at datetime(3) not null default current_timestamp(3),
  disconnected_at datetime(3) null,
  last_checked_at datetime(3) null,
  last_error text null,
  -- At most one live connection.
  live_key tinyint generated always as (case when status <> 'disconnected' then 1 end) stored,
  primary key (id),
  unique key drive_connections_live_uq (live_key),
  constraint drive_connections_status_ck check (status in ('connected', 'needs_reauth', 'disconnected'))
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

create table sec_drive_tokens (
  connection_id char(36) not null,
  refresh_token_enc varbinary(4096) not null,              -- AAD = 'drive:refresh:<connection id>'
  access_token_enc varbinary(8192) null,                   -- AAD = 'drive:access:<connection id>'
  access_expires_at datetime(3) null,
  key_id int not null,
  updated_at datetime(3) not null default current_timestamp(3),
  primary key (connection_id),
  constraint sec_drive_tokens_conn_fk foreign key (connection_id) references drive_connections(id) on delete cascade
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

-- Single-use OAuth state for the authorization redirect (PKCE verifier encrypted).
create table sec_oauth_states (
  state_hash varchar(128) collate utf8mb4_bin not null,
  verifier_enc varbinary(1024) not null,
  scopes json not null,
  created_at datetime(3) not null default current_timestamp(3),
  expires_at datetime(3) not null,
  primary key (state_hash)
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

-- ---------- Drive folders mapped to albums ----------
create table drive_folders (
  id char(36) not null default (uuid()),
  connection_id char(36) not null,
  drive_folder_id varchar(191) collate utf8mb4_bin not null,
  name varchar(300) not null,
  path text not null default (''),
  album_id char(36) null,
  include_subfolders tinyint(1) not null default 1,
  enabled tinyint(1) not null default 1,
  last_synced_at datetime(3) null,
  last_error text null,
  created_at datetime(3) not null default current_timestamp(3),
  primary key (id),
  unique key drive_folders_conn_folder_uq (connection_id, drive_folder_id),
  key drive_folders_album_idx (album_id),
  constraint drive_folders_conn_fk foreign key (connection_id) references drive_connections(id) on delete cascade,
  constraint drive_folders_album_fk foreign key (album_id) references albums(id) on delete set null
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

-- Saved Changes API page token: incremental sync resumes from here.
create table drive_sync_cursors (
  connection_id char(36) not null,
  page_token varchar(500) collate utf8mb4_bin not null,
  updated_at datetime(3) not null default current_timestamp(3),
  primary key (connection_id),
  constraint drive_sync_cursors_conn_fk foreign key (connection_id) references drive_connections(id) on delete cascade
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

-- One row per synchronization run (DRIVE_DISCOVERY).
create table drive_sync_jobs (
  id bigint not null auto_increment,
  connection_id char(36) null,
  mode varchar(10) not null,
  `trigger` varchar(20) not null,
  status varchar(10) not null default 'running',
  files_seen int not null default 0,
  files_new int not null default 0,
  files_updated int not null default 0,
  files_removed int not null default 0,
  files_skipped int not null default 0,
  api_calls int not null default 0,
  error text null,
  started_at datetime(3) not null default current_timestamp(3),
  finished_at datetime(3) null,
  duration_ms int null,
  primary key (id),
  key drive_sync_jobs_started_idx (started_at desc),
  key drive_sync_jobs_conn_idx (connection_id, started_at),
  constraint drive_sync_jobs_conn_fk foreign key (connection_id) references drive_connections(id) on delete set null,
  constraint drive_sync_jobs_mode_ck check (mode in ('changes', 'full')),
  constraint drive_sync_jobs_trigger_ck check (`trigger` in ('manual', 'schedule', 'reconcile', 'initial')),
  constraint drive_sync_jobs_status_ck check (status in ('running', 'done', 'failed'))
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

-- Every Drive file AJM knows about, and what happened to it. Unique per Drive file: no duplicate imports.
create table drive_files (
  id char(36) not null default (uuid()),
  connection_id char(36) not null,
  drive_file_id varchar(191) collate utf8mb4_bin not null,
  folder_id char(36) null,
  name varchar(300) not null default '',
  mime_type varchar(100) not null default '',
  size bigint null,
  md5 varchar(32) collate utf8mb4_bin null,
  modified_time datetime(3) null,
  drive_meta json not null default (json_object()),        -- width, height, capture time, camera, parents (no location)
  status varchar(20) not null default 'queued',
  stage varchar(40) null,
  photo_id char(36) null,
  duplicate_of char(36) null,
  error text null,
  attempts int not null default 0,
  discovered_at datetime(3) not null default current_timestamp(3),
  imported_at datetime(3) null,
  removed_at datetime(3) null,
  updated_at datetime(3) not null default current_timestamp(3),
  primary key (id),
  unique key drive_files_conn_file_uq (connection_id, drive_file_id),
  key drive_files_status_idx (status),
  key drive_files_folder_idx (folder_id),
  key drive_files_photo_idx (photo_id),
  key drive_files_md5_idx (md5),
  key drive_files_updated_idx (updated_at),
  constraint drive_files_conn_fk foreign key (connection_id) references drive_connections(id) on delete cascade,
  constraint drive_files_folder_fk foreign key (folder_id) references drive_folders(id) on delete set null,
  constraint drive_files_photo_fk foreign key (photo_id) references photos(id) on delete set null,
  constraint drive_files_dup_fk foreign key (duplicate_of) references photos(id) on delete set null,
  constraint drive_files_status_ck check (status in ('queued', 'downloading', 'processing', 'imported', 'duplicate', 'unsupported', 'too_large', 'invalid', 'failed', 'removed'))
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

-- Structured log of pipeline events (no secrets, no tokens).
create table photo_sync_logs (
  id bigint not null auto_increment,
  sync_job_id bigint null,
  drive_file_id varchar(191) collate utf8mb4_bin null,
  photo_id char(36) null,
  level varchar(5) not null,
  event varchar(60) not null,
  message text not null,
  detail json not null default (json_object()),
  created_at datetime(3) not null default current_timestamp(3),
  primary key (id),
  key photo_sync_logs_created_idx (created_at desc),
  key photo_sync_logs_level_idx (level, created_at desc),
  constraint photo_sync_logs_job_fk foreign key (sync_job_id) references drive_sync_jobs(id) on delete set null,
  constraint photo_sync_logs_level_ck check (level in ('info', 'warn', 'error'))
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;
