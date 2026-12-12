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

export const MAX_SECONDS = 180;
export const MAX_AUDIO_BYTES = 32 * 1024 * 1024;
export interface FileOptions {
  signal?: AbortSignal;
  onProgress?: (pct: number) => void;
  invite?: string;
  audio?: File;
  audioOffsetS?: number;
}

function addAudio(body: FormData, { audio, audioOffsetS = 0 }: FileOptions) {
  if (!audio) return;
  body.append("audio", audio);
  body.append("audio_offset_s", String(audioOffsetS));
}

function auth(invite?: string): Record<string, string> {
  return invite ? { "X-Invite-Code": invite } : {};
}

/**
 * Cloudflare's edge refuses a request body over 100 MB before the service sees it
 * (the service itself allows 100 MiB, services/motion-api/api.py MAX_UPLOAD_BYTES),
 * so the smaller is the real limit: stopped here, before a long upload fails at the end.
 */
export const MAX_FILE_BYTES = 100_000_000;
/** Bigger files go straight to R2 (sendDirect), up to the service's MAX_DIRECT_UPLOAD_BYTES. */
export const MAX_DIRECT_BYTES = 500 * 1024 * 1024;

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

export async function submitLink(url: string, invite: string, signal?: AbortSignal): Promise<Submitted> {
  try {
    const res = await fetch("/api/clips/link", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Invite-Code": invite },
      body: JSON.stringify({ url: url.trim() }), signal,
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
  options: FileOptions = {},
): Promise<Submitted> {
  const { onProgress, signal, invite, audio } = options;
  if (audio && audio.size > MAX_AUDIO_BYTES) return { error: copy.errors.audioTooLarge, kind: "file" };
  if (!file.type.startsWith("video/") && !/\.(mp4|mov|m4v|webm|mkv|avi|3gp)$/i.test(file.name)) return { error: copy.errors.wrongType, kind: "file" };
  if (file.size > MAX_DIRECT_BYTES) return { error: copy.errors.tooLargeDirect, kind: "file" };
  const seconds = await readDuration(file);
  // A clip whose duration cannot be read is not rejected here: the service
  // normalises with ffprobe and is the authority. Only a confidently over-long
  // clip is stopped, to save the upload.
  if (seconds !== null && seconds > MAX_SECONDS + 0.05) return { error: copy.errors.tooLong, kind: "file" };

  try {
    let res: Response;
    signal?.throwIfAborted();
    if (file.size + (audio?.size ?? 0) + 4096 > MAX_FILE_BYTES) {
      const direct = await sendDirect(file, (body, url) => send("PUT", url, body, onProgress, signal), undefined, options);
      if (!(direct instanceof Response)) return direct;
      res = direct;
    } else {
      const body = new FormData();
      // Field name and route both match services/motion-api's `POST /clips`.
      body.append("file", file);
      addAudio(body, options);
      res = await send("POST", "/api/clips", body, onProgress, signal, invite);
    }
    // Same rule as the link door: when the service explains the failure
    // (a 429 says when to come back), show its words, not ours.
    if (!res.ok) return failureFrom(res, copy.errors.uploadFailed);
    const { job_id: jobId } = (await res.json()) as { job_id: string };
    // Not revoked: the processing screen plays this immediately, so there is
    // no dead time while the job runs (DESIGN.md §7c).
    // With replacement music use the prepared clip, never the original song.
    if (!audio && file.size <= 64 * 1024 * 1024 && document.createElement("video").canPlayType(file.type)) {
      rememberLocalClip(jobId, URL.createObjectURL(file));
    }
    return { jobId };
  } catch {
    return { error: copy.errors.uploadFailed, kind: "unreachable" };
  }
}

/** XHR, not fetch: fetch cannot report upload progress. Rejects on a network failure or an abort. */
function send(method: string, url: string, body: XMLHttpRequestBodyInit, onProgress?: (pct: number) => void,
  signal?: AbortSignal, invite?: string): Promise<Response> {
  return new Promise<Response>((ok, fail) => {
    const xhr = new XMLHttpRequest();
    signal?.throwIfAborted();
    xhr.open(method, url);
    if (invite) xhr.setRequestHeader("X-Invite-Code", invite);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(Math.floor((100 * e.loaded) / e.total));
    xhr.onload = () => ok(new Response(xhr.status === 204 ? null : xhr.responseText, { status: xhr.status }));
    xhr.onerror = xhr.onabort = () => fail(new Error("upload failed"));
    const cancel = () => xhr.abort();
    signal?.addEventListener("abort", cancel, { once: true });
    xhr.onloadend = () => signal?.removeEventListener("abort", cancel);
    xhr.send(body);
  });
}

/**
 * A file over the edge's 100 MB: straight into R2 with a presigned PUT, then
 * `POST /clips/finalize`, which takes it through the same checks as `POST /clips`
 * and answers the same way. The service answers 404 when R2 is not configured:
 * then the 100 MB limit stands. The bucket needs a CORS rule allowing PUT from
 * the site (docs/research/long-clips.md), or the PUT fails as a network error.
 */
export async function sendDirect(
  file: File,
  put: (body: Blob, url: string) => Promise<Response>,
  fetchImpl: typeof fetch = (u, i) => fetch(u, i),
  options: FileOptions = {},
): Promise<Response | { error: string; kind: Failure }> {
  // The exact byte count is signed into the PUT: R2 refuses a body of any other length.
  const start = await fetchImpl("/api/clips/direct", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...auth(options.invite) },
    signal: options.signal,
    body: JSON.stringify({ bytes: file.size }),
  });
  if (start.status === 404) return { error: copy.errors.tooLarge, kind: "file" };
  if (start.status === 413) return { error: copy.errors.tooLargeDirect, kind: "file" };
  if (!start.ok) return failureFrom(start, copy.errors.uploadFailed);
  const { clip_id, upload_url, max_bytes } = (await start.json()) as { clip_id: string; upload_url: string; max_bytes: number };
  if (file.size > max_bytes) return { error: copy.errors.tooLargeDirect, kind: "file" };
  const stored = await put(file, upload_url);
  if (!stored.ok) return { error: copy.errors.uploadFailed, kind: "unreachable" };
  if (options.audio) {
    const body = new FormData();
    body.append("clip_id", clip_id);
    addAudio(body, options);
    return fetchImpl("/api/clips/finalize/audio", {
      method: "POST", headers: auth(options.invite), body, signal: options.signal,
    });
  }
  return fetchImpl("/api/clips/finalize", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...auth(options.invite) },
    signal: options.signal,
    body: JSON.stringify({ clip_id }),
  });
}

/** Duration in seconds, or null if the browser cannot tell us. */
export function readDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "metadata";
    const done = (value: number | null) => {
      clearTimeout(timer);
      video.onloadedmetadata = video.onerror = null;
      video.removeAttribute("src");
      URL.revokeObjectURL(url);
      resolve(value);
    };
    const timer = setTimeout(() => done(null), 6000);
    video.onloadedmetadata = () => done(Number.isFinite(video.duration) ? video.duration : null);
    video.onerror = () => done(null);
    video.src = url;
  });
}
