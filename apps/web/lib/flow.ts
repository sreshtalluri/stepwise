/** Processing milestones, early counts and detector keypoints. */
import type { LoopSpan } from "../../../packages/navigation/src/core";
import type { MotionResult } from "./motion";
import type { JobStatus } from "./jobStatus";
import { processing as copy } from "./copy";

// ------------------------------------------------------------------ steps

export type StepState = "done" | "now" | "wait";
export interface Step {
  key: "clip" | "dancers" | "body";
  label: string;
  state: StepState;
  note: string;
}

/**
 * Three steps, each with the real result it produced. Every "done" here is
 * driven by a milestone the service actually sent (or by success itself);
 * `progress` only decides which unfinished step is "now". process_clip's
 * fractions: detecting is 0.10–0.25, building the body 0.25–0.95, the 3D file
 * 0.97.
 */
export function flowSteps(status: JobStatus | null): Step[] {
  const m = status?.milestones ?? {};
  const state = status?.state ?? "queued";
  const p = status?.progress ?? 0;
  const done = state === "succeeded";
  const s = copy.steps;

  const dancers: Step =
    m.dancers != null
      ? { key: "dancers", label: s.dancers, state: "done", note: s.dancersFound(m.dancers) }
      : done
        ? { key: "dancers", label: s.dancers, state: "done", note: "" }
        : state === "processing" && p >= 0.1
          ? { key: "dancers", label: s.dancers, state: "now", note: s.looking }
          : { key: "dancers", label: s.dancers, state: "wait", note: s.waiting };

  let body: Step;
  if (done) body = { key: "body", label: s.body, state: "done", note: s.ready };
  else if (m.frames_done != null && m.frames_total) {
    body = { key: "body", label: s.body, state: "now", note: s.frames(m.frames_done, m.frames_total) };
  } else if (state === "processing" && p >= 0.95) {
    body = { key: "body", label: s.body, state: "now", note: s.finishing };
  } else body = { key: "body", label: s.body, state: "wait", note: s.waiting };

  return [{ key: "clip", label: s.clip, state: "done", note: s.playing }, dancers, body];
}

// ---------------------------------------------------------------- failure

/**
 * The failed screen's line. A non-retryable failure's message is the service's
 * own sentence, shown as-is. A retryable failure's message is the raw exception
 * text (modal_app.py pipeline_error / export_error): that is for Sentry, never
 * the page, so it gets our line instead.
 */
export function failedBody(error: { message: string; retryable: boolean }): string {
  return error.retryable ? copy.failedRetryable : error.message;
}

// ---------------------------------------------------------------- handoff

/**
 * Into the lesson, carrying the speed and the loop the learner was on. Query
 * params rather than sessionStorage: they survive a reload and a copied link,
 * and the lesson ignores anything it does not recognise.
 */
export function handoffHref(jobId: string, speed: number, loop: LoopSpan | null): string {
  const q = new URLSearchParams();
  if (speed !== 1) q.set("speed", String(speed));
  if (loop) q.set("loop", `${loop.startCount}-${loop.endCount}`);
  const s = q.toString();
  return `/lesson/${encodeURIComponent(jobId)}${s ? `?${s}` : ""}`;
}

/** The lesson's side of `handoffHref`. Unknown speeds and bad loops are dropped. */
export function parseHandoff(
  search: string,
  speeds: readonly number[],
  countTotal: number,
): { speed: number | null; loop: LoopSpan | null } {
  const q = new URLSearchParams(search);
  const sp = Number(q.get("speed"));
  const speed = speeds.includes(sp) ? sp : null;
  // Whole counts or "and"s: 9-16, 3.5-6.
  const m = /^(\d+(?:\.5)?)-(\d+(?:\.5)?)$/.exec(q.get("loop") ?? "");
  let loop: LoopSpan | null = null;
  if (m) {
    const a = Number(m[1]);
    const b = Math.min(Number(m[2]), countTotal);
    if (a >= 1 && a <= b) loop = { startCount: a, endCount: b };
  }
  return { speed, loop };
}

// ------------------------------------------------------------- detections

/** GET /jobs/{id}/detections — see services/motion-api/milestones.py. */
export interface Detections {
  /** Present on grouped lessons, before 3D has necessarily finished. */
  routines?: { lead: number; members: number[] }[];
  fps: number;
  width: number;
  height: number;
  times: number[];
  dancers: { id: number; points: (([number, number] | null)[] | null)[] }[];
}

/** Index of the detection sample nearest `t`, or -1 past the sampled range. */
export function detectionIndex(d: Detections, t: number): number {
  if (!d.times.length) return -1;
  const i = Math.round((t - d.times[0]) * d.fps);
  if (i < 0) return 0;
  return i < d.times.length ? i : -1;
}

/** COCO-17 limbs. Face points beyond the nose are left out: noise at this size. */
export const COCO_BONES: [number, number][] = [
  [5, 7], [7, 9], [6, 8], [8, 10], [5, 6], [5, 11], [6, 12], [11, 12],
  [11, 13], [13, 15], [12, 14], [14, 16],
];

type EarlyCounts = NonNullable<JobStatus["milestones"]>["counts"];

/** Only delivered evidence is shown. In particular an absent proposal
 * never gives the placeholder tempo a detector confidence. */
export function earlyProposal(c: EarlyCounts, duration: number): MotionResult["proposed_counts"] {
  if (!c || !Number.isFinite(c.bpm + c.count_one_s + c.seconds_per_count + c.confidence)
      || c.seconds_per_count < .04 || c.seconds_per_count > 60) return;
  return {
    ...c, count_total: Math.max(1, Math.ceil((duration-c.count_one_s)/c.seconds_per_count)),
    count_one_confidence: c.count_one_confidence ?? 0,
    alternates: [], warnings: [], count_one_source: "detector",
  };
}

export function isDetections(input: unknown): input is Detections {
  const d = input as Partial<Detections> | null;
  return !!d && !!d.fps && d.fps > 0 && !!d.height && d.height > 0 && !!d.width && d.width > 0 &&
    Array.isArray(d.times) && d.times.length > 0 && Array.isArray(d.dancers) &&
    d.dancers.every((p) => Number.isInteger(p?.id) && Array.isArray(p.points) && p.points.length === d.times?.length) &&
    (d.routines == null || (Array.isArray(d.routines) &&
      d.routines.every((r) => Number.isInteger(r?.lead) && Array.isArray(r.members))));
}
