-- AJM Phase 2: events, albums, photos, face index, search sessions, consent, downloads, jobs.
-- Biometric data (face templates and match scores) lives only in the "biometric" schema.
-- On a real PostgreSQL server, run db/roles.sql after migrating so that only the face service role can read it.

create schema if not exists biometric;

create table events (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  title text not null,
  event_date date,
  description text not null default '',
  created_at timestamptz not null default now()
);

create table albums (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  slug text not null,
  title text not null,
  -- public: anyone can browse it. match_only: a photo is shown only to a visitor whose search matched it. hidden: admins only.
  visibility text not null default 'public' check (visibility in ('public', 'match_only', 'hidden')),
  face_search boolean not null default true,
  sort integer not null default 0,
  created_at timestamptz not null default now(),
  unique (event_id, slug)
);
create index albums_event_idx on albums (event_id, sort);

create table photos (
  id uuid primary key default gen_random_uuid(),
  album_id uuid not null references albums(id) on delete cascade,
  content_hash text not null unique,          -- SHA-256 of the uploaded bytes: exact duplicate detection
  dhash text,                                 -- 64-bit difference hash: near-duplicate detection
  original_name text not null default '',
  caption text not null default '',
  width integer not null,
  height integer not null,
  bytes integer not null,
  status text not null default 'pending' check (status in ('pending', 'processing', 'indexed', 'no_faces', 'failed', 'excluded')),
  face_count integer not null default 0,
  error text,
  indexed_at timestamptz,
  created_at timestamptz not null default now()
);
create index photos_album_idx on photos (album_id, created_at, id);
create index photos_status_idx on photos (status);

create table biometric.faces (
  id uuid primary key default gen_random_uuid(),
  photo_id uuid not null references photos(id) on delete cascade,
  face_no integer not null,
  box real[] not null,                        -- x, y, w, h in the stored image's pixels
  det_score real not null,
  quality real not null,                      -- 0..1 heuristic from size and sharpness
  model text not null,
  key_id integer not null,
  embedding_enc bytea not null,               -- AES-256-GCM(iv | tag | float32[128]), bound to (id, photo_id)
  created_at timestamptz not null default now(),
  unique (photo_id, face_no)
);
create index faces_photo_idx on biometric.faces (photo_id);

-- Bumped whenever faces change so every server process can tell that its in-memory index is stale.
create table biometric.index_state (
  id integer primary key check (id = 1),
  version bigint not null
);
insert into biometric.index_state (id, version) values (1, 1);

create table consent_records (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null,                   -- HMAC of the browser's consent token; the token itself is never stored
  purpose text not null default 'face_search',
  policy_version text not null,
  age_confirmed boolean not null,
  ip_hash text not null,
  granted_at timestamptz not null default now(),
  withdrawn_at timestamptz
);
create index consent_granted_idx on consent_records (granted_at);

create table search_sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null,
  consent_id uuid references consent_records(id) on delete set null,
  status text not null default 'queued' check (status in ('queued', 'processing', 'completed', 'no_match', 'no_face', 'rejected', 'failed', 'deleted', 'expired')),
  stage text not null default 'queued',
  progress integer not null default 0,
  error_code text,
  issues text[] not null default '{}',
  result_count integer not null default 0,
  possible_count integer not null default 0,
  best_score real,
  selfie_hmac text,                           -- keyed hash of the selfie bytes for request de-duplication; removed with the session
  ip_hash text not null,
  timings jsonb not null default '{}',
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  expires_at timestamptz not null,
  deleted_at timestamptz
);
create index search_sessions_created_idx on search_sessions (created_at);
create index search_sessions_expires_idx on search_sessions (expires_at) where deleted_at is null;
create index search_sessions_dedupe_idx on search_sessions (selfie_hmac) where selfie_hmac is not null;

create table biometric.search_results (
  session_id uuid not null references search_sessions(id) on delete cascade,
  photo_id uuid not null references photos(id) on delete cascade,
  face_id uuid references biometric.faces(id) on delete set null,
  score real not null,
  tier text not null check (tier in ('strong', 'likely', 'possible')),
  rank integer not null,
  duplicates integer not null default 0,
  primary key (session_id, photo_id)
);
create index search_results_rank_idx on biometric.search_results (session_id, rank);
create index search_results_photo_idx on biometric.search_results (photo_id);

create table download_events (
  id bigserial primary key,
  session_id uuid references search_sessions(id) on delete set null,
  kind text not null check (kind in ('single', 'zip')),
  photo_count integer not null,
  bytes bigint not null default 0,
  ip_hash text not null,
  created_at timestamptz not null default now()
);
create index download_events_created_idx on download_events (created_at);

create table jobs (
  id bigserial primary key,
  type text not null,
  payload jsonb not null default '{}',
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  priority integer not null default 0,
  attempts integer not null default 0,
  max_attempts integer not null default 3,
  run_after timestamptz not null default now(),
  locked_at timestamptz,
  error text,
  duration_ms integer,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index jobs_pick_idx on jobs (status, priority desc, run_after, id);

create table audit_log (
  id bigserial primary key,
  actor text not null,
  action text not null,
  target text,
  detail jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index audit_created_idx on audit_log (created_at);
