"use client";

import { useEffect, useState } from "react";
import { processing } from "./copy";

// Type-only import: erased at build time, so nothing outside apps/web is
// bundled and no workspace/transpile config is needed. Queued / processing /
// failed state lives in the job-status contract and NEVER in MotionResult —
// see packages/motion-contract/schema/job-status.schema.json.
import type { JobStatus } from "../../../packages/motion-contract/src/ts/generated/job-status";

export type { JobStatus };

const STATES = ["queued", "processing", "succeeded", "failed"] as const;

/**
 * Minimum shape guard at the network boundary. The full ajv validator lives in
 * the contract package; pulling it into the browser bundle to re-check our own
 * API is not worth the kilobytes. This only has to stop a malformed payload
 * from rendering a broken screen.
 *
 * ponytail: shallow guard. Swap in @stepwise/motion-contract's validator if
 * the API ever gains a second producer.
 */
export function isJobStatus(value: unknown): value is JobStatus {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.job_id === "string" &&
    typeof v.stage_message === "string" &&
    STATES.includes(v.state as (typeof STATES)[number])
  );
}

/**
 * Loose time remaining — docs/DESIGN.md §7c. Never a false-precision
 * countdown, and never a hardcoded "about two minutes": the estimate is
 * extrapolated from how long *this* job has actually taken so far. The PRD's
 * 2–4 minute figure comes from an FPS number it says could not be re-verified,
 * so no surface states it as fact.
 *
 * Returns null when there is nothing honest to say yet.
 *
 * `fromProgress` is where the job was when this page started watching: a page
 * reopened at 50% has watched only the last stretch, and dividing that time by the
 * whole 50% read "Nearly there" with minutes to go.
 */
export function timeRemaining(
  status: Pick<JobStatus, "state" | "progress">,
  elapsedMs: number,
  fromProgress = 0,
): string | null {
  if (status.state === "queued") return processing.queued;
  if (status.state !== "processing") return null;

  const p = status.progress;
  // Below 5% the extrapolation is noise, and elapsed must be long enough to
  // mean anything.
  if (p === null || p - fromProgress < 0.05 || elapsedMs < 4000) return null;
  if (p >= 0.95) return processing.almostDone;

  const remainingMs = (elapsedMs / (p - fromProgress)) * (1 - p);
  const minutes = Math.round(remainingMs / 60000);
  if (minutes < 1) return processing.almostDone;
  return processing.remaining(minutes);
}

/**
 * The clip the learner just picked, so the processing screen can play it
 * immediately instead of waiting for a round trip (DESIGN.md §7c: there is no
 * dead time). A blob URL survives a client-side route change but not a real
 * reload, which is correct — on a reopened link the screen falls back to the
 * service's copy.
 */
const CLIP_KEY = "stepwise.localclip.";

export function rememberLocalClip(jobId: string, blobUrl: string): void {
  try {
    const previous = localClipUrl(jobId);
    if (previous && previous !== blobUrl) URL.revokeObjectURL(previous);
    sessionStorage.setItem(CLIP_KEY + jobId, blobUrl);
  } catch {
    /* fall back to the served copy */
  }
}

export function localClipUrl(jobId: string): string | null {
  try {
    const raw = sessionStorage.getItem(CLIP_KEY + jobId);
    return raw?.startsWith("blob:" + window.location.origin + "/") ? raw : null;
  } catch {
    return null;
  }
}

export function releaseClip(jobId: string) {
  try {
    const url = localClipUrl(jobId);
    if (url) URL.revokeObjectURL(url);
    sessionStorage.removeItem(CLIP_KEY + jobId);
  } catch { /* storage blocked */ }
}

export type JobFeed =
  | { kind: "loading" }
  | { kind: "ok"; status: JobStatus; history: string[]; elapsedMs: number; fromProgress: number }
  | { kind: "unreachable" }
  /** 404 no such job, 410 removed: final, so the poll stops. */
  | { kind: "gone"; status: 404 | 410 };

/**
 * Polls the job service. The job survives a closed tab (it is a queue, not a
 * session), so this is a plain poll with no reconnect ceremony.
 *
 * `history` is the list of distinct stage messages this client has seen, in
 * order. The contract carries only the *current* stage, and inventing past
 * ones would be a lie — so the checklist on screen is exactly what the service
 * actually reported while we were watching.
 *
 * In the queue it asks every QUEUED_POLL_MS instead (a queue moves slowly and every
 * open tab polls the same service), and a hidden tab does not ask at all until it
 * is shown again.
 */
export const QUEUED_POLL_MS = 12_000;
export function useJobStatus(jobId: string, intervalMs = 2000, epoch = 0): JobFeed {
  const [feed, setFeed] = useState<JobFeed>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    // A new epoch (after POST /retry) starts watching afresh.
    setFeed({ kind: "loading" });
    const startedAt = Date.now();
    let history: string[] = [];
    let fromProgress: number | null = null;

    const poll = async () => {
      try {
        const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, {
          cache: "no-store",
        });
        if (res.status === 404 || res.status === 410) {
          if (!cancelled) setFeed({ kind: "gone", status: res.status });
          return;
        }
        if (!res.ok) throw new Error(String(res.status));
        const body: unknown = await res.json();
        if (!isJobStatus(body)) throw new Error("malformed job status");
        if (cancelled) return;

        const message = body.stage_message.trim();
        if (message && history[history.length - 1] !== message) {
          history = [...history, message];
        }
        setFeed({
          kind: "ok",
          status: body,
          history,
          elapsedMs: Date.now() - startedAt,
          fromProgress: (fromProgress ??= body.progress ?? null) ?? 0,
        });
        if (body.state === "queued" || body.state === "processing") {
          later(body.state === "queued" ? QUEUED_POLL_MS : intervalMs);
        }
      } catch {
        if (cancelled) return;
        setFeed((prev) => (prev.kind === "ok" ? prev : { kind: "unreachable" }));
        later(intervalMs * 2);
      }
    };
    /** The next poll, or none while the tab is hidden: `onShow` polls then. */
    let parked = false;
    const later = (ms: number) => {
      if (document.hidden) parked = true;
      else timer = setTimeout(poll, ms);
    };
    const onShow = () => {
      if (document.hidden || !parked) return;
      parked = false;
      void poll();
    };
    document.addEventListener("visibilitychange", onShow);

    let timer: ReturnType<typeof setTimeout> = setTimeout(poll, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [jobId, intervalMs, epoch]);

  return feed;
}
