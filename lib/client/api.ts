/** Browser-side API helpers for the photo search. */

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public fields?: Record<string, string>) {
    super(message);
  }
}

export async function api<T>(url: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { credentials: "same-origin", ...init });
  } catch {
    throw new ApiError(0, "offline", "We couldn't reach the server. Check your connection and try again.");
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.error || "error", body.message || "Something went wrong. Please try again.", body.fields);
  return body as T;
}

export const postJson = <T,>(url: string, body: unknown, method = "POST") =>
  api<T>(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export type Tier = "strong" | "likely" | "possible";
export type Photo = {
  id: string;
  width: number;
  height: number;
  caption: string;
  album: string;
  albumId: string;
  tier?: Tier;
  duplicates?: number;
  urls: { thumb: string; preview: string; full: string };
};

export type SearchStatus = {
  id: string;
  status: "queued" | "processing" | "completed" | "no_match" | "no_face" | "rejected" | "failed" | "deleted" | "expired";
  stage: string;
  progress: number;
  error: string | null;
  issues: string[];
  matches: number;
  possible: number;
  queued: number;
};

export const TIER_LABEL: Record<Tier, string> = { strong: "Strong match", likely: "Likely match", possible: "Possible match" };

/** Saves a Blob through a temporary link. */
export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Downloads a ZIP of the given photos, reporting progress from 0 to 1. */
export async function downloadZip(photoIds: string[], onProgress: (p: number) => void) {
  const res = await fetch("/api/download", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ photoIds }) });
  if (!res.ok || !res.body) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body.error || "error", body.message || "The download didn't start. Please try again.");
  }
  const total = Number(res.headers.get("content-length")) || 0;
  const reader = res.body.getReader();
  const chunks: BlobPart[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value as BlobPart);
    got += value.length;
    if (total) onProgress(got / total);
  }
  onProgress(1);
  saveBlob(new Blob(chunks, { type: "application/zip" }), "ajm-christmas-photos.zip");
  return Number(res.headers.get("x-photo-count")) || photoIds.length;
}
