import { randomUUID } from "node:crypto";
import type { App } from "../app";
import { HttpError, uuidParam } from "../http";
import { DRIVE_ID, DRIVE_SCOPES, FOLDER_MIME, GoogleError, qstr, type DriveClient, type DriveFile } from "../google/client";
import { driveFor } from "./connection";
import { getSettings } from "./settings";
import { enqueueSync } from "./sync";
import { IMPORT_MIME, isSkipped } from "./common";

const folderId = (v: unknown) => {
  if (typeof v !== "string" || !DRIVE_ID.test(v)) throw new HttpError(400, "bad_folder", "That is not a valid Drive folder ID.");
  return v;
};

async function requireFolder(drive: DriveClient, id: string) {
  const f = await drive.getFile(id);
  if (f.mimeType !== FOLDER_MIME) throw new HttpError(400, "not_folder", `"${f.name}" is a file, not a folder.`);
  return f;
}

/** "Parent / Child / Folder" for display, walking up at most four levels. */
async function pathOf(drive: DriveClient, f: DriveFile) {
  const names = [f.name];
  let parent = f.parents?.[0];
  for (let i = 0; parent && i < 4; i++) {
    try {
      const p = await drive.getFile(parent);
      if (!p.parents?.length) { names.unshift(p.name === "My Drive" ? "My Drive" : p.name); break; }
      names.unshift(p.name);
      parent = p.parents[0];
    } catch { break; }
  }
  return names.join(" / ");
}

/** Folder browser: My Drive, Shared with me, shared drives, a folder's subfolders, or a name search. */
export async function browse(app: App, params: { parent?: string | null; q?: string | null; pageToken?: string | null }) {
  const { drive } = await driveFor(app);
  const base = `mimeType = '${FOLDER_MIME}' and trashed = false`;
  const parent = params.parent || "root";
  const q = (params.q || "").trim().slice(0, 100);
  let query: string;
  let current: { id: string; name: string; parentId: string | null; path: string } | null = null;
  if (q) query = `name contains ${qstr(q)} and ${base}`;
  else if (parent === "root") query = `'root' in parents and ${base}`;
  else if (parent === "shared") query = `sharedWithMe = true and ${base}`;
  else if (parent === "drives") {
    const d = await drive.sharedDrives();
    return { current: { id: "drives", name: "Shared drives", parentId: null, path: "Shared drives" }, folders: (d.drives ?? []).map((x) => ({ id: x.id, name: x.name, sharedDrive: true })), nextPageToken: null };
  } else {
    const f = await requireFolder(drive, folderId(parent));
    current = { id: f.id, name: f.name, parentId: f.parents?.[0] ?? null, path: await pathOf(drive, f) };
    query = `${qstr(f.id)} in parents and ${base}`;
  }
  const page = await drive.listFiles(query, params.pageToken || undefined, 200);
  return {
    current: current ?? { id: parent, name: q ? `Search: ${q}` : parent === "shared" ? "Shared with me" : "My Drive", parentId: null, path: "" },
    folders: page.files.map((f) => ({ id: f.id, name: f.name, sharedDrive: false, skipped: isSkipped(f.name) })),
    nextPageToken: page.nextPageToken ?? null
  };
}

/** Folder access check: can AJM open it, and how many importable photos does it hold (first 1000 counted). */
export async function inspectFolder(app: App, id: string) {
  const { drive } = await driveFor(app);
  const f = await requireFolder(drive, folderId(id));
  const page = await drive.listFiles(`${qstr(f.id)} in parents and trashed = false`, undefined, 1000);
  const images = page.files.filter((x) => x.mimeType.startsWith("image/"));
  return {
    id: f.id, name: f.name, path: await pathOf(drive, f), accessible: true,
    photos: images.length, supported: images.filter((x) => IMPORT_MIME.includes(x.mimeType)).length,
    subfolders: page.files.filter((x) => x.mimeType === FOLDER_MIME).length, more: !!page.nextPageToken
  };
}

