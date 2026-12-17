/**
 * Sliding-window rate limiter kept in memory. Good for one server process; with several instances,
 * move the counters to Redis or PostgreSQL so the limit is shared.
 */
export class RateLimiter {
  private hits = new Map<string, number[]>();

  /** Records a hit and says whether it is allowed. `retryAfter` is in seconds. */
  take(key: string, max: number, windowMs: number, now = Date.now()): { ok: boolean; retryAfter: number; remaining: number } {
    const list = (this.hits.get(key) ?? []).filter((t) => t > now - windowMs);
    if (list.length >= max) {
      this.hits.set(key, list);
      return { ok: false, retryAfter: Math.ceil((list[0] + windowMs - now) / 1000), remaining: 0 };
    }
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 50_000) this.sweep(windowMs, now);
    return { ok: true, retryAfter: 0, remaining: max - list.length };
  }

  private sweep(windowMs: number, now: number) {
    for (const [k, v] of this.hits) if (!v.some((t) => t > now - windowMs)) this.hits.delete(k);
  }
}
