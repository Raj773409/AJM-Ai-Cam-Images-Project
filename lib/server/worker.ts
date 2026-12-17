import type { App } from "./app";
import { indexPhoto } from "./indexer";
import { runSearch } from "./search";
import { purgeExpired } from "./retention";
import { runSync } from "./drive/sync";
import { importDriveFile, markImportFailed } from "./drive/importer";
import { getSettings } from "./drive/settings";

type DbJob = { id: number; type: string; payload: { photoId?: string; fileId?: string; mode?: "changes" | "full"; trigger?: string }; attempts: number; max_attempts: number };
type Lane = "cpu" | "io";

/**
 * In-process background worker with two lanes:
 *  - cpu: visitor searches (held in memory: a selfie is never written to the database or disk), face indexing
 *    and maintenance. One at a time: ONNX Runtime already uses every CPU core for a single inference.
 *  - io:  Google Drive discovery and imports (download, validate, thumbnails). Up to `maxConcurrent` in parallel,
 *    from the sync settings; only one discovery (drive_sync) runs at a time.
 * Jobs live in the `jobs` table, so they survive restarts. Failures retry with exponential backoff; after
 * max_attempts a job stays as 'failed' (the dead-letter list) until an administrator retries it.
 */
export class Worker {
  private searches: { sessionId: string; selfie: Buffer }[] = [];
  private running = false;
  private ioActive = 0;
  private timer: NodeJS.Timeout | null = null;
  private stopped = true;
  private idle: (() => void)[] = [];

  constructor(private app: App) {}

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.schedule(0);
  }

  async stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    while (this.running || this.ioActive > 0) await new Promise((r) => setTimeout(r, 20));
  }

  get pendingSearches() { return this.searches.length; }
  get activeImports() { return this.ioActive; }

  enqueueSearch(sessionId: string, selfie: Buffer) {
    this.searches.push({ sessionId, selfie });
    this.poke();
  }

  /** Run the next item now instead of waiting for the poll interval. */
  poke() {
    if (this.stopped) return;
    if (!this.running) this.schedule(0);
    void this.pumpIo();
  }

  /** Resolves when every queue is empty (used by tests and the seed step). */
  async drain(timeoutMs = 600_000) {
    const until = Date.now() + timeoutMs;
    for (;;) {
      if (this.stopped) {
        // Not running in the background (tests): do the work right here, one item at a time.
        if (!(await this.tick())) {
          const [{ n }] = await this.app.db.query<{ n: number }>("select count(*) as n from jobs where status = 'queued'");
          if (n === 0) return;
          await new Promise((r) => setTimeout(r, 25)); // jobs waiting for their backoff
        }
      } else if (!this.running && !this.searches.length && this.ioActive === 0) {
        const [{ n }] = await this.app.db.query<{ n: number }>("select count(*) as n from jobs where status in ('queued', 'running') and run_after <= now()");
        if (n === 0) return;
      }
      if (Date.now() > until) throw new Error("worker did not drain in time");
      if (!this.stopped) await new Promise<void>((r) => { this.idle.push(r); setTimeout(r, 50); });
    }
  }

  private schedule(ms: number) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.loop(), ms);
  }

  private async loop() {
    if (this.running || this.stopped) return;
    const worked = await this.tickCpu();
    void this.pumpIo();
    if (!this.stopped) this.schedule(worked ? 0 : this.app.cfg.workerPollMs);
  }

  /** Starts io jobs until the concurrency limit is reached or the queue is empty. */
  private async pumpIo() {
    if (this.stopped) return;
    let limit = 2;
    try { limit = (await getSettings(this.app.db)).maxConcurrent; } catch { /* database closing */ }
    while (!this.stopped && this.ioActive < limit) {
      this.ioActive++;
      let job: DbJob | undefined;
      try { job = await this.pick("io"); } catch { job = undefined; }
      if (!job) { this.ioActive--; break; }
      void this.run(job).finally(() => { this.ioActive--; this.idle.splice(0).forEach((r) => r()); void this.pumpIo(); });
    }
  }

  /** Processes one item from either lane (tests drive the worker through this). */
  async tick(): Promise<boolean> {
    if (await this.tickCpu()) return true;
    const job = await this.pick("io");
    if (!job) return false;
    this.ioActive++;
    try { await this.run(job); } finally { this.ioActive--; }
    return true;
  }

  private async tickCpu(): Promise<boolean> {
    if (this.running) return true;
    this.running = true;
    try {
      const search = this.searches.shift();
      if (search) {
        await runSearch(this.app, search.sessionId, search.selfie);
        return true;
      }
      const job = await this.pick("cpu");
      if (!job) return false;
      await this.run(job);
      return true;
    } finally {
      this.running = false;
      this.idle.splice(0).forEach((r) => r());
    }
  }

  /** Claims the next due job of a lane. SKIP LOCKED lets several processes share the queue without waiting on each other. */
  private async pick(lane: Lane) {
    return this.app.db.tx(async (t) => {
      const [job] = await t.query<DbJob>(
        `select id, type, payload, attempts, max_attempts from jobs j
         where lane = $1 and status = 'queued' and run_after <= now()
           and not (j.type = 'drive_sync' and exists (select 1 from jobs r where r.type = 'drive_sync' and r.status = 'running'))
         order by priority desc, run_after, id limit 1 for update skip locked`,
        [lane]
      );
      if (!job) return undefined;
      await t.run("update jobs set status = 'running', locked_at = now(), attempts = attempts + 1 where id = $1", [job.id]);
      return { ...job, attempts: job.attempts + 1 } as DbJob;
    });
  }

  private async run(job: DbJob) {
    const t = performance.now();
    try {
      switch (job.type) {
        case "index_photo": await indexPhoto(this.app, job.payload.photoId!); break;
        case "purge_expired": await purgeExpired(this.app); break;
        case "drive_sync": await runSync(this.app, job.payload); break;
        case "drive_import": await importDriveFile(this.app, job.payload.fileId!); break;
        default: throw Object.assign(new Error(`unknown job type ${job.type}`), { permanent: true });
      }
      await this.app.db.query("update jobs set status = 'done', finished_at = now(), error = null, duration_ms = $2 where id = $1", [job.id, Math.round(performance.now() - t)]);
    } catch (e) {
      const err = e as Error & { code?: string; permanent?: boolean; retryable?: boolean };
      const message = err.message?.slice(0, 500) || "unknown error";
      // Temporary conditions are retried with backoff: system errors (disk full, connection reset, timeouts),
      // database lock conflicts and Google errors marked retryable. Errors that carry any other code are final.
      const code = err.code ?? "";
      const transient = /^E[A-Z]+$/.test(code) || /^ER_LOCK_/.test(code) || err.retryable === true;
      const permanent = err.permanent ?? (!!code && !transient);
      const retry = !permanent && job.attempts < job.max_attempts;
      const backoff = this.app.cfg.jobBackoffSeconds * 2 ** job.attempts;
      await this.app.db.query(
        `update jobs set status = $2, error = $3, duration_ms = $4, finished_at = case when $2 = 'failed' then now() end, locked_at = null, run_after = now() + interval $5 second where id = $1`,
        [job.id, retry ? "queued" : "failed", message, Math.round(performance.now() - t), backoff]
      );
      if (job.type === "index_photo" && !retry) await this.app.db.query("update photos set status = 'failed', error = $2 where id = $1", [job.payload.photoId, message]);
      if (job.type === "drive_import") await markImportFailed(this.app, job.payload.fileId!, message, !retry);
    }
  }
}
