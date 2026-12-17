// One-time copy of the Phase 1–3 data from the embedded PostgreSQL (PGlite, .data/pglite) into MySQL.
//
//   npm run db:copy-pglite            (reads DATABASE_URL from .env.local)
//
// 1. Copies .data/pglite to .data/pglite-backup-<time> and reads only that copy. The original folder is
//    left exactly as it was, as a backup.
// 2. Creates the MySQL tables (db/mysql/*.sql) if they are missing.
// 3. Refuses to run if MySQL already holds events or photos: nothing in MySQL is overwritten.
// 4. Copies every table in one MySQL transaction (all or nothing) and checks the row counts.
// Photo files in .data/storage are not touched: rows keep their ids, so they still point at the same files.
// Encrypted values (face templates, OAuth secrets, tokens) are copied byte for byte and stay readable with
// the same keys. Prints table names and row counts only, never row contents.
import { cp, readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import mysql from "mysql2/promise";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");
const url = process.env.DATABASE_URL;
if (!url?.startsWith("mysql://")) throw new Error("DATABASE_URL (mysql://…) is not set. Run npm run db:setup first.");
const source = path.resolve(process.env.PGLITE_DIR || ".data/pglite");
if (!existsSync(source)) { console.log(`No PGlite database at ${source}: nothing to copy.`); process.exit(0); }

// ---- 1. Backup copy (read from the copy only)
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const backup = `${source}-backup-${stamp}`;
await cp(source, backup, { recursive: true });
console.log(`backup   ${path.relative(process.cwd(), backup)}`);

const { PGlite } = await import("@electric-sql/pglite");
let extensions = {};
try { extensions = { vector: (await import("@electric-sql/pglite-pgvector")).vector }; } catch { /* optional */ }
const pg = await PGlite.create(backup, { extensions });

// ---- 2. MySQL schema
const u = new URL(url);
const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
const conn = await mysql.createConnection({
  host: u.hostname.replace(/^\[|\]$/g, ""), port: Number(u.port || 3306), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password),
  database: u.pathname.slice(1), timezone: "Z", multipleStatements: true, charset: "utf8mb4_0900_ai_ci",
  ...(loopback ? { allowPublicKeyRetrieval: true } : { ssl: { rejectUnauthorized: true } })
});
await conn.query("set session time_zone = '+00:00'");
await conn.query("create table if not exists schema_migrations (name varchar(191) primary key, applied_at datetime(3) not null default current_timestamp(3)) engine=InnoDB");
const [doneRows] = await conn.query("select name from schema_migrations");
const done = new Set(doneRows.map((r) => r.name));
for (const f of (await readdir("db/mysql")).filter((f) => f.endsWith(".sql")).sort()) {
  if (done.has(f)) continue;
  await conn.query(await readFile(path.join("db/mysql", f), "utf8"));
  await conn.query("insert into schema_migrations (name) values (?)", [f]);
  console.log(`schema   ${f}`);
}

// ---- 3. Never overwrite
const [[{ n: existing }]] = await conn.query("select (select count(*) from events) + (select count(*) from photos) as n");
if (Number(existing) > 0) {
  console.log("MySQL already has events or photos. Nothing was copied (the PGlite backup copy is kept).");
  await pg.close(); await conn.end(); process.exit(0);
}

// ---- 4. Copy, parents before children
const TABLES = [
  ["events"], ["albums"], ["photos"], ["biometric.faces", "bio_faces"], ["consent_records"], ["search_sessions"],
  ["biometric.search_results", "bio_search_results"], ["download_events"], ["jobs"], ["audit_log"], ["app_settings"],
  ["secure.integration_credentials", "sec_integration_credentials"], ["drive_connections"], ["secure.drive_tokens", "sec_drive_tokens"],
  ["secure.oauth_states", "sec_oauth_states"], ["drive_folders"], ["drive_sync_cursors"], ["drive_sync_jobs"], ["drive_files"], ["photo_sync_logs"]
];
const pgHas = async (qualified) => {
  const [schema, table] = qualified.includes(".") ? qualified.split(".") : ["public", qualified];
  return (await pg.query("select 1 from information_schema.tables where table_schema = $1 and table_name = $2", [schema, table])).rows.length > 0;
};
const toMysql = (v, type) => {
  if (v === null || v === undefined) return null;
  if (v instanceof Uint8Array) return Buffer.from(v);
  if (v instanceof Date) return type === "date" ? v.toISOString().slice(0, 10) : v;
  if (type === "json") return JSON.stringify(v);
  if (typeof v === "bigint") return v.toString();
  return v;
};
const q = (c) => `\`${c}\``;
const counts = [];
await conn.beginTransaction();
try {
  for (const [from, to = from] of TABLES) {
    if (!(await pgHas(from))) { counts.push([to, 0, 0, "not in source"]); continue; }
    const [cols] = await conn.query(
      "select column_name as name, data_type as type from information_schema.columns where table_schema = database() and table_name = ? and extra not in ('STORED GENERATED', 'VIRTUAL GENERATED') order by ordinal_position", [to]
    );
    const pgCols = new Set((await pg.query(`select * from ${from} limit 0`)).fields.map((f) => f.name));
    const use = cols.filter((c) => pgCols.has(c.name));
    // DATE columns as text, so no time zone can move a day.
    const select = use.map((c) => (c.type === "date" ? `${c.name}::text as ${c.name}` : c.name === "rank" || c.name === "trigger" || c.name === "key" ? `"${c.name}"` : c.name)).join(", ");
    const rows = (await pg.query(`select ${select} from ${from}`)).rows;
    for (let i = 0; i < rows.length; i += 200) {
      const batch = rows.slice(i, i + 200).map((r) => use.map((c) => toMysql(r[c.name], c.type)));
      await conn.query(`insert into ${q(to)} (${use.map((c) => q(c.name)).join(", ")}) values ?`, [batch]);
    }
    const [[{ n }]] = await conn.query(`select count(*) as n from ${q(to)}`);
    counts.push([to, rows.length, Number(n), ""]);
  }
  // The face index version: anything above the source's value makes running servers reload.
  const [{ version }] = (await pg.query("select version from biometric.index_state where id = 1")).rows;
  await conn.query("update bio_index_state set version = ? where id = 1", [Number(version) + 1]);
  const bad = counts.filter(([, a, b, note]) => !note && a !== b);
  if (bad.length) throw new Error(`row counts differ: ${bad.map(([t]) => t).join(", ")}`);
  await conn.commit();
} catch (e) {
  await conn.rollback();
  await pg.close(); await conn.end();
  console.error("Copy failed; MySQL was left unchanged:", e.message);
  process.exit(1);
}
await pg.close();
await conn.end();
console.log("\ntable                           source  mysql");
for (const [t, a, b, note] of counts) console.log(`${t.padEnd(30)} ${String(a).padStart(7)} ${String(b).padStart(6)}  ${note}`);
console.log(`\nDone. The original PGlite folder (${path.relative(process.cwd(), source)}) and the copy that was read (${path.relative(process.cwd(), backup)}) are both kept.`);
