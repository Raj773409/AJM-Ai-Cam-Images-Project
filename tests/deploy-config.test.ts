import { afterEach, describe, expect, test } from "vitest";
import mysql from "mysql2/promise";
import { loadConfig } from "../lib/server/config";
import { connectionOptions } from "../lib/server/db";

const saved = { ...process.env };
afterEach(() => { for (const k of ["DB_SSL", "DB_SSL_CA", "DB_HOST", "DB_USER", "DB_PASSWORD", "DB_NAME", "DB_PORT", "DATABASE_URL"]) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

describe("deployment settings (Render)", () => {
  test("DB_HOST/DB_USER/DB_PASSWORD/DB_NAME build the connection when DATABASE_URL is absent", () => {
    delete process.env.DATABASE_URL;
    Object.assign(process.env, { DB_HOST: "ajm-mysql", DB_USER: "ajm_app", DB_PASSWORD: "p@ss:w/rd#1", DB_NAME: "ajm", DB_PORT: "3306" });
    const cfg = loadConfig();
    const o = connectionOptions(cfg.databaseUrl);
    expect(o).toMatchObject({ host: "ajm-mysql", port: 3306, user: "ajm_app", password: "p@ss:w/rd#1", database: "ajm" });
  });

  test("TLS modes: verify by default off the loopback, require and off on request, bad values refused", () => {
    delete process.env.DB_SSL;
    expect(connectionOptions("mysql://u:p@db.example.com/ajm")).toMatchObject({ ssl: { rejectUnauthorized: true } });
    expect(connectionOptions("mysql://u:p@127.0.0.1/ajm")).toMatchObject({ allowPublicKeyRetrieval: true });
    process.env.DB_SSL = "require";
    expect(connectionOptions("mysql://u:p@ajm-mysql/ajm")).toMatchObject({ ssl: { rejectUnauthorized: false } });
    process.env.DB_SSL = "verify";
    process.env.DB_SSL_CA = "-----BEGIN CERTIFICATE-----\\nAAA\\n-----END CERTIFICATE-----";
    expect((connectionOptions("mysql://u:p@db.example.com/ajm") as { ssl: { ca: string } }).ssl.ca).toContain("\nAAA\n");
    process.env.DB_SSL = "maybe";
    expect(() => connectionOptions("mysql://u:p@db.example.com/ajm")).toThrow(/DB_SSL/);
  });

  test("DB_SSL=require really encrypts the connection (local MySQL)", async () => {
    process.env.DB_SSL = "require";
    const o = connectionOptions(saved.DATABASE_URL!);
    const c = await mysql.createConnection(o);
    try {
      const [rows] = await c.query("show session status like 'Ssl_cipher'");
      expect((rows as { Value: string }[])[0].Value).not.toBe("");
    } finally { await c.end(); }
  });
});
