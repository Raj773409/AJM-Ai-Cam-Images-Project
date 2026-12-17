-- Run once on a production PostgreSQL server, as the database owner, after the app has migrated.
-- The web app connects as ajm_app. Only that role may touch the biometric schema. Nobody else
-- (reporting tools, read replicas used for analytics, PUBLIC) can read face templates or match scores.
-- Replace the passwords, or use your platform's IAM authentication instead.

create role ajm_app login password 'change-me';
create role ajm_readonly login password 'change-me';

revoke all on schema biometric from public;
revoke all on all tables in schema biometric from public;

grant usage on schema public to ajm_app, ajm_readonly;
grant select, insert, update, delete on all tables in schema public to ajm_app;
grant usage, select on all sequences in schema public to ajm_app;
grant select on events, albums, photos, download_events, jobs to ajm_readonly;

grant usage on schema biometric to ajm_app;
grant select, insert, update, delete on all tables in schema biometric to ajm_app;
alter default privileges in schema biometric revoke all on tables from public;

-- Phase 3: Google OAuth client secret, refresh/access tokens and OAuth state. App role only.
revoke all on schema secure from public;
revoke all on all tables in schema secure from public;
grant usage on schema secure to ajm_app;
grant select, insert, update, delete on all tables in schema secure to ajm_app;
alter default privileges in schema secure revoke all on tables from public;
grant select on drive_folders, drive_sync_jobs, drive_files to ajm_readonly;
