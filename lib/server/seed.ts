import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ingestPhoto } from "./photos";
import type { App } from "./app";

/**
 * Demo content for development (AJM_DEMO_SEED, on by default outside production).
 * The people photos are crops of the Phase 2 design mockups, which show AI-generated people,
 * so no real person's face is indexed. Decorations come from the CC0 photos in public/scenes that show no people
 * (m-candles is left out on purpose: it shows a real person by candlelight).
 */
const DEMO = [
  {
    slug: "christmas-2026", title: "Christmas Celebration 2026", date: "2026-12-25", description: "Worship, carols and fellowship at Agni Jwala Ministries.",
    albums: [
      { slug: "christmas-service", title: "Christmas Service", visibility: "public", photos: ["a-lightbox", "a-01", "a-02", "a-03", "a-04", "a-05", "a-06", "a-07", "a-08", "n-cross"] },
      { slug: "fellowship", title: "Fellowship", visibility: "match_only", photos: ["b-02", "b-03", "b-04"] },
      { slug: "family-friends", title: "Family & Friends", visibility: "match_only", photos: ["a-santa", "b-01", "b-05"] },
      { slug: "decorations", title: "Decorations", visibility: "public", photos: ["n-m-tree", "n-m-lights", "scene:m-ornaments", "scene:m-gifts"] }
    ]
  }
] as const;

export async function seedDemo(app: App) {
  const [{ n }] = await app.db.query<{ n: number }>("select count(*) as n from events");
  if (n > 0) return false;
  const fixtures = path.join(app.cfg.root, "tests", "fixtures", "events");
  if (!existsSync(fixtures)) return false;
  for (const ev of DEMO) {
    const eventId = randomUUID();
    await app.db.run("insert into events (id, slug, title, event_date, description) values ($1, $2, $3, $4, $5)", [eventId, ev.slug, ev.title, ev.date, ev.description]);
    for (const [i, al] of ev.albums.entries()) {
      const albumId = randomUUID();
      await app.db.run("insert into albums (id, event_id, slug, title, visibility, sort) values ($1, $2, $3, $4, $5, $6)", [albumId, eventId, al.slug, al.title, al.visibility, i]);
      for (const p of al.photos) {
        const file = p.startsWith("scene:") ? path.join(app.cfg.root, "public", "scenes", `${p.slice(6)}-1920.webp`) : path.join(fixtures, `${p}.jpg`);
        if (existsSync(file)) await ingestPhoto(app, albumId, path.basename(file), await readFile(file));
      }
    }
  }
  return true;
}
