-- QR codes made in the team dashboard.
--   selfie: opens the photo finder on a phone (consent, then the camera).
--   upload: "connect a phone": phones that scan it can take event photos and upload them into one album.
-- The upload token is never stored: it is HMAC(session secret, 'qr:' || id), so the dashboard can show
-- the same QR again and revoking the row switches it off everywhere.
create table qr_links (
  id char(36) not null,
  kind varchar(10) not null,
  label varchar(200) not null default '',
  album_id char(36) null,
  require_review tinyint(1) not null default 1,            -- upload: photos stay unpublished until the team publishes them
  show_on_site tinyint(1) not null default 0,              -- shown on the public website (home and photo finder)
  max_uploads int null,
  uploads int not null default 0,
  scans int not null default 0,
  expires_at datetime(3) null,
  revoked_at datetime(3) null,
  created_at datetime(3) not null default current_timestamp(3),
  primary key (id),
  key qr_links_kind_idx (kind, revoked_at),
  constraint qr_links_album_fk foreign key (album_id) references albums(id) on delete cascade,
  constraint qr_links_kind_ck check (kind in ('selfie', 'upload'))
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

-- Phones connected through an upload QR. No personal data: a name the person typed (optional) and a short device label.
create table qr_devices (
  id char(36) not null,
  link_id char(36) not null,
  name varchar(80) not null default '',
  device varchar(80) not null default '',
  uploads int not null default 0,
  bytes bigint not null default 0,
  revoked_at datetime(3) null,
  first_seen datetime(3) not null default current_timestamp(3),
  last_seen datetime(3) not null default current_timestamp(3),
  primary key (id),
  key qr_devices_link_idx (link_id, last_seen),
  constraint qr_devices_link_fk foreign key (link_id) references qr_links(id) on delete cascade
) engine=InnoDB default charset=utf8mb4 collate=utf8mb4_0900_ai_ci;

alter table photos drop check photos_source_ck;
alter table photos add constraint photos_source_ck check (source in ('upload', 'drive', 'mobile'));
alter table photos add column device_id char(36) null, add key photos_device_idx (device_id);
