/**
 * Step suggestions use the same musical clock as seeking and playback.
 * All cuts are half-open times [start, end). A slow or changing pulse,
 * a pickup, and a file ending between beats keep their actual lengths.
 *
 * No learned move names. Prefer pauses and changes of direction near a
 * subdivision of the music. If the joints are missing, fall back to counts.
 */
import { countAtTime, countLabel, timeOfCount, type CountGrid } from "../../../packages/navigation/src/core";
import type { Detections } from "./flow";
import type { Pose } from "./performers";

type XY = [number, number];
export interface MotionFrame {
  t: number;
  arms: number | null;
  legs: number | null;
  upper: number | null;
  // Average cosine reversal over visible limbs at this sample.
  reversal: number;
  highHands: boolean;
  wideFeet: boolean;
  /** Normalized separations only where both relevant joints were visible. */
  wristGap?: number;
  handHeight?: number;
  ankleGap?: number;
  kneeGap?: number;
  crossing?: boolean;
}

export type Detail = "phrase" | "move" | "detail";
export type Focus = "hands" | "feet" | "body" | "counts";
export interface PracticeStep {
  start: number;
  end: number;
  title: string;
  focus: Focus;
  /** A real frame at the accent or the change of direction. */
  moment?: number;
  cue?: string;
}
export interface PracticePlan {
  steps: PracticeStep[];
  motion: boolean;
  trimmed: boolean;
}

const EPS = 1e-5;
const clip = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const quantile = (values: number[], k: number) =>
  values.length ? values.sort((a, b) => a - b)[Math.floor(k * (values.length - 1))] : 0;
const distance = (a: XY, b: XY) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const middle = (a?: XY | null, b?: XY | null): XY | null =>
  a && b ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] : null;

function relative(pose: Pose, aspect: number, scale: number): Pose {
  if (!pose) return null;
  const hip = middle(pose[11], pose[12]);
  if (!hip) return null;
  return pose.map((p) => p ?
    [(p[0] - hip[0]) * aspect / scale, (p[1] - hip[1]) / scale] as XY : null);
}

/** Jitter guards: use a clip-relative unit of length and compare over
 * ~150 ms. Do not interpolate an occluded wrist or infer its shape. */
export function measureMotion(det: Detections | null | undefined, id: number | null): MotionFrame[] {
  const dancer = det?.dancers.find((d) => d.id === id);
  if (!det || !dancer || !det.height || !det.width || det.times.length < 5) return [];
  const aspect = det.width / det.height;
  const sizes: number[] = [];
  for (const pose of dancer.points) {
    if (!pose) continue;
    const shoulder = middle(pose[5], pose[6]);
    const hip = middle(pose[11], pose[12]);
    if (shoulder && hip) sizes.push(Math.hypot((shoulder[0] - hip[0]) * aspect, shoulder[1] - hip[1]));
  }
  const scale = quantile(sizes, 0.65);
  if (scale < 0.025) return [];
  const body = dancer.points.map((p) => relative(p, aspect, scale));
  const lag = Math.max(1, Math.round(det.fps * 0.14));
  return det.times.map((t, i) => {
    const a = Math.max(0, i - lag);
    const b = Math.min(body.length - 1, i + lag);
    const p = body[i];
    const secs = det.times[b] - det.times[a];
    let sum = 0;
    let power = 0;
    const travel = (joints: number[]) => {
      let total = 0, n = 0;
      for (const j of joints) {
        const x = body[a]?.[j], y = p?.[j], z = body[b]?.[j];
        if (!x || !y || !z || !(secs > 0)) continue;
        const first = distance(x, y);
        const second = distance(y, z);
        if (Math.max(first, second) > 2.5) continue; // implausible jump
        total += Math.min(8, Math.max(0, (first + second - 0.045) / secs));
        n++;
        if (Math.min(first, second) < 0.065) continue;
        const cos = ((y[0] - x[0]) * (z[0] - y[0]) + (y[1] - x[1]) * (z[1] - y[1])) / (first * second);
        const weight = Math.min(0.6, first, second);
        sum += (1 - cos) * weight / 2;
        power += weight;
      }
      return n >= 2 ? total / n : null;
    };
    const arms = travel([7, 8, 9, 10]);
    const legs = travel([13, 14, 15, 16]);
    const upper = travel([5, 6, 0]);
    const highHands = !!(p?.[9] && p[10] && p[5] && p[6] && p[9][1] < p[5][1] - 0.15 && p[10][1] < p[6][1] - 0.15);
    const wideFeet = !!(p?.[15] && p[16] && Math.abs(p[15][0] - p[16][0]) > 1.25);
    const wrists = p?.[9] && p[10];
    const wristGap = wrists ? distance(p[9]!, p[10]!) : undefined;
    const handHeight = wrists ? -(p[9]![1] + p[10]![1])/2 : undefined;
    const ankleGap = p?.[15] && p[16] ? Math.abs(p[15][0] - p[16][0]) : undefined;
    const kneeGap = p?.[13] && p[14] ? Math.abs(p[13][1] - p[14][1]) : undefined;
    const crossing = !!(wrists && p[5] && p[6] && (p[5][0]-p[6][0])*(p[9]![0]-p[10]![0]) < -.1);
    return { t, arms, legs, upper, reversal: power > 0.1 ? sum / power : 0, highHands, wideFeet,
      wristGap, handHeight, ankleGap, kneeGap, crossing };
  });
}

