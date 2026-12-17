-- AJM Phase 4: admin command center, role-based access, visitors, CRM, enquiries, download analytics,
-- notifications and reports. Extends the existing tables with new columns only: nothing is dropped or recreated.

-- ---------------------------------------------------------------- staff accounts and access control
create table admin_roles (
  id varchar(30) not null,
  name varchar(60) not null,
  description varchar(300) not null default '',
  rank_order int not null default 0,
  locked tinyint(1) not null default 0,                    -- super_admin: its permissions cannot be edited
  primary key (id)
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

create table admin_permissions (
  id varchar(60) not null,
  module varchar(40) not null,
  description varchar(300) not null,
  primary key (id)
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

create table admin_role_permissions (
  role_id varchar(30) not null,
  permission_id varchar(60) not null,
  primary key (role_id, permission_id),
  constraint arp_role_fk foreign key (role_id) references admin_roles(id) on delete cascade,
  constraint arp_perm_fk foreign key (permission_id) references admin_permissions(id) on delete cascade
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

create table admin_users (
  id char(36) not null default (uuid()),
  email varchar(320) not null,
  name varchar(120) not null default '',
  role_id varchar(30) not null,
  password_hash varchar(255) not null,                     -- scrypt, salted; never returned by any API
  status varchar(10) not null default 'active',
  must_change_password tinyint(1) not null default 0,
  failed_logins int not null default 0,
  locked_until datetime(3) null,
  last_login_at datetime(3) null,
  password_changed_at datetime(3) null,
  created_by char(36) null,
  created_at datetime(3) not null default current_timestamp(3),
  updated_at datetime(3) not null default current_timestamp(3),
  primary key (id),
  unique key admin_users_email_uq (email),
  key admin_users_role_idx (role_id),
  constraint admin_users_role_fk foreign key (role_id) references admin_roles(id),
  constraint admin_users_status_ck check (status in ('active', 'disabled'))
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

-- Events an EVENT MANAGER may work on.
create table admin_user_events (
  user_id char(36) not null,
  event_id char(36) not null,
  primary key (user_id, event_id),
  key aue_event_idx (event_id),
  constraint aue_user_fk foreign key (user_id) references admin_users(id) on delete cascade,
  constraint aue_event_fk foreign key (event_id) references events(id) on delete cascade
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

-- Server-side sessions. The browser holds a random token; only its SHA-256 is stored.
create table admin_sessions (
  id varchar(64) collate utf8mb4_bin not null,
  user_id char(36) not null,
  csrf_hash varchar(64) collate utf8mb4_bin not null,
  ip_hash varchar(128) collate utf8mb4_bin not null default '',
  user_agent varchar(200) not null default '',
  created_at datetime(3) not null default current_timestamp(3),
  last_seen_at datetime(3) not null default current_timestamp(3),
  expires_at datetime(3) not null,
  revoked_at datetime(3) null,
  primary key (id),
  key admin_sessions_user_idx (user_id, revoked_at),
  key admin_sessions_expires_idx (expires_at),
  constraint admin_sessions_user_fk foreign key (user_id) references admin_users(id) on delete cascade
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

-- Activity log: who did what, to what, and whether it was allowed. Never holds secrets or biometric data.
alter table audit_log
  add column actor_id char(36) null after actor,
  add column status varchar(10) not null default 'success' after detail,
  add column ip_hash varchar(128) collate utf8mb4_bin null after status,
  add key audit_actor_idx (actor_id, created_at),
  add key audit_status_idx (status, created_at);

-- ---------------------------------------------------------------- events and albums
alter table events
  add column end_date date null after event_date,
  add column category varchar(60) not null default '' after end_date,
  add column location varchar(300) not null default '' after category,
  add column status varchar(12) not null default 'published' after description,
  add column cover_photo_id char(36) null after status,
  add column archived_at datetime(3) null,
  add column updated_at datetime(3) not null default current_timestamp(3),
  add column created_by char(36) null,
  add key events_date_idx (event_date),
  add key events_status_idx (status, event_date),
  add key events_category_idx (category),
  add constraint events_cover_fk foreign key (cover_photo_id) references photos(id) on delete set null,
  add constraint events_status_ck check (status in ('draft', 'published', 'archived'));

alter table albums
  add column description text not null default ('') after title,
  add column published tinyint(1) not null default 1 after face_search,
  add column cover_photo_id char(36) null after published,
  add column updated_at datetime(3) not null default current_timestamp(3),
  add constraint albums_cover_fk foreign key (cover_photo_id) references photos(id) on delete set null;

-- ---------------------------------------------------------------- visitors (first-party, no facial identity)
-- A visitor is a random id in a first-party cookie. Name, email and phone exist only on CRM contacts,
-- and only when the person typed them into a form. Face searches are never linked to a visitor's identity.
create table visitors (
  id char(36) not null,
  first_seen_at datetime(3) not null default current_timestamp(3),
  last_seen_at datetime(3) not null default current_timestamp(3),
  visits int not null default 1,
  events_browsed int not null default 0,
  searches int not null default 0,
  downloads int not null default 0,
  enquiries int not null default 0,
  device varchar(40) not null default '',                  -- coarse: "Mobile · Chrome"; never the full user agent
  contact_id char(36) null,
  assigned_to char(36) null,
  anonymized_at datetime(3) null,
  primary key (id),
  key visitors_last_seen_idx (last_seen_at),
  key visitors_first_seen_idx (first_seen_at),
  key visitors_contact_idx (contact_id),
  constraint visitors_assigned_fk foreign key (assigned_to) references admin_users(id) on delete set null
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

create table visitor_activity (
  id bigint not null auto_increment,
  visitor_id char(36) not null,
  kind varchar(20) not null,                               -- visit, browse_event, search, download, enquiry
  event_id char(36) null,
  album_id char(36) null,
  detail json not null default (json_object()),            -- counts and outcomes only
  created_at datetime(3) not null default current_timestamp(3),
  primary key (id),
  key visitor_activity_visitor_idx (visitor_id, created_at),
  key visitor_activity_kind_idx (kind, created_at),
  key visitor_activity_event_idx (event_id, created_at),
  constraint visitor_activity_visitor_fk foreign key (visitor_id) references visitors(id) on delete cascade,
  constraint visitor_activity_event_fk foreign key (event_id) references events(id) on delete set null,
  constraint visitor_activity_album_fk foreign key (album_id) references albums(id) on delete set null,
  constraint visitor_activity_kind_ck check (kind in ('visit', 'browse_event', 'search', 'download', 'enquiry'))
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

-- ---------------------------------------------------------------- CRM
create table crm_contacts (
  id char(36) not null default (uuid()),
  name varchar(160) not null default '',
  email varchar(320) null,
  phone varchar(40) null,
  source varchar(20) not null default 'manual',
  preferred_channel varchar(10) not null default 'email',
  contact_consent tinyint(1) not null default 0,           -- may we contact them about ministry news/events
  consent_at datetime(3) null,
  tags json not null default (json_array()),
  status varchar(10) not null default 'active',
  assigned_to char(36) null,
  created_by char(36) null,
  anonymized_at datetime(3) null,
  created_at datetime(3) not null default current_timestamp(3),
  updated_at datetime(3) not null default current_timestamp(3),
  primary key (id),
  key crm_contacts_email_idx (email),
  key crm_contacts_name_idx (name),
  key crm_contacts_assigned_idx (assigned_to),
  key crm_contacts_created_idx (created_at),
  constraint crm_contacts_assigned_fk foreign key (assigned_to) references admin_users(id) on delete set null,
  constraint crm_contacts_source_ck check (source in ('manual', 'enquiry', 'visitor', 'import')),
  constraint crm_contacts_channel_ck check (preferred_channel in ('email', 'phone', 'none')),
  constraint crm_contacts_status_ck check (status in ('active', 'archived'))
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

alter table visitors add constraint visitors_contact_fk foreign key (contact_id) references crm_contacts(id) on delete set null;

-- Every consent given or withdrawn for contact (separate from the face-search consent_records).
create table crm_consents (
  id bigint not null auto_increment,
  contact_id char(36) null,
  visitor_id char(36) null,
  purpose varchar(30) not null default 'contact',
  granted tinyint(1) not null,
  source varchar(30) not null,                             -- enquiry_form, staff, withdrawal
  policy_version varchar(40) not null default '',
  recorded_by char(36) null,
  created_at datetime(3) not null default current_timestamp(3),
  primary key (id),
  key crm_consents_contact_idx (contact_id, created_at),
  key crm_consents_visitor_idx (visitor_id, created_at),
  constraint crm_consents_contact_fk foreign key (contact_id) references crm_contacts(id) on delete cascade,
  constraint crm_consents_visitor_fk foreign key (visitor_id) references visitors(id) on delete cascade
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

create table enquiries (
  id char(36) not null default (uuid()),
  seq bigint not null auto_increment,                      -- shown as ENQ-00042
  source varchar(20) not null,
  name varchar(160) not null default '',
  email varchar(320) null,
  phone varchar(40) null,
  subject varchar(200) not null default '',
  message text not null,
  event_id char(36) null,
  contact_id char(36) null,
  visitor_id char(36) null,
  priority varchar(10) not null default 'normal',
  status varchar(15) not null default 'new',
  assigned_to char(36) null,
  follow_up_at datetime(3) null,
  contact_consent tinyint(1) not null default 0,
  created_by char(36) null,                                -- staff member who logged it; null = website form
  created_at datetime(3) not null default current_timestamp(3),
  updated_at datetime(3) not null default current_timestamp(3),
  closed_at datetime(3) null,
  primary key (id),
  unique key enquiries_seq_uq (seq),
  key enquiries_status_idx (status, created_at),
  key enquiries_assigned_idx (assigned_to, status),
  key enquiries_followup_idx (follow_up_at),
  key enquiries_created_idx (created_at),
  key enquiries_contact_idx (contact_id),
  constraint enquiries_event_fk foreign key (event_id) references events(id) on delete set null,
  constraint enquiries_contact_fk foreign key (contact_id) references crm_contacts(id) on delete set null,
  constraint enquiries_visitor_fk foreign key (visitor_id) references visitors(id) on delete set null,
  constraint enquiries_assigned_fk foreign key (assigned_to) references admin_users(id) on delete set null,
  constraint enquiries_source_ck check (source in ('contact_form', 'event_enquiry', 'photo_access', 'general')),
  constraint enquiries_priority_ck check (priority in ('low', 'normal', 'high', 'urgent')),
  constraint enquiries_status_ck check (status in ('new', 'contacted', 'in_progress', 'resolved', 'closed'))
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

create table enquiry_status_history (
  id bigint not null auto_increment,
  enquiry_id char(36) not null,
  from_status varchar(15) null,
  to_status varchar(15) not null,
  actor_id char(36) null,
  note varchar(500) not null default '',
  created_at datetime(3) not null default current_timestamp(3),
  primary key (id),
  key esh_enquiry_idx (enquiry_id, created_at),
  constraint esh_enquiry_fk foreign key (enquiry_id) references enquiries(id) on delete cascade,
  constraint esh_actor_fk foreign key (actor_id) references admin_users(id) on delete set null
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

-- Internal notes on a contact, an enquiry or a visitor.
create table crm_notes (
  id bigint not null auto_increment,
  contact_id char(36) null,
  enquiry_id char(36) null,
  visitor_id char(36) null,
  author_id char(36) null,
  body text not null,
  created_at datetime(3) not null default current_timestamp(3),
  primary key (id),
  key crm_notes_contact_idx (contact_id, created_at),
  key crm_notes_enquiry_idx (enquiry_id, created_at),
  key crm_notes_visitor_idx (visitor_id, created_at),
  constraint crm_notes_contact_fk foreign key (contact_id) references crm_contacts(id) on delete cascade,
  constraint crm_notes_enquiry_fk foreign key (enquiry_id) references enquiries(id) on delete cascade,
  constraint crm_notes_visitor_fk foreign key (visitor_id) references visitors(id) on delete cascade,
  -- "exactly one of contact/enquiry/visitor" is enforced by the application: MySQL does not allow CHECK
  -- constraints on columns that have cascading foreign keys.
  constraint crm_notes_author_fk foreign key (author_id) references admin_users(id) on delete set null
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

create table follow_up_tasks (
  id char(36) not null default (uuid()),
  enquiry_id char(36) null,
  contact_id char(36) null,
  title varchar(200) not null,
  due_at datetime(3) not null,
  assigned_to char(36) null,
  status varchar(10) not null default 'open',
  completed_at datetime(3) null,
  created_by char(36) null,
  created_at datetime(3) not null default current_timestamp(3),
  primary key (id),
  key follow_up_due_idx (status, due_at),
  key follow_up_assigned_idx (assigned_to, status, due_at),
  constraint follow_up_enquiry_fk foreign key (enquiry_id) references enquiries(id) on delete cascade,
  constraint follow_up_contact_fk foreign key (contact_id) references crm_contacts(id) on delete cascade,
  constraint follow_up_assigned_fk foreign key (assigned_to) references admin_users(id) on delete set null,
  constraint follow_up_status_ck check (status in ('open', 'done', 'cancelled'))
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

-- ---------------------------------------------------------------- downloads
alter table download_events
  add column visitor_id char(36) null after session_id,
  add column status varchar(10) not null default 'success' after bytes,
  add column error varchar(200) null after status,
  add key download_events_visitor_idx (visitor_id),
  add key download_events_status_idx (status, created_at),
  add constraint download_events_visitor_fk foreign key (visitor_id) references visitors(id) on delete set null;

-- One row per photo in a download, with its album and event at the time (kept if the photo is deleted later).
create table download_items (
  id bigint not null auto_increment,
  download_id bigint not null,
  photo_id char(36) null,
  album_id char(36) null,
  event_id char(36) null,
  primary key (id),
  key download_items_download_idx (download_id),
  key download_items_photo_idx (photo_id),
  key download_items_album_idx (album_id),
  key download_items_event_idx (event_id),
  constraint download_items_download_fk foreign key (download_id) references download_events(id) on delete cascade,
  constraint download_items_photo_fk foreign key (photo_id) references photos(id) on delete set null,
  constraint download_items_album_fk foreign key (album_id) references albums(id) on delete set null,
  constraint download_items_event_fk foreign key (event_id) references events(id) on delete set null
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

-- ---------------------------------------------------------------- notifications and exports
create table notifications (
  id bigint not null auto_increment,
  type varchar(30) not null,
  severity varchar(10) not null default 'info',
  title varchar(200) not null,
  body varchar(500) not null default '',
  view varchar(40) null,                                   -- admin screen to open
  target varchar(64) null,
  permission varchar(60) not null,                         -- who may see it
  dedupe_key varchar(191) collate utf8mb4_bin null,        -- one notification per incident
  created_at datetime(3) not null default current_timestamp(3),
  primary key (id),
  unique key notifications_dedupe_uq (dedupe_key),
  key notifications_created_idx (created_at),
  constraint notifications_severity_ck check (severity in ('info', 'warning', 'critical'))
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

create table notification_reads (
  notification_id bigint not null,
  user_id char(36) not null,
  read_at datetime(3) not null default current_timestamp(3),
  primary key (notification_id, user_id),
  key notification_reads_user_idx (user_id),
  constraint notification_reads_n_fk foreign key (notification_id) references notifications(id) on delete cascade,
  constraint notification_reads_user_fk foreign key (user_id) references admin_users(id) on delete cascade
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

-- Large CSV exports are built in the background and kept for a day; only their creator may download them.
create table report_exports (
  id char(36) not null default (uuid()),
  user_id char(36) not null,
  kind varchar(30) not null,
  params json not null default (json_object()),
  status varchar(10) not null default 'queued',
  row_count int null,
  bytes bigint null,
  error varchar(300) null,
  created_at datetime(3) not null default current_timestamp(3),
  finished_at datetime(3) null,
  expires_at datetime(3) null,
  primary key (id),
  key report_exports_user_idx (user_id, created_at),
  constraint report_exports_user_fk foreign key (user_id) references admin_users(id) on delete cascade,
  constraint report_exports_status_ck check (status in ('queued', 'running', 'done', 'failed'))
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

-- Helpful for the analytics screens.
alter table search_sessions add key search_sessions_status_idx (status, created_at);
alter table photos add key photos_dhash_idx (dhash);
