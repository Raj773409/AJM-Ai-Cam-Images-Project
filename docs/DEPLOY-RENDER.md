# Deploying AJM Christmas Memories on Render

`render.yaml` sets up two services:

| Service | What it runs | Plan in render.yaml | Disk |
|---|---|---|---|
| `ajm-photos` (web) | Website, API, face indexing, Google Drive sync | Standard (2 GB RAM) | 20 GB at `/var/data` for photos |
| `ajm-mysql` (private) | MySQL 8.4, reachable only by the web service | Starter | 10 GB at `/var/lib/mysql` |

Both use paid plans, because persistent disks aren't available on Render's free plan. You can resize the disks later; they can grow but not shrink.

## 1. Put the code on GitHub

Render deploys from a Git repository. Git is not installed on this PC.

1. Install Git: https://git-scm.com/download/win
2. Create an **empty private repository** on GitHub, for example `ajm-photos`.
3. In this folder, run:

   ```powershell
   git init
   git add .
   git commit -m "AJM Christmas Memories"
   git branch -M main
   git remote add origin https://github.com/<you>/ajm-photos.git
   git push -u origin main
   ```

`.gitignore` keeps these out of the repository: `.env.local` (secrets), `.data/` (local database files and photos), `node_modules`, the face models (downloaded during the Render build) and build output. Run `git status` before the commit and check that none of them is listed.

## 2. Create the services

1. On Render, go to **New → Blueprint** and choose the repository. Render reads `render.yaml`.
2. Render asks for two values:
   - `ADMIN_PASSWORD`: the team dashboard password. Use a long one.
   - `PUBLIC_BASE_URL`: leave it empty to use `https://ajm-photos.onrender.com`. If you add your own domain later, set it to that address, e.g. `https://photos.example.org`.
3. Click **Apply**. MySQL starts first. The web service then installs packages, downloads the face models, builds, and starts. It runs its database migrations on first start.

Render creates `BIOMETRIC_KEY`, `SESSION_SECRET`, `INTEGRATION_KEY` and the MySQL passwords itself. **Never change or delete them afterwards:**

- A new `BIOMETRIC_KEY` makes every stored face template unreadable, and every photo would have to be indexed again.
- A new `INTEGRATION_KEY` means saving the Google credentials and connecting Drive again.

The deploy is live when `https://<your-service>.onrender.com/api/health` shows `{"ok":true}`.

## 3. Reconnect Google Drive

The live site starts with an empty database. Your local photos, face data and Drive connection stay on this PC.

1. Sign in at `/admin`, then open **API credentials**. The page shows the site's callback address:
   `https://<your-service>.onrender.com/api/admin/integrations/google/callback`
2. In Google Cloud Console, go to **APIs & Services → Credentials → your OAuth client**. Under **Authorized redirect URIs**, add that address and save.
3. Back in the dashboard, enter the client ID and secret, then go to **Google Drive → Connect** and choose the photo folder.

Drive sync then imports and indexes every photo automatically.

## 4. Create events and QR codes

- Create events and albums under **Event folders**, or let the Drive auto-mapping create them.
- Generate QR codes under **Phones & QR codes**. On the https site, phones open the live camera inside the page, with a permission prompt, for both selfies and the connected-phone camera.

## Optional settings (Environment tab on the web service)

| Variable | Default | Meaning |
|---|---|---|
| `MATCH_THRESHOLD` | 0.42 | Face match threshold. Higher means fewer but surer matches. Also used for person grouping. |
| `SEARCH_RETENTION_HOURS` | 24 | How long a visitor's match list is kept |
| `MAX_UPLOAD_MB` | 40 | Largest photo accepted from uploads and phones |
| `RATE_SEARCH_MAX` | 6 | Selfie searches per visitor per 15 minutes |
| `DB_SSL` | require | `verify` if you move to a managed MySQL with a trusted certificate. Add `DB_SSL_CA` for the provider's CA. |

## Using a managed MySQL instead

For example Aiven or another provider. Remove the `ajm-mysql` service and the `DB_*` variables from `render.yaml`. Then set `DATABASE_URL=mysql://user:password@host:port/ajm` and `DB_SSL=verify`, plus `DB_SSL_CA` if the provider gives you a CA certificate.

## Backups

- Render's disk snapshots cover both disks: the photos and the MySQL data.
- For a database dump, open the `ajm-mysql` **Shell** and run:
  `mysqldump -u root -p"$MYSQL_ROOT_PASSWORD" --single-transaction ajm > /var/lib/mysql/backup.sql`
- Photos synced from Google Drive can always be imported again from Drive.