function energy(f: MotionFrame) {
  return Math.max((f.arms ?? 0) * 0.6, f.legs ?? 0, f.upper ?? 0);
}

/** An optional lead-in to the first sustained movement after a quiet opening.
 * Require more than an isolated gesture and withhold the shortcut if there
 * was appreciable movement before the entry. Absent poses can be an intro. */
export function lateMovementJump(det: Detections, id: number): number | null {
  const dancer = det.dancers.find((d) => d.id === id);
  if (!dancer || (det.times.at(-1) ?? 0) < 5.5 || !(det.fps > 0)) return null;
  // Keep the motion calculation at a useful cadence on high-fps videos.
  const stride = Math.max(1, Math.floor(det.fps / 12));
  const fps = det.fps / stride;
  const track = stride === 1 ? det : {
    ...det, fps,
    times: det.times.filter((_, i) => i % stride === 0),
    dancers: [{ id, points: dancer.points.filter((_, i) => i % stride === 0) }],
  };
  const frames = measureMotion(track, id);
  const power = frames.map(energy);
  let end = 0, sustained = 0, earlierMotion = 0;
  // Look ahead over three seconds to accommodate rests between gestures.
  // Both window edges advance once, even on a long video.
  for (let i = 0; i < frames.length; i++) {
    const start = frames[i].t;
    if (earlierMotion / fps > 0.65) return null;
    while (end < frames.length && frames[end].t < start + 3) {
      if (power[end] >= 0.5) sustained++;
      end++;
    }
    if (power[i] >= 0.5) {
      if (sustained / fps >= 1.2) return start >= 4 ? Math.max(0, start - 0.35) : null;
      sustained--;
    }
    if (power[i] >= 0.25) earlierMotion++;
  }
  return null;
}

/** Short notes describe a visible action, never a pose instruction for
 * fingers, a turn direction or a supposed change in weight. */
