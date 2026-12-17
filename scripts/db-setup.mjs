// Creates the MySQL database and a least-privilege application account, then records the connection in .env.local.
//
//   $env:MYSQL_ROOT_PASSWORD = "…"; npm run db:setup
//
// The root password is read from the environment for this one run and is never written anywhere.
// Optional: MYSQL_HOST (127.0.0.1), MYSQL_PORT (3306), AJM_DB_NAME (ajm), AJM_DB_USER (ajm_app),
// ADMIN_EMAIL and ADMIN_PASSWORD (first super-administrator; stored in .env.local, hashed in the database on first start).
// Nothing secret is printed.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import mysql from "mysql2/promise";

const ENV_FILE = ".env.local";
const rootPassword = process.env.MYSQL_ROOT_PASSWORD;
if (!rootPassword) {
  console.error("Set MYSQL_ROOT_PASSWORD for this command only, e.g.  $env:MYSQL_ROOT_PASSWORD = '…'; npm run db:setup");
  process.exit(1);
}
const host = process.env.MYSQL_HOST || "127.0.0.1";
const port = Number(process.env.MYSQL_PORT || 3306);
const dbName = process.env.AJM_DB_NAME || "ajm";
const user = process.env.AJM_DB_USER || "ajm_app";
if (!/^[a-z][a-z0-9_]{1,30}$/.test(dbName) || !/^[a-z][a-z0-9_]{1,30}$/.test(user)) throw new Error("AJM_DB_NAME and AJM_DB_USER: lowercase letters, digits and _ only");

// ---- .env.local: keep every existing line, replace or add only our keys.
const lines = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8").split(/\r?\n/) : ["# Local secrets. Keep this file private and out of version control."];
const get = (k) => lines.find((l) => l.startsWith(`${k}=`))?.slice(k.length + 1);
const set = (k, v, comment) => {
  const i = lines.findIndex((l) => l.startsWith(`${k}=`));
  if (i >= 0) lines[i] = `${k}=${v}`;
  else { if (comment) lines.push(comment); lines.push(`${k}=${v}`); }
};

// Reuse the application password if this was run before, so re-running does not break a running server.
let appPassword;
const existing = get("DATABASE_URL");
if (existing?.startsWith("mysql://")) {
  const u = new URL(existing);
  if (decodeURIComponent(u.username) === user) appPassword = decodeURIComponent(u.password);
}
appPassword ||= randomBytes(24).toString("base64url");

const loopback = ["127.0.0.1", "localhost", "::1"].includes(host);
const tls = loopback ? { allowPublicKeyRetrieval: true } : { ssl: { rejectUnauthorized: true } };
const root = await mysql.createConnection({ host, port, user: "root", password: rootPassword, ...tls });
try {
  const [[{ v }]] = await root.query("select version() as v");
  console.log(`MySQL ${v} at ${host}:${port}`);
  await root.query(`create database if not exists \`${dbName}\` character set utf8mb4 collate utf8mb4_0900_ai_ci`);
  for (const h of ["localhost", "127.0.0.1", "::1"]) {
    await root.query("create user if not exists ?@? identified by ?", [user, h, appPassword]);
    await root.query("alter user ?@? identified by ?", [user, h, appPassword]);
    // Day-to-day database: data and schema changes, but no DROP (existing tables are never dropped by the app).
    await root.query(`grant select, insert, update, delete, create, alter, index, references on \`${dbName}\`.* to ?@?`, [user, h]);
    // Throw-away databases created and dropped by the automated tests.
    await root.query(`grant all privileges on \`${dbName}\\_test\\_%\`.* to ?@?`, [user, h]);
  }
  await root.query("flush privileges");
  console.log(`database \`${dbName}\` and account ${user} ready (least privilege; tests may create ${dbName}_test_* databases)`);
} finally {
  await root.end();
}

// Check the application account really works before saving it.
const url = `mysql://${user}:${encodeURIComponent(appPassword)}@${host}:${port}/${dbName}`;
const check = await mysql.createConnection({ host, port, user, password: appPassword, database: dbName, ...tls });
await check.query("select 1");
await check.end();

set("DATABASE_URL", url, "# MySQL connection for the application account (created by npm run db:setup).");
if (process.env.ADMIN_EMAIL) set("ADMIN_EMAIL", process.env.ADMIN_EMAIL, "# First super-administrator, created on first start if no admin account exists yet. Change the password after signing in.");
if (process.env.ADMIN_PASSWORD) set("ADMIN_PASSWORD", process.env.ADMIN_PASSWORD);
writeFileSync(ENV_FILE, lines.join("\n").replace(/\n*$/, "\n"));
console.log(`saved DATABASE_URL${process.env.ADMIN_EMAIL ? ", ADMIN_EMAIL" : ""}${process.env.ADMIN_PASSWORD ? ", ADMIN_PASSWORD" : ""} in ${ENV_FILE}`);
