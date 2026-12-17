import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Config } from "./config";

export type Secrets = { biometricKey: Buffer; biometricKeyId: number; sessionSecret: Buffer; adminPassword: string; integrationKey: Buffer; integrationKeyId: number; generated: boolean };

/**
 * Reads BIOMETRIC_KEY (32 bytes, base64), SESSION_SECRET and ADMIN_PASSWORD. Outside production,
 * missing values are generated once into .data/dev-secrets.json so `npm run dev` works out of the box.
 * In production every value is required.
 */
export function loadSecrets(cfg: Config): Secrets {
  let { biometricKey, sessionSecret, adminPassword } = cfg.secrets;
  let generated = false;
  if (!biometricKey || !sessionSecret || !adminPassword) {
    if (cfg.production) throw new Error("BIOMETRIC_KEY, SESSION_SECRET and ADMIN_PASSWORD must be set in production. Run `npm run setup` to create them.");
    const file = path.join(cfg.dataDir, "dev-secrets.json");
    let dev: Record<string, string> = {};
    if (existsSync(file)) dev = JSON.parse(readFileSync(file, "utf8"));
    dev.biometricKey ||= randomBytes(32).toString("base64");
    dev.sessionSecret ||= randomBytes(32).toString("base64");
    dev.adminPassword ||= randomBytes(9).toString("base64url");
    mkdirSync(cfg.dataDir, { recursive: true });
    writeFileSync(file, JSON.stringify(dev, null, 2));
    biometricKey ||= dev.biometricKey;
    sessionSecret ||= dev.sessionSecret;
    adminPassword ||= dev.adminPassword;
    generated = true;
  }
  const key = Buffer.from(biometricKey, "base64");
  if (key.length !== 32) throw new Error("BIOMETRIC_KEY must be 32 bytes, base64-encoded");
  const session = Buffer.from(sessionSecret, "base64");
  // INTEGRATION_KEY if set (recommended). Otherwise a key derived from SESSION_SECRET for this one purpose,
  // so existing installs keep working without a new variable.
  let integrationKey: Buffer;
  if (cfg.secrets.integrationKey) {
    integrationKey = Buffer.from(cfg.secrets.integrationKey, "base64");
    if (integrationKey.length !== 32) throw new Error("INTEGRATION_KEY must be 32 bytes, base64-encoded");
  } else {
    integrationKey = Buffer.from(hkdfSync("sha256", session, Buffer.alloc(0), "ajm/integration-credentials/v1", 32));
  }
  return { biometricKey: key, biometricKeyId: cfg.secrets.biometricKeyId, sessionSecret: session, adminPassword, integrationKey, integrationKeyId: cfg.secrets.integrationKeyId, generated };
}

/** AES-256-GCM for short secrets (OAuth client secret, tokens). `aad` binds the value to its purpose and row. */
export function encryptSecret(plain: string, key: Buffer, aad: string): Buffer {
  const iv = randomBytes(IV);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad));
  const body = Buffer.concat([c.update(Buffer.from(plain, "utf8")), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}

export function decryptSecret(blob: Uint8Array, key: Buffer, aad: string): string {
  const buf = Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength);
  const d = createDecipheriv("aes-256-gcm", key, buf.subarray(0, IV));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(buf.subarray(IV, IV + TAG));
  return Buffer.concat([d.update(buf.subarray(IV + TAG)), d.final()]).toString("utf8");
}

const IV = 12, TAG = 16;

/** AES-256-GCM. `aad` binds the ciphertext to its row, so a template cannot be copied onto another face. */
export function encryptEmbedding(v: Float32Array, key: Buffer, aad: string): Buffer {
  const iv = randomBytes(IV);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad));
  const body = Buffer.concat([c.update(Buffer.from(v.buffer, v.byteOffset, v.byteLength)), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}

export function decryptEmbedding(blob: Uint8Array, key: Buffer, aad: string): Float32Array {
  const buf = Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength);
  const d = createDecipheriv("aes-256-gcm", key, buf.subarray(0, IV));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(buf.subarray(IV, IV + TAG));
  const plain = Buffer.concat([d.update(buf.subarray(IV + TAG)), d.final()]);
  const out = new Float32Array(plain.length / 4);
  Buffer.from(out.buffer).set(plain);
  return out;
}

export const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
export const hmac = (secret: Buffer, data: Uint8Array | string) => createHmac("sha256", secret).update(data).digest("hex");
export const newToken = () => randomBytes(32).toString("base64url");

export function safeEqual(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