function describe(frames: MotionFrame[]): Pick<PracticeStep, "title" | "focus" | "moment"> {
  const reliable = frames.filter((f) => f.arms != null && f.legs != null);
  if (reliable.length < Math.max(2, frames.length * 0.45)) return { title: "Follow the counts", focus: "counts" };
  const arms = quantile(reliable.map((f) => f.arms!), 0.65);
  const legs = quantile(reliable.map((f) => f.legs!), 0.65);
  const body = quantile(reliable.map((f) => f.upper ?? 0), 0.65);
  if (Math.max(arms, legs, body) < 0.32) return { title: "Watch the pause", focus: "body", moment: reliable[Math.floor(reliable.length/2)].t };
  const accent = reliable.reduce((x,y) => y.reversal * energy(y) > x.reversal * energy(x) ? y : x);
  const cue = (title: string, focus: Focus, at = accent) => ({ title, focus, moment: at.t });
  const high = reliable.filter((f) => f.highHands);
  if (high.length >= Math.max(2, 0.28 * reliable.length)) {
    // Two separate lifts can put the middle sample on the way back down.
    const peak = high.reduce((best, f) =>
      (f.handHeight ?? -Infinity) > (best.handHeight ?? -Infinity) ? f : best, high[Math.floor(high.length/2)]);
    return cue("Hands up high", "hands", peak);
  }
  const cross = reliable.filter((f) => f.crossing);
  if (cross.length >= Math.max(2, .23 * reliable.length)) return cue("Arms cross", "hands", cross[Math.floor(cross.length/2)]);

  // Require movement across several observed samples. Compare robust
  // beginning and end values and point to an actual frame near the end.
  type Axis = "ankleGap" | "wristGap" | "handHeight" | "kneeGap";
  function movement(axis: Axis, threshold: number, rising: string, falling: string, focus: Focus) {
    const valid = reliable.filter((f) => f[axis] != null);
    if (valid.length < Math.max(5, frames.length * .72)) return null;
    const n = Math.max(2, Math.round(valid.length * .23));
    const median = (v: MotionFrame[]) => quantile(v.map((f) => f[axis]!), .5);
    const change = median(valid.slice(-n)) - median(valid.slice(0,n));
    return Math.abs(change) > threshold ?
      cue(change > 0 ? rising : falling, focus, valid[valid.length - Math.ceil(n/2)]) : null;
  }
  const feet = movement("ankleGap", .65, "Feet move apart", "Feet draw in", "feet")
    ?? movement("kneeGap", .36, "One knee rises", "Knees level out", "feet");
  const hands = movement("handHeight", .65, "Hands rise", "Hands lower", "hands")
    ?? movement("wristGap", .92, "Arms open", "Hands draw in", "hands");
  if (legs > 0.58 && legs > 0.7 * arms && legs > 1.2 * body) {
    return feet ?? hands ?? cue(reliable.filter((f) => f.wideFeet).length > 0.4 * reliable.length ? "Wide stance" : "Footwork", "feet");
  }
  return hands ?? feet ?? (arms > 0.9 && arms > legs * 2.4 && arms > 2.6 * body ?
    cue("Arm movement", "hands") : cue("Arms and feet", "body"));
}

function firstAt(frames: MotionFrame[], t: number) {
  let l = 0, r = frames.length;
  while (l < r) {
    const m = (l + r) >>> 1;
    if (frames[m].t < t) l = m + 1;
    else r = m;
  }
  return l;
}

export function sections(cuts: readonly number[], frames: MotionFrame[]): PracticeStep[] {
  return cuts.slice(1).map((end, i) => {
    const start = cuts[i];
    return { start, end, ...describe(frames.slice(firstAt(frames, start), firstAt(frames, end))) };
  });
}

/** Ignore long, quiet bookends only after multiple consecutive active
 * samples. Free practice and "include intro" always expose the source. */
function activeBounds(frames: MotionFrame[], endS: number, grid: CountGrid, high: number): [number, number] {
  const active = frames.filter((f, i) => {
    if (energy(f) < Math.max(0.45, high * 0.28)) return false;
    const before = frames[i - 1], after = frames[i + 1];
    return before && after && energy(before) > 0.25 && energy(after) > 0.25;
  });
  if (active.length < 5 || active.at(-1)!.t - active[0].t < 1.5) return [0, endS];
  const start = timeOfCount(grid, Math.floor(countAtTime(grid, active[0].t - 0.12)));
  const end = timeOfCount(grid, Math.ceil(countAtTime(grid, active.at(-1)!.t + 0.12)));
  const quiet = Math.max(1, 2.5 * grid.secondsPerCount);
  return [start >= quiet ? start : 0, endS - end >= quiet ? end : endS];
}

/** Partition one span by dynamic programming. A boundary competes with
 * neighbouring candidates. An isolated high score cannot create two tiny
 * fragments. Refinements run inside the coarser level, preserving anchors. */
