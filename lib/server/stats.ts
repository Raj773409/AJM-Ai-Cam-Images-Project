import type { Db } from "./db";

const DAY = 86_400_000;

/** UTC calendar days from `from` to `to` inclusive, as YYYY-MM-DD. */
export function dayList(from: Date, to: Date) {
  const out: string[] = [];
  const start = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate());
  const end = Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate());
  for (let t = start; t <= end && out.length < 1000; t += DAY) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** Midnight UTC `n - 1` days ago: the start of an n-day window ending today. */
export const daysAgo = (n: number) => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - (n - 1) * DAY);
};

/**
 * A per-day series with zero-filled gaps. `sql` must select `day` (date_format(col, '%Y-%m-%d')) and
 * numeric columns, grouped by day; every day from `from` to `to` appears once in the result.
 */
export async function dailySeries<K extends string>(db: Db, sql: string, params: unknown[], from: Date, to: Date, keys: K[]): Promise<({ day: string } & Record<K, number>)[]> {
  const rows = await db.query<{ day: string } & Record<string, number>>(sql, params);
  const by = new Map(rows.map((r) => [r.day, r]));
  return dayList(from, to).map((day) => {
    const r = by.get(day);
    return Object.assign({ day }, Object.fromEntries(keys.map((k) => [k, Number(r?.[k] ?? 0)]))) as { day: string } & Record<K, number>;
  });
}
