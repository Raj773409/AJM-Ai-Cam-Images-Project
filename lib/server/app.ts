import { loadConfig, type Config } from "./config";
import { loadSecrets, type Secrets } from "./crypto";
import { migrate, openDb, type Db } from "./db";
import { FaceIndex } from "./face-index";
import { PeopleIndex } from "./people";
import { Worker } from "./worker";
import { RateLimiter } from "./rate-limit";
import { seedDemo } from "./seed";
import { warmUp } from "./face-engine";
import { maybeScheduleSync } from "./drive/sync";

/**
 * Puts work that was mid-flight when the process stopped back in order: jobs return to the queue,
 * Drive files mid-download are queued again (their job re-runs), interrupted sync runs are closed,
 * and visitor searches fail (their selfies were only in memory and are gone).
 */
export async function recoverAfterRestart(db: Db) {
  await db.run("update jobs set status = 'queued', locked_at = null where status = 'running'");
  await db.run("update search_sessions set status = 'failed', error_code = 'interrupted', completed_at = now() where status in ('queued', 'processing')");
  await db.run("update drive_files set status = 'queued', stage = null where status in ('downloading', 'processing')");
  await db.run("update drive_sync_jobs set status = 'failed', error = 'Interrupted by a server restart; the next sync continues from the saved position.', finished_at = now() where status = 'running'");
}

export type App = { cfg: Config; secrets: Secrets; db: Db; index: FaceIndex; people: PeopleIndex; worker: Worker; limiter: RateLimiter; close: () => Promise<void> };

/** Builds the backend. Tests pass overrides and a throw-away database; the web server uses getApp(). */
export async function createApp(opts: { cfg?: Partial<Config>; startWorker?: boolean; seed?: boolean } = {}): Promise<App> {
  const cfg = { ...loadConfig(), ...opts.cfg } as Config;
  const secrets = loadSecrets(cfg);
  const db = await openDb(cfg);
  await migrate(db, cfg);
  await recoverAfterRestart(db);
  const app = { cfg, secrets, db, limiter: new RateLimiter() } as App;
  app.index = new FaceIndex(db, secrets.biometricKey, cfg.faceIndexMode);
  app.people = new PeopleIndex(app);
  app.worker = new Worker(app);
  let purgeTimer: NodeJS.Timeout | null = null;
  let driveTimer: NodeJS.Timeout | null = null;
  app.close = async () => {
    if (purgeTimer) clearInterval(purgeTimer);
    if (driveTimer) clearInterval(driveTimer);
    await app.worker.stop();
    await db.close();
  };
  if (opts.seed ?? cfg.demoSeed) await seedDemo(app);
  if (opts.startWorker ?? true) {
    app.worker.start();
    const purge = () => db.run("insert into jobs (type, priority, dedupe_key) values ('purge_expired', 5, 'purge_expired') on duplicate key update id = id").then(() => app.worker.poke(), () => {});
    void purge();
    purgeTimer = setInterval(purge, 10 * 60_000);
    purgeTimer.unref();
    // Phase 3: automatic Google Drive sync (polling the Changes API; see docs/PHASE3.md for why not push).
    const driveTick = () => void maybeScheduleSync(app).catch((e) => console.error("[drive] scheduler", (e as Error).message));
    driveTick();
    driveTimer = setInterval(driveTick, cfg.driveSchedulerMs);
    driveTimer.unref();
    void warmUp(cfg.modelsDir).catch((e) => console.error("[face] model load failed", e));
  }
  if (secrets.generated && !cfg.production && opts.startWorker !== false) {
    console.log(`[ajm] Development secrets are in ${cfg.dataDir}\\dev-secrets.json (admin password: ${secrets.adminPassword}). Run \`npm run setup\` to create .env.local instead.`);
  }
  return app;
}

const g = globalThis as unknown as { __ajmApp?: Promise<App>; __ajmAppShape?: number };
/** Bump when App gains members or migrations: a dev server then rebuilds its cached backend on the next request. */
const APP_SHAPE = 2;

/** The process-wide backend, created on first use and kept across hot reloads. */
export function getApp(): Promise<App> {
  if (g.__ajmApp && g.__ajmAppShape !== APP_SHAPE) {
    const old = g.__ajmApp;
    g.__ajmApp = undefined;
    void old.then((a) => a.close()).catch(() => {});
  }
  if (!g.__ajmApp) {
    g.__ajmAppShape = APP_SHAPE;
    g.__ajmApp = createApp();
    g.__ajmApp.catch(() => { g.__ajmApp = undefined; });
  }
  return g.__ajmApp;
}