function divide(grid: CountGrid, start: number, end: number, detail: Detail,
                cue: (t: number) => number): number[] {
  const [step, preferred, min, max, minS] = detail === "phrase" ? [1, 4, 2, 6, 0.55]
    : detail === "move" ? [0.5, 2, 1, 3.5, 0.30] : [0.5, 1, 0.5, 1.5, 0.16];
  const first = countAtTime(grid, start), last = countAtTime(grid, end);
  if (last - first < min * 2 - EPS || end - start < 2 * minS) return [start, end];
  const beats = [first];
  for (let n = Math.floor((first + EPS) / step) + 1; n * step < last - EPS; n++) beats.push(n * step);
  beats.push(last);
  const times = beats.map((v) => timeOfCount(grid, v));
  const scores = Array(beats.length).fill(-Infinity);
  const prev = Array(beats.length).fill(-1);
  scores[0] = 0;
  for (let i = 1; i < beats.length; i++) {
    const beat = beats[i];
    const meter = !Number.isInteger(beat) ? 0 : (beat - 1) % 8 === 0 ? 0.55 : (beat - 1) % 2 === 0 ? 0.26 : 0.12;
    const reward = i === beats.length - 1 ? 0 : meter + cue(times[i]) - 0.7;
    for (let j = i - 1; j >= 0; j--) {
      const len = beat - beats[j];
      if (len > max + EPS) break;
      if (len < min - EPS || times[i] - times[j] < minS - EPS) continue;
      const score = scores[j] + reward - 1.35 * ((len - preferred) / preferred) ** 2;
      if (score > scores[i]) {
        scores[i] = score;
        prev[i] = j;
      }
    }
  }
  const result = [end];
  for (let i = prev.at(-1); i > 0; i = prev[i]) result.push(times[i]);
  return [start, ...result.reverse()];
}

export function suggestSteps(grid: CountGrid, endS: number, frames: MotionFrame[],
                             detail: Detail = "move", includeIntro = false): PracticePlan {
  if (!(endS > 0) || !Number.isFinite(endS)) return { steps: [], motion: false, trimmed: false };
  const high = quantile(frames.map(energy), 0.8);
  const motion = high > 0.3 && frames.length > 4;
  const [start, end] = motion && !includeIntro ? activeBounds(frames, endS, grid, high) : [0, endS];
  const cue = (t: number) => {
    if (!motion) return 0;
    const k = firstAt(frames, t);
    let best = 0;
    for (let i = Math.max(0, k - 2); i < Math.min(frames.length, k + 2); i++) {
      const f = frames[i];
      if (Math.abs(f.t - t) > 0.14 || (f.arms == null && f.legs == null)) continue;
      const pause = clip(1 - energy(f) / high, 0, 1);
      best = Math.max(best, 0.65 * pause + 0.72 * f.reversal - 1.8 * Math.abs(f.t - t));
    }
    return best;
  };
  const bounds = [start];
  // Anchor phrases to actual eights. Short partial eights belong to the
  // nearest phrase rather than having a 30 ms "step" all to themselves.
  const a = countAtTime(grid, start), b = countAtTime(grid, end);
  for (let i = 1 + 8 * Math.ceil((a - 1) / 8); i < b; i += 8) {
    if (i - a > 1.05 && b - i > 1.05) bounds.push(timeOfCount(grid, i));
  }
  bounds.push(end);
  let cuts = bounds;
  for (const level of ["phrase", "move", "detail"] as Detail[]) {
    const next = [start];
    for (let i = 1; i < cuts.length; i++) next.push(...divide(grid, cuts[i - 1], cuts[i], level, cue).slice(1));
    cuts = next;
    if (detail === level) break;
  }
  return { steps: sections(cuts, motion ? frames : []), motion, trimmed: start > 0 || end < endS };
}

export const stepAt = (steps: readonly PracticeStep[], t: number) => {
  const i = steps.findIndex((s) => t < s.end - EPS);
  return i < 0 ? Math.max(0, steps.length - 1) : i;
};

export function beatName(count: number): string {
  const n = Math.round((count - 1) * 4);
  return countLabel(Math.floor(n / 4) + 1) + ["", "e", "&", "a"][(n % 4 + 4) % 4];
}

/** Labels name the first and last beats heard, not the excluded next beat. */
export function stepRange(grid: CountGrid, step: PracticeStep) {
  const start = countAtTime(grid, step.start);
  // At a video cut the first beat may begin off screen. Describe the
  // first audible subdivision rather than an invented sixteenth before it.
  const a = step.start === 0 ? Math.ceil(start - EPS) : start;
  const end = countAtTime(grid, step.end);
  const b = Math.max(a, Math.ceil(end - EPS) - 1);
  const first = beatName(a), last = beatName(b);
  return first === last && end - a < 2 - EPS ? `Count ${first}` : `Counts ${first}–${last}`;
}
