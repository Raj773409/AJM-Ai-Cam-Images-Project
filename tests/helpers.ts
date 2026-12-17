import { mkdtemp, rm } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import mysql from "mysql2/promise";
import { createApp, type App } from "../lib/server/app";
import type { Config } from "../lib/server/config";
import { connectionOptions } from "../lib/server/db";

/** The server the tests use: TEST_DATABASE_URL, else DATABASE_URL from .env.local (loaded by tests/setup-env.ts). */
const BASE_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || "";

/**
 * A throw-away MySQL database named <database>_test_<random> (the application account may create and drop
 * only those; see scripts/db-setup.mjs). Pass `name` to reopen one that was kept.
 */
export async function testDatabase(name?: string) {
  if (!BASE_URL) throw new Error("No DATABASE_URL: run `npm run db:setup` first (see README), or set TEST_DATABASE_URL.");
  const base = new URL(BASE_URL);
  const db = name ?? `${base.pathname.slice(1) || "ajm"}_test_${randomBytes(5).toString("hex")}`;
  if (!/^[a-z0-9_]+$/.test(db)) throw new Error("bad test database name");
  const admin = async (sql: string) => {
    const c = await mysql.createConnection({ ...connectionOptions(BASE_URL), database: undefined });
    try { await c.query(sql); } finally { await c.end(); }
  };
  await admin(`create database if not exists \`${db}\` character set utf8mb4 collate utf8mb4_0900_ai_ci`);
  const url = new URL(BASE_URL);
  url.pathname = `/${db}`;
  return { name: db, url: url.toString(), drop: () => admin(`drop database if exists \`${db}\``) };
}

type TestApp = App & { dir: string; dbName: string; dispose: () => Promise<void> };

/**
 * A fresh backend on its own MySQL database and a temporary photo store, seeded with the demo set.
 * `opts.dbName` reopens a database from an earlier testApp (restart tests); such a database is kept by
 * close() and dropped by dispose().
 */
export async function testApp(cfg: Partial<Config> = {}, seed = true, opts: { dir?: string; dbName?: string } = {}): Promise<TestApp> {
  const dir = opts.dir ?? (await mkdtemp(path.join(tmpdir(), "ajm-test-")));
  const db = await testDatabase(opts.dbName);
  const app = await createApp({
    startWorker: false,
    seed,
    cfg: { dataDir: dir, storageDir: path.join(dir, "storage"), databaseUrl: db.url, production: false, demoSeed: seed, ...cfg }
  });
  await app.worker.drain();
  return Object.assign(app, {
    dir,
    dbName: db.name,
    dispose: async () => { await app.close(); await db.drop(); await rm(dir, { recursive: true, force: true }); }
  });
}

/** Minimal cookie-keeping client for calling route handlers directly. */
export class Browser {
  cookies = new Map<string, string>();
  constructor(public ip = "10.0.0.1") {}
  req(url: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    if (this.cookies.size) headers.set("cookie", [...this.cookies].map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("; "));
    headers.set("x-forwarded-for", this.ip);
    return new Request(`http://localhost${url}`, { ...init, headers });
  }
  json(url: string, method: string, body: unknown) {
    return this.req(url, { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });
  }
  keep(res: Response) {
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(";");
      const i = pair.indexOf("=");
      const name = pair.slice(0, i).trim(), value = decodeURIComponent(pair.slice(i + 1));
      if (attrs.some((a) => a.trim() === "Max-Age=0")) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return res;
  }
}

export function selfieForm(bytes: Uint8Array, type = "image/jpeg") {
  const form = new FormData();
  form.set("selfie", new Blob([new Uint8Array(bytes)], { type }), "selfie.jpg");
  return form;
}
