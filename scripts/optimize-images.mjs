// Downloads the photos listed in scripts/images.json and writes public/scenes/<name>-900.webp and -1920.webp,
// plus public/scenes/CREDITS.md. Run with: npm run images
// Each entry: { name, url, title, creator, license, landing, grade?: "night" | "warm" | "dusk", focus?: "centre" | "top" | ... }
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "..", "public", "scenes");
const cache = join(here, ".cache");
mkdirSync(out, { recursive: true });
mkdirSync(cache, { recursive: true });
const list = JSON.parse(readFileSync(join(here, "images.json"), "utf8"));
const UA = { "User-Agent": "AJMSiteBuilder/1.0 (image pipeline)" };
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** Wikimedia serves fixed thumbnail widths; ask for 1920 px (or the original when smaller) instead of the full file. */
function source(url, width) {
  const wm = url.match(/^(https:\/\/upload\.wikimedia\.org\/wikipedia\/commons)\/(\w\/\w\w)\/([^/]+)$/);
  if (!wm || (width && width <= 1920)) return url;
  return `${wm[1]}/thumb/${wm[2]}/${wm[3]}/1920px-${wm[3]}${/\.tiff?$/i.test(wm[3]) ? ".jpg" : ""}`;
}

async function fetchImage(entry) {
  const file = join(cache, `${entry.name}.bin`);
  if (existsSync(file)) return readFileSync(file);
  const url = source(entry.url, entry.w);
  for (let tries = 0; tries < 6; tries++) {
    const res = await fetch(url, { headers: UA });
    if (res.ok) {
      const buf = Buffer.from(await res.arrayBuffer());
      writeFileSync(file, buf);
      return buf;
    }
    if (res.status !== 429 && res.status < 500) throw new Error(`${res.status} ${url}`);
    await wait(3000 + tries * 5000);
  }
  throw new Error(`gave up on ${url}`);
}

/** Colour grades, so photos from different sources sit together. */
function grade(img, kind) {
  // Channel mixes rather than tint(): tint replaces colour, these only shift it.
  if (kind === "night") return img.modulate({ brightness: 0.55, saturation: 0.8 }).recomb([[0.8, 0, 0], [0, 0.88, 0], [0, 0.05, 1.05]]);
  if (kind === "dusk") return img.modulate({ brightness: 0.85 }).recomb([[1.05, 0.03, 0], [0, 0.95, 0], [0, 0, 0.9]]);
  if (kind === "warm") return img.modulate({ saturation: 1.06 }).recomb([[1.04, 0.02, 0], [0, 1, 0], [0, 0, 0.92]]);
  return img;
}

const credits = ["# Photo credits", "", "Photos are resized and colour-graded for this site.", ""];
for (const entry of list) {
  try {
    const buf = await fetchImage(entry);
    for (const width of [900, 1920]) {
      const height = entry.ratio ? Math.round(width / entry.ratio) : undefined;
      let img = sharp(buf).rotate().resize({ width, height, fit: "cover", position: entry.focus ?? "attention", withoutEnlargement: false });
      img = grade(img, entry.grade);
      await img.webp({ quality: width > 1000 ? 74 : 72, effort: 5 }).toFile(join(out, `${entry.name}-${width}.webp`));
    }
    credits.push(`- **${entry.name}**: "${entry.title}" by ${entry.creator || "unknown"}, ${entry.license.toUpperCase()}. ${entry.landing}`);
    console.log("ok", entry.name);
    await wait(entry.url.includes("wikimedia") ? 1500 : 200);
  } catch (error) {
    console.log("FAIL", entry.name, error.message);
  }
}
writeFileSync(join(out, "CREDITS.md"), credits.join("\n") + "\n");
