import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Config } from "./config";

export type Row = Record<string, unknown>;
export type RunResult = { affectedRows: number; insertId: number };
export interface Db {
  kind: "mysql";
  /** Rows of a SELECT. Placeholders are $1, $2, … (each may appear more than once). */
  query<T = Row>(sql: string, params?: unknown[]): Promise<T[]>;
  /** INSERT / UPDATE / DELETE: rows affected and the auto-increment id of an insert. */
  run(sql: string, params?: unknown[]): Promise<RunResult>;
  /** Several statements separated by semicolons (migrations). No parameters. */
  exec(sql: string): Promise<void>;
  tx<T>(fn: (q: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Session settings for every connection: UTC everywhere, and PostgreSQL-like READ COMMITTED isolation (fewer gap locks). */
const INIT = "set session time_zone = '+00:00', session transaction_isolation = 'READ-COMMITTED'";

type MysqlField = { type: string; length: number; string(): string | null };

/** TINYINT(1) is a boolean, DECIMAL/BIGINT results (sums, counts) are plain numbers, DATE stays 'YYYY-MM-DD'. */
function typeCast(field: MysqlField, next: () => unknown) {
  if (field.type === "TINY" && field.length === 1) {
    const v = field.string();
    return v === null ? null : v === "1";
  }
  if (field.type === "NEWDECIMAL" || field.type === "DECIMAL" || field.type === "LONGLONG") {
    const v = field.string();
    return v === null ? null : Number(v);
  }
  if (field.type === "DATE") return field.string();
  return next();
}

const translated = new Map<string, { sql: string; order: number[] }>();

/** "$n" placeholders become "?" (in order of appearance, repeated as needed); now() keeps milliseconds. */
export function translate(sql: string) {
  const hit = translated.get(sql);
  if (hit) return hit;
  const order: number[] = [];
  let out = "";
  let quote: string | null = null;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (quote) { out += c; if (c === quote) quote = null; continue; }
    if (c === "'" || c === '"' || c === "`") { quote = c; out += c; continue; }
    if (c === "$" && sql[i + 1] >= "0" && sql[i + 1] <= "9") {
      let j = i + 1;
      while (sql[j] >= "0" && sql[j] <= "9") j++;
      order.push(Number(sql.slice(i + 1, j)) - 1);
      out += "?";
      i = j - 1;
      continue;
    }
    out += c;
  }
  const res = { sql: out.replace(/\bnow\(\)/gi, "now(3)"), order };
  if (translated.size > 2000) translated.clear();
  translated.set(sql, res);
  return res;
}

/** Arrays expand to IN lists (an empty one to NULL, which matches nothing); plain objects become JSON text. */
function value(v: unknown): unknown {
  if (v === undefined) return null;
  if (Buffer.isBuffer(v) || v instanceof Date || v === null) return v;
  if (v instanceof Uint8Array) return Buffer.from(v);
  if (Array.isArray(v)) return v.length ? v.map(value) : null;
  if (typeof v === "bigint") return v.toString();
  if (typeof v === "object") return JSON.stringify(v);
  return v;
}

function bind(sql: string, params: unknown[] = []) {
  const t = translate(sql);
  return { sql: t.sql, values: t.order.map((i) => value(params[i])) };
}

type Conn = {
  query(opts: { sql: string; values?: unknown[] }): Promise<[unknown, unknown]>;
};
const DEADLOCK = 1213;
const isDeadlock = (e: unknown) => (e as { errno?: number }).errno === DEADLOCK;

export function connectionOptions(url: string) {
  const u = new URL(url);
  if (u.protocol !== "mysql:") throw new Error("DATABASE_URL must start with mysql://");
  // MySQL 8's caching_sha2_password needs the server's RSA key on first sign-in. Over the loopback interface there is
  // no network path to tamper with, so fetching it is safe; any other host must use verified TLS.
  const loopback = ["127.0.0.1", "localhost", "[::1]", "::1"].includes(u.hostname);
  // DB_SSL: verify (default off the loopback: TLS with a trusted certificate, plus DB_SSL_CA for a provider's own CA),
  // require (TLS without checking the certificate: a MySQL on a private network with its self-signed certificate, e.g. Render),
  // off (plain connection: only for a private network you trust).
  const mode = (process.env.DB_SSL || (loopback ? "off" : "verify")).toLowerCase();
  if (!["verify", "require", "off"].includes(mode)) throw new Error("DB_SSL must be verify, require or off");
  const ca = process.env.DB_SSL_CA?.replace(/\\n/g, "\n");
  const tls = mode === "verify" ? { ssl: { rejectUnauthorized: true, ...(ca ? { ca } : {}) } }
    : mode === "require" ? { ssl: { rejectUnauthorized: false } }
    : { allowPublicKeyRetrieval: true };
  return {
    ...tls,
    host: u.hostname.replace(/^\[|\]$/g, ""),
    port: Number(u.port || 3306),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: decodeURIComponent(u.pathname.replace(/^\//, "")),
    timezone: "Z",
    dateStrings: false,
    charset: "utf8mb4_0900_ai_ci",
    typeCast: typeCast as never
  };
}

/** Opens the MySQL database named in DATABASE_URL (mysql://user:password@host:3306/database). */
export async function openDb(cfg: Config): Promise<Db> {
  if (!cfg.databaseUrl) throw new Error("DATABASE_URL is not set. Run `npm run db:setup` (see README) to create the MySQL database and user.");
  const mysql = await import("mysql2/promise");
  const opts = connectionOptions(cfg.databaseUrl);
  const pool = mysql.createPool({ ...opts, connectionLimit: 10, waitForConnections: true, maxIdle: 10, enableKeepAlive: true });
  // Runs before anything else on each new pooled connection (queries on one connection run in order).
  (pool as unknown as { pool: { on(ev: string, fn: (c: { query(s: string): void }) => void): void } }).pool.on("connection", (c) => c.query(INIT));

  const wrap = (c: Conn, inTx: boolean): Db => {
    const once = async <T,>(sql: string, params?: unknown[]) => {
      const q = bind(sql, params);
      for (let attempt = 0; ; attempt++) {
        try {
          return (await c.query(q))[0] as T;
        } catch (e) {
          if (!inTx && isDeadlock(e) && attempt < 3) continue;
          throw e;
        }
      }
    };
    const db: Db = {
      kind: "mysql",
      query: async <T,>(sql: string, params?: unknown[]) => {
        const r = await once<unknown>(sql, params);
        return (Array.isArray(r) ? r : []) as T[];
      },
      run: async (sql, params) => {
        const r = await once<{ affectedRows?: number; insertId?: number }>(sql, params);
        return { affectedRows: r?.affectedRows ?? 0, insertId: Number(r?.insertId ?? 0) };
      },
      exec: async (sql) => {
        if (inTx) throw new Error("exec() is not available inside a transaction");
        const conn = await mysql.createConnection({ ...opts, multipleStatements: true });
        try {
          await conn.query(INIT);
          await conn.query(sql);
        } finally {
          await conn.end();
        }
      },
      tx: async (fn) => {
        if (inTx) return fn(db);
        for (let attempt = 0; ; attempt++) {
          const conn = await pool.getConnection();
          try {
            await conn.beginTransaction();
            const r = await fn(wrap(conn as unknown as Conn, true));
            await conn.commit();
            return r;
          } catch (e) {
            await conn.rollback().catch(() => {});
            if (isDeadlock(e) && attempt < 3) continue;
            throw e;
          } finally {
            conn.release();
          }
        }
      },
      close: async () => { if (!inTx) await pool.end(); }
    };
    return db;
  };
  return wrap(pool as unknown as Conn, false);
}

/**
 * Applies db/mysql/*.sql in name order, once each. MySQL commits each DDL statement immediately (no
 * transactional migrations), so a file that fails half-way is reported and must be finished by hand.
 */
export async function migrate(db: Db, cfg: Config) {
  await db.exec("create table if not exists schema_migrations (name varchar(191) primary key, applied_at datetime(3) not null default current_timestamp(3)) engine=InnoDB");
  const dir = path.join(cfg.root, "db", "mysql");
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  const done = new Set((await db.query<{ name: string }>("select name from schema_migrations")).map((r) => r.name));
  for (const f of files) {
    if (done.has(f)) continue;
    await db.exec(await readFile(path.join(dir, f), "utf8"));
    await db.run("insert into schema_migrations (name) values ($1)", [f]);
  }
}
