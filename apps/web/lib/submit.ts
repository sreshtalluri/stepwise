import { upload as copy } from "./copy";
import { rememberLocalClip } from "./jobStatus";

/**
 * The two front doors, shared by the landing hero and /upload so they cannot
 * drift: a pasted link and a video file. Both answer a job id to route to, or
 * the sentence to show and what kind of failure it was (which picks the
 * figure and the one next step, components/StateScreen.tsx StateNote).
 *
 * Failure text comes from the service and is rendered as-is. The service is
 * the only thing that saw the failure, and inventing a friendlier local
 * sentence for it is exactly the §7h mistake (see lib/copy.ts's note).
 */
export type Failure = "limit" | "invite" | "refused" | "file" | "unreachable";
export type Submitted = { jobId: string } | { error: string; kind: Failure };

const MAX_SECONDS = 60;
/**
 * Cloudflare's edge refuses a request body over 100 MB before the service sees it
 * (the service itself allows 200 MB, services/motion-api/api.py MAX_UPLOAD_BYTES),
 * so the smaller is the real limit: stopped here, before a long upload fails at the end.
 */
export const MAX_FILE_BYTES = 100_000_000;

/**
 * Wake the service before the clip is sent. It scales to zero, and its GPU pre-warm
 * starts when the upload request ARRIVES: with the service cold, its own start
 * (~8 s, docs/research/pipeline-latency.md) sat in front of that. Called when someone
 * shows they are about to add a clip (the upload page, a focus on the link field).
 * Once per page; a failure is nothing: the upload wakes it as before.
 */
let woken = false;
export function wakeApi(): void {
  if (woken) return;
  woken = true;
  void fetch("/api/health", { cache: "no-store" }).catch(() => {});
}

/**
 * A failed response from the service. Its sentence when it wrote one, in the
 * `{detail: {error: {message}}}` shape; `fallback` (ours) when it did not.
 *
 * A 413 is special: the service's detail is a bare string ("Clip is too
 * large."), and the host in front of it can refuse a big body before the
 * service sees it, so it gets our own line rather than the connection one.
 */
export async function failureFrom(res: Response, fallback: string): Promise<{ error: string; kind: Failure }> {
  if (res.status === 413) return { error: copy.errors.tooLarge, kind: "file" };
  const body = (await res.json().catch(() => null)) as { detail?: unknown } | null;
  const detail = body?.detail as { error?: { message?: unknown } } | undefined;
  const message = typeof detail === "object" && typeof detail?.error?.message === "string" ? detail.error.message : null;
  if (!message) return { error: fallback, kind: "unreachable" };
  const kind: Failure = res.status === 429 ? "limit" : res.status === 403 ? "invite" : "refused";
  return { error: message, kind };
}

export async function submitLink(url: string, invite: string): Promise<Submitted> {
  try {
    const res = await fetch("/api/clips/link", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Invite-Code": invite },
      body: JSON.stringify({ url: url.trim() }),
    });
    if (!res.ok) return failureFrom(res, copy.linkErrors.unreachable);
    const body = (await res.json().catch(() => null)) as { job_id?: string } | null;
    if (!body?.job_id) return { error: copy.linkErrors.unreachable, kind: "unreachable" };
    // No blob URL to hand the processing screen: the clip lives on the
    // service, and ProcessingScreen falls back to fetching it.
    return { jobId: body.job_id };
  } catch {
    return { error: copy.linkErrors.unreachable, kind: "unreachable" };
  }
}

/**
 * `onProgress` gets the percentage sent, and `signal` cancels the upload (the answer
 * is then an "unreachable" failure the caller ignores). XHR, not fetch: fetch cannot
 * report upload progress.
 */
export async function submitFile(
  file: File,
  { onProgress, signal }: { onProgress?: (pct: number) => void; signal?: AbortSignal } = {},
): Promise<Submitted> {
  if (!file.type.startsWith("video/")) return { error: copy.errors.wrongType, kind: "file" };
  if (file.size > MAX_FILE_BYTES) return { error: copy.errors.tooLarge, kind: "file" };
  const seconds = await readDuration(file);
  // A clip whose duration cannot be read is not rejected here: the service
  // normalises with ffprobe and is the authority. Only a confidently over-long
  // clip is stopped, to save the upload.
  if (seconds !== null && seconds > MAX_SECONDS + 0.5) return { error: copy.errors.tooLong, kind: "file" };

  try {
    const body = new FormData();
    // Field name and route both match services/motion-api's `POST /clips`.
    body.append("file", file);
    const res = await new Promise<Response>((ok, fail) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/clips");
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(Math.floor((100 * e.loaded) / e.total));
      xhr.onload = () => ok(new Response(xhr.responseText, { status: xhr.status }));
      xhr.onerror = xhr.onabort = () => fail(new Error("upload failed"));
      signal?.addEventListener("abort", () => xhr.abort());
      xhr.send(body);
    });
    // Same rule as the link door: when the service explains the failure
    // (a 429 says when to come back), show its words, not ours.
    if (!res.ok) return failureFrom(res, copy.errors.uploadFailed);
    const { job_id: jobId } = (await res.json()) as { job_id: string };
    // Not revoked: the processing screen plays this immediately, so there is
    // no dead time while the job runs (DESIGN.md §7c).
    rememberLocalClip(jobId, URL.createObjectURL(file));
    return { jobId };
  } catch {
    return { error: copy.errors.uploadFailed, kind: "unreachable" };
  }
}

/** Duration in seconds, or null if the browser cannot tell us. */
function readDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "metadata";
    const done = (value: number | null) => {
      URL.revokeObjectURL(url);
      resolve(value);
    };
    video.onloadedmetadata = () => done(Number.isFinite(video.duration) ? video.duration : null);
    video.onerror = () => done(null);
    video.src = url;
  });
}