export async function selectRoot(app: App, id: string) {
  const { conn, drive } = await driveFor(app);
  const f = await requireFolder(drive, folderId(id));
  await app.db.query("update drive_connections set root_folder_id = $2, root_folder_name = $3 where id = $1", [conn.id, f.id, f.name]);
  await app.db.query("update sec_integration_credentials set root_folder_id = $1, updated_at = now() where provider = 'google'", [f.id]);
  return { id: f.id, name: f.name, path: await pathOf(drive, f) };
}

// ---------------------------------------------------------------- mappings

export async function listMappings(app: App) {
  return app.db.query(
    `select f.id, f.drive_folder_id, f.name, f.path, f.include_subfolders, f.enabled, f.last_synced_at, f.last_error, f.created_at,
       a.id as album_id, a.title as album, a.visibility, a.face_search, e.id as event_id, e.title as event,
       (select count(*) from drive_files d where d.folder_id = f.id and d.status = 'imported') as imported,
       (select count(*) from drive_files d where d.folder_id = f.id and d.status in ('queued', 'downloading', 'processing')) as pending,
       (select count(*) from drive_files d where d.folder_id = f.id and d.status in ('failed', 'invalid', 'unsupported', 'too_large')) as problems,
       (select count(*) from drive_files d where d.folder_id = f.id and d.status = 'duplicate') as duplicates,
       (select p.id from photos p join drive_files d on d.photo_id = p.id where d.folder_id = f.id order by p.created_at desc limit 1) as cover
     from drive_folders f join drive_connections c on c.id = f.connection_id and c.status <> 'disconnected'
     left join albums a on a.id = f.album_id left join events e on e.id = a.event_id
     order by e.title is null, e.title, f.name`
  );
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "untitled";

async function ensureEvent(app: App, title: string, date?: string | null) {
  const [found] = await app.db.query<{ id: string }>("select id from events where lower(title) = lower($1) limit 1", [title]);
  if (found) return found.id;
  const id = randomUUID();
  await app.db.run("insert into events (id, slug, title, event_date) values ($1, $2, $3, $4)", [id, `${slug(title)}-${Date.now().toString(36)}`, title, date || null]);
  return id;
}

async function createAlbum(app: App, eventId: string, title: string) {
  const s = await getSettings(app.db);
  const id = randomUUID();
  const [{ next }] = await app.db.query<{ next: number }>("select coalesce(max(sort), 0) + 1 as next from albums where event_id = $1", [eventId]);
  await app.db.run(
    "insert into albums (id, event_id, slug, title, visibility, sort) values ($1, $2, $3, $4, $5, $6)",
    [id, eventId, `${slug(title)}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, title, s.newAlbumVisibility, next]
  );
  return id;
}

export type MappingInput = { driveFolderId?: unknown; albumId?: unknown; eventId?: unknown; eventTitle?: unknown; eventDate?: unknown; albumTitle?: unknown; includeSubfolders?: unknown };

/** Connects a Drive folder to an album: an existing album, a new album in an existing event, or a new event. */
export async function addMapping(app: App, input: MappingInput) {
  const { conn, drive } = await driveFor(app);
  const f = await requireFolder(drive, folderId(input.driveFolderId));
  if (isSkipped(f.name)) throw new HttpError(400, "skipped_folder", `"${f.name}" folders hold AJM's own processed copies and are never imported. Choose the Original Photos folder.`);
  const [exists] = await app.db.query("select 1 from drive_folders where connection_id = $1 and drive_folder_id = $2", [conn.id, f.id]);
  if (exists) throw new HttpError(409, "already_mapped", `"${f.name}" is already connected.`);
  let albumId: string;
  if (typeof input.albumId === "string" && input.albumId) {
    albumId = uuidParam(input.albumId, "album");
    const [a] = await app.db.query("select 1 from albums where id = $1", [albumId]);
    if (!a) throw new HttpError(404, "not_found", "Unknown album.");
  } else {
    const eventTitle = typeof input.eventTitle === "string" ? input.eventTitle.trim().slice(0, 120) : "";
    const eventId = typeof input.eventId === "string" && input.eventId ? uuidParam(input.eventId, "event") : eventTitle ? await ensureEvent(app, eventTitle, typeof input.eventDate === "string" ? input.eventDate : null) : null;
    if (!eventId) throw new HttpError(400, "event_required", "Choose an event or type a new event name.");
    const albumTitle = (typeof input.albumTitle === "string" && input.albumTitle.trim()) || (f.name.toLowerCase() === "original photos" ? "Photos" : f.name);
    albumId = await createAlbum(app, eventId, albumTitle.slice(0, 120));
  }
  const row = { id: randomUUID() };
  await app.db.run(
    "insert into drive_folders (id, connection_id, drive_folder_id, name, path, album_id, include_subfolders) values ($1, $2, $3, $4, $5, $6, $7)",
    [row.id, conn.id, f.id, f.name, await pathOf(drive, f), albumId, input.includeSubfolders !== false]
  );
  await enqueueSync(app, "full", "manual");
  return { id: row.id, albumId, name: f.name };
}

export async function updateMapping(app: App, id: string, patch: { enabled?: unknown; includeSubfolders?: unknown; albumId?: unknown }) {
  const mid = uuidParam(id, "folder");
  const sets: string[] = [];
  const params: unknown[] = [mid];
  if (typeof patch.enabled === "boolean") { params.push(patch.enabled); sets.push(`enabled = $${params.length}`); }
  if (typeof patch.includeSubfolders === "boolean") { params.push(patch.includeSubfolders); sets.push(`include_subfolders = $${params.length}`); }
  if (typeof patch.albumId === "string") {
    const albumId = uuidParam(patch.albumId, "album");
    params.push(albumId); sets.push(`album_id = $${params.length}`);
    // Photos already imported from this folder move with it.
    await app.db.query("update photos set album_id = $2, updated_at = now() where id in (select photo_id from drive_files where folder_id = $1 and photo_id is not null)", [mid, albumId]);
  }
  if (!sets.length) throw new HttpError(400, "nothing_to_change", "Nothing to change.");
  const [found] = await app.db.query("select id from drive_folders where id = $1", [mid]);
  if (found) await app.db.run(`update drive_folders set ${sets.join(", ")} where id = $1`, params);
  if (!found) throw new HttpError(404, "not_found", "Unknown folder.");
  if (patch.enabled === true || patch.includeSubfolders === true) await enqueueSync(app, "full", "manual");
}

/** Disconnects a folder. Imported photos stay (default) or are deleted with their face data. */
export async function removeMapping(app: App, id: string, deletePhotos: boolean) {
  const mid = uuidParam(id, "folder");
  const photos = await app.db.query<{ photo_id: string }>("select photo_id from drive_files where folder_id = $1 and photo_id is not null", [mid]);
  if (deletePhotos) {
    const { deletePhoto } = await import("../photos");
    for (const p of photos) await deletePhoto(app, p.photo_id, "Drive folder disconnected and its photos deleted");
  } else {
    await app.db.query("update drive_files set status = 'removed', removed_at = now(), error = 'Folder disconnected from AJM; photo kept', updated_at = now() where folder_id = $1 and status <> 'removed'", [mid]);
  }
  await app.db.query("delete from jobs where status = 'queued' and type = 'drive_import' and payload->>'$.fileId' in (select id from drive_files where folder_id = $1)", [mid]);
  await app.db.query("delete from drive_folders where id = $1", [mid]);
  return { photos: photos.length, deleted: deletePhotos };
}

/**
 * Maps the recommended structure automatically: root/Events/<event>/Original Photos (or root/<event>/…).
 * Each event folder becomes an event with one album; folders already connected are left alone.
 */
export async function autoMap(app: App) {
  const { conn, drive } = await driveFor(app);
  if (!conn.root_folder_id) throw new HttpError(400, "no_root", "Select the AJM root folder first.");
  const children = async (id: string) => {
    const out: DriveFile[] = [];
    let token: string | undefined;
    do { const p = await drive.listFiles(`${qstr(id)} in parents and mimeType = '${FOLDER_MIME}' and trashed = false`, token, 200); out.push(...p.files); token = p.nextPageToken; } while (token);
    return out;
  };
  const top = await children(conn.root_folder_id);
  const eventsFolder = top.find((f) => f.name.trim().toLowerCase() === "events");
  const eventFolders = (eventsFolder ? await children(eventsFolder.id) : top).filter((f) => !isSkipped(f.name));
  const mapped = new Set((await app.db.query<{ drive_folder_id: string }>("select drive_folder_id from drive_folders where connection_id = $1", [conn.id])).map((r) => r.drive_folder_id));
  const created: { event: string; folder: string }[] = [];
  for (const ev of eventFolders) {
    const sub = await children(ev.id);
    const originals = sub.find((s) => s.name.trim().toLowerCase() === "original photos");
    const target = originals ?? ev;
    if (mapped.has(target.id) || mapped.has(ev.id)) continue;
    const eventId = await ensureEvent(app, ev.name.slice(0, 120));
    const albumId = await createAlbum(app, eventId, "Photos");
    await app.db.query("insert into drive_folders (connection_id, drive_folder_id, name, path, album_id, include_subfolders) values ($1, $2, $3, $4, $5, $6)", [
      conn.id, target.id, target.name, await pathOf(drive, target), albumId, true
    ]);
    created.push({ event: ev.name, folder: target.name });
  }
  // Photos placed directly in the root folder (no event subfolders) are connected too: the root becomes an
  // event of its own. Its subfolders are not included, so event folders are never imported twice.
  if (!mapped.has(conn.root_folder_id)) {
    const direct = await drive.listFiles(`${qstr(conn.root_folder_id)} in parents and trashed = false`, undefined, 200);
    if (direct.files.some((x) => x.mimeType.startsWith("image/"))) {
      const root = await drive.getFile(conn.root_folder_id);
      const eventId = await ensureEvent(app, root.name.trim().slice(0, 120) || "Drive photos");
      const albumId = await createAlbum(app, eventId, "Photos");
      await app.db.run("insert into drive_folders (id, connection_id, drive_folder_id, name, path, album_id, include_subfolders) values ($1, $2, $3, $4, $5, $6, $7)", [
        randomUUID(), conn.id, root.id, root.name.trim(), await pathOf(drive, root), albumId, false
      ]);
      created.push({ event: root.name.trim(), folder: root.name.trim() });
    }
  }
  if (created.length) await enqueueSync(app, "full", "manual");
  return { created, scanned: eventFolders.length };
}

/** Creates Events/<title>/{Original Photos, Processed Photos, Thumbnails} under the root and connects Original Photos. Needs drive.file. */
export async function createStructure(app: App, title: string) {
  const { conn, drive } = await driveFor(app);
  if (!conn.scopes.includes(DRIVE_SCOPES.file)) throw new HttpError(403, "insufficient_scope", "Creating folders needs the extra 'create folders' permission. Reconnect Google Drive with \"Allow AJM to create event folders\" ticked, or create the folders in Google Drive yourself.");
  if (!conn.root_folder_id) throw new HttpError(400, "no_root", "Select the AJM root folder first.");
  const name = title.trim().slice(0, 120);
  if (!name) throw new HttpError(400, "title_required", "Give the event a name.");
  const find = async (parent: string, n: string) => (await drive.listFiles(`${qstr(parent)} in parents and name = ${qstr(n)} and mimeType = '${FOLDER_MIME}' and trashed = false`, undefined, 10)).files[0];
  const ensure = async (parent: string, n: string) => (await find(parent, n)) ?? (await drive.createFolder(n, parent));
  try {
    const events = await ensure(conn.root_folder_id, "Events");
    const ev = await ensure(events.id, name);
    const originals = await ensure(ev.id, "Original Photos");
    await ensure(ev.id, "Processed Photos");
    await ensure(ev.id, "Thumbnails");
    const mapping = await addMapping(app, { driveFolderId: originals.id, eventTitle: name });
    return { eventFolderId: ev.id, originalsFolderId: originals.id, mapping };
  } catch (e) {
    if (e instanceof GoogleError && (e.code === "not_found" || e.code === "insufficient_scope"))
      throw new HttpError(403, "cannot_create", "Google did not let AJM create folders here. Create Events/" + name + "/Original Photos in Google Drive yourself, then use Auto-map.");
    throw e;
  }
}
