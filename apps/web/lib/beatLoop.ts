import { countAtTime, countLabel, timeOfCount, type CountGrid } from "../../../packages/navigation/src/core";
import { MIN_LOOP_S, strideTo } from "./transport";

/** Both endpoints are instants. The dancer hears A and returns to it *before* B. */
export type LoopRange = [number, number];
export type Edge = 0 | 1;
export type EightWindow = { number: number; range: LoopRange; full: boolean };

// Encoders put the final sample just before the end. Keep arithmetic
// tolerance separate from the display labels and the actual seek time.
const EPS = 1e-6;
export const LABEL_EPS = 1e-4;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const enough = (a: number, b: number) => b - a >= MIN_LOOP_S - EPS;

/** Use the measured pulse, including tempo changes. A pickup doesn't
 * consume the number of the first audible eight. Never invent a final 1. */
export function eightWindows(grid: CountGrid, end: number): EightWindow[] {
  const out: EightWindow[] = [];
  let n = 0;
  const first = 1 + 8 * Math.floor((countAtTime(grid, -.02) - 1 + EPS) / 8);
  const last = countAtTime(grid, end);
  for (let c = first; c < last - EPS; c += 8) {
    const start = timeOfCount(grid, c), next = timeOfCount(grid, c + 8);
    const a = Math.max(0, start), b = Math.min(end, next);
    if (start >= -.02 - EPS) n++;
    if (enough(a, b)) out.push({ number: n, range: [a, b], full: n > 0 && c + 8 <= last + LABEL_EPS });
  }
  return out;
}

export function windowAtTime(windows: EightWindow[], t: number) {
  for (let i = windows.length - 1; i > 0; i--) if (windows[i].range[0] <= t + EPS) return i;
  return 0;
}

/** A new selection starts on a 1, even when the clip opens on a pickup.
 * An existing custom selection must always stay exactly where it was set. */
export function suggestedEight(windows: EightWindow[], t: number): LoopRange | undefined {
  const current = windowAtTime(windows, t);
  const w = windows[current];
  if (w?.full) return w.range;
  return (windows[current + 1]?.full ? windows[current + 1] : w)?.range;
}

export function beatLabel(grid: CountGrid, t: number, end: number) {
  const c = countAtTime(grid, t);
  const beat = Math.round(c);
  const name = (n: number) => String(countLabel(n < 1 ? n + 8 * Math.ceil((1 - n) / 8) : n));
  if (Math.abs(c - beat) < LABEL_EPS || (t < EPS && timeOfCount(grid, beat) >= -.02 - EPS && timeOfCount(grid, beat) <= 0))
    return name(beat);
  if (t < EPS) return "Start";
  if (t >= end - EPS) return "End";
  if (Math.abs(c - Math.floor(c) - .5) < LABEL_EPS) return name(Math.floor(c)) + "&";
  return "≈" + name(beat);
}

export function loopReadout(grid: CountGrid, [a,b]: LoopRange, end: number) {
  const from = beatLabel(grid, a, end), until = beatLabel(grid, b, end);
  const length = countAtTime(grid, b) - countAtTime(grid, a);
  const whole = Math.abs(length - Math.round(length)) < LABEL_EPS;
  const beats = (whole ? Math.round(length) : "≈" + Number(length.toFixed(1))) +
    (Math.abs(length - 1) < LABEL_EPS ? " beat" : " beats");
  return { from, until, length, beats, text: from + " → " + until + " · " + beats };
}

/** Move one end without rounding the opposite one. When dragged past it,
 * stop on the closest valid beat, never on an arbitrary 120 ms sliver. */
export function moveEdge(grid: CountGrid, range: LoopRange, i: Edge, target: number, end: number, snap = 1): LoopRange {
  const [a, b] = range;
  const lo = i ? a + MIN_LOOP_S : 0, hi = i ? end : b - MIN_LOOP_S;
  let t = clamp(target, lo, hi);
  if (snap && t > EPS && t < end - EPS) {
    const min = Math.ceil(countAtTime(grid, lo) / snap - EPS);
    const max = Math.floor(countAtTime(grid, hi) / snap + EPS);
    if (min > max) return range;
    const index = clamp(Math.round(countAtTime(grid, t) / snap), min, max);
    t = timeOfCount(grid, index * snap);
  }
  return i ? [a, clamp(t, 0, end)] : [clamp(t, 0, end), b];
}

export function nudgeBeat(grid: CountGrid, range: LoopRange, i: Edge, step: number, end: number): LoopRange {
  const t = strideTo(grid, range[i], step, end);
  const [a,b]: LoopRange = i ? [range[0], t] : [t, range[1]];
  return enough(a,b) && Math.abs(t - range[i]) > EPS ? [a,b] : range;
}

/** A drag in either direction selects boundaries, so 1 to 1 is eight beats.
 * A tap inside an eight moves the nearer edge. */
export function dragBeats(grid: CountGrid, range: LoopRange, start: number, stop: number, end: number): LoopRange {
  const snap = (t: number) => clamp(timeOfCount(grid, Math.round(countAtTime(grid, t))), 0, end);
  const a = snap(Math.min(start, stop)), b = snap(Math.max(start,stop));
  if (enough(a,b)) return [a,b];
  return moveEdge(grid, range, Math.abs(stop-range[0]) <= Math.abs(stop-range[1]) ? 0 : 1, stop, end);
}
