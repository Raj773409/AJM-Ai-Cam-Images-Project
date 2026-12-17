import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp, { type Metadata, type OutputInfo, type Sharp } from "sharp";
import { InvalidImageError } from "./face-engine";

/**
 * Files kept per photo, in a private folder outside the web root (served only through authorised API routes):
 *   original   the uploaded or Drive file, byte-for-byte unchanged (Phase 3). Used for downloads.
 *   full.jpg   rotation applied, metadata removed, at most 4096 px. Used for face indexing, and for downloads of
 *              photos stored before Phase 3, which have no original.
 *   preview.webp (1600 px) and thumb.webp (480 px) for the gallery. Created at import, or on first request
 *              when thumbnail generation is turned off in the sync settings.
 */
export const VARIANTS = {
  thumb: { file: "thumb.webp", type: "image/webp" },
  preview: { file: "preview.webp", type: "image/webp" },
  full: { file: "full.jpg", type: "image/jpeg" },
  original: { file: "original", type: "application/octet-stream" }
} as const;
export type Variant = keyof typeof VARIANTS;

/** Formats accepted for event photos. HEIC/HEIF, RAW, GIF and TIFF are rejected as unsupported. */
export const SUPPORTED = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" } as const;
export const SUPPORTED_MIME = Object.values(SUPPORTED) as string[];
export class UnsupportedImageError extends InvalidImageError {}

const photoDir = (root: string, id: string) => {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error("bad photo id");
  return path.join(root, "photos", id);
};
export const variantPath = (root: string, id: string, v: Variant) => path.join(photoDir(root, id), VARIANTS[v].file);

async function put(file: string, data: Buffer) {
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, data);
  await rename(tmp, file); // atomic replace: a re-import never leaves a half-written file behind
}

const SIZES = { preview: { px: 1600, q: 82 }, thumb: { px: 480, q: 74 } } as const;
const renderSmall = (base: Sharp, v: "preview" | "thumb") => base.clone().resize({ width: SIZES[v].px, height: SIZES[v].px, fit: "inside", withoutEnlargement: true }).webp({ quality: SIZES[v].q }).toBuffer();

/** Capture time from EXIF (DateTimeOriginal if present, else DateTime), read without a full EXIF parser. */
function exifTime(exif?: Buffer) {
  if (!exif) return null;
  const all = exif.toString("latin1").match(/\d{4}:\d{2}:\d{2} \d{2}:\d{2}:\d{2}/g);
  if (!all?.length) return null;
  const s = all[all.length > 1 ? 1 : 0]; // DateTimeOriginal follows DateTime in the usual IFD order
  const d = new Date(s.replace(/^(\d{4}):(\d{2}):(\d{2}) /, "$1-$2-$3T") + "Z");
  return Number.isNaN(d.getTime()) ? null : d;
}

export type StoredPhoto = {
  width: number; height: number; bytes: number; dhash: string;
  mime: string; originalBytes: number; originalWidth: number; originalHeight: number;
  takenAt: Date | null; metadata: Record<string, unknown>;
};

/**
 * Validates and stores one photo. The original is kept unchanged; the derived files have EXIF and GPS removed.
 * Throws UnsupportedImageError for formats other than JPEG, PNG and WebP, and InvalidImageError for broken files.
 */
export async function storePhoto(root: string, id: string, input: Buffer, opts: { previews?: boolean } = {}): Promise<StoredPhoto> {
  let meta: Metadata;
  try {
    meta = await sharp(input, { failOn: "error", limitInputPixels: 120_000_000 }).metadata();
  } catch (e) {
    throw new InvalidImageError(`Could not read the image: ${(e as Error).message}`);
  }
  const format = meta.format as string | undefined;
  if (!format || !(format in SUPPORTED)) throw new UnsupportedImageError(`Unsupported image format${format ? ` (${format})` : ""}. Use JPEG, PNG or WebP.`);
  if (!meta.width || !meta.height) throw new InvalidImageError("Image has no size");
  let base: Sharp;
  let full: { data: Buffer; info: OutputInfo };
  try {
    base = sharp(input, { failOn: "error", limitInputPixels: 120_000_000 }).rotate();
    // Decoding the whole image here is the integrity check: a truncated or corrupt file fails now, not later.
    full = await base.clone().resize({ width: 4096, height: 4096, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 90 }).toBuffer({ resolveWithObject: true }); // plain libjpeg: mozjpeg is ~15x slower for ~6% smaller files
  } catch (e) {
    throw new InvalidImageError(`The image is damaged or incomplete: ${(e as Error).message}`);
  }
  const dir = photoDir(root, id);
  await mkdir(dir, { recursive: true });
  await put(path.join(dir, VARIANTS.original.file), input);
  await put(path.join(dir, VARIANTS.full.file), full.data);
  if (opts.previews !== false) {
    const preview = await renderSmall(base, "preview");
    await put(path.join(dir, VARIANTS.preview.file), preview);
    await put(path.join(dir, VARIANTS.thumb.file), await renderSmall(sharp(preview), "thumb")); // from the preview: no third decode of the original
  } else {
    await rm(path.join(dir, VARIANTS.preview.file), { force: true });
    await rm(path.join(dir, VARIANTS.thumb.file), { force: true });
  }
  const rotated = (meta.orientation ?? 1) >= 5;
  return {
    width: full.info.width,
    height: full.info.height,
    bytes: full.data.length,
    dhash: await dhash(full.data),
    mime: SUPPORTED[format as keyof typeof SUPPORTED],
    originalBytes: input.length,
    originalWidth: rotated ? meta.height : meta.width,
    originalHeight: rotated ? meta.width : meta.height,
    takenAt: exifTime(meta.exif),
    metadata: { format, space: meta.space, channels: meta.channels, depth: meta.depth, density: meta.density, hasAlpha: meta.hasAlpha, orientation: meta.orientation ?? 1, progressive: meta.isProgressive ?? false }
  };
}

/** Reads a stored file, creating a missing preview or thumbnail from full.jpg on first use (and keeping it). */
export async function readVariant(root: string, id: string, v: Variant) {
  try {
    return await readFile(variantPath(root, id, v));
  } catch (e) {
    if ((v !== "preview" && v !== "thumb") || (e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    const data = await renderSmall(sharp(await readFile(variantPath(root, id, "full"))), v);
    await put(variantPath(root, id, v), data);
    return data;
  }
}
export const variantSize = async (root: string, id: string, v: Variant) => (await stat(variantPath(root, id, v))).size;
export const hasVariant = (root: string, id: string, v: Variant) => stat(variantPath(root, id, v)).then(() => true, () => false);
export const deletePhotoFiles = (root: string, id: string) => rm(photoDir(root, id), { recursive: true, force: true });

/** 64-bit difference hash of a 9x8 greyscale thumbnail: near-identical photos differ by a few bits. */
export async function dhash(input: Buffer): Promise<string> {
  const px = await sharp(input).greyscale().resize(9, 8, { fit: "fill" }).raw().toBuffer();
  let bits = 0n;
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits = (bits << 1n) | (px[y * 9 + x] > px[y * 9 + x + 1] ? 1n : 0n);
  return bits.toString(16).padStart(16, "0");
}
