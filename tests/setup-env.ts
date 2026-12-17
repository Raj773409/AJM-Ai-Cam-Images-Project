// Loads .env.local (DATABASE_URL and the like) for the tests, as Next.js does for the server.
// Values already in the environment win. Nothing is printed.
import { existsSync } from "node:fs";

if (existsSync(".env.local")) {
  const before = { ...process.env };
  process.loadEnvFile(".env.local");
  for (const [k, v] of Object.entries(before)) process.env[k] = v;
}
// Tests create their own administrator accounts; a configured first admin must not leak into them.
delete process.env.ADMIN_EMAIL;
delete process.env.ADMIN_PASSWORD;
