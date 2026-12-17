/** Subfolders AJM never imports from: the recommended structure keeps processed copies and thumbnails there. */
export const SKIP_FOLDERS = ["processed photos", "thumbnails"];
export const isSkipped = (name: string) => SKIP_FOLDERS.includes(name.trim().toLowerCase());

/** Drive MIME types AJM imports. Other image types are recorded as unsupported; non-images are ignored. */
export const IMPORT_MIME = ["image/jpeg", "image/png", "image/webp"];
export const looksLikeImage = (mime: string, name: string) => mime.startsWith("image/") || /\.(jpe?g|png|webp|heic|heif|gif|tiff?|bmp|avif|dng|cr2|nef|arw|raf|orf|rw2)$/i.test(name);
