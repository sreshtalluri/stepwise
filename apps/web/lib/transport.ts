import { countAtTime, loopTimesS, timeOfCount, type CountGrid, type LoopSpan } from "../../../packages/navigation/src/core";
import { stepLoop } from "./lessonEngine";

/** Loop boundaries are edges in seconds. Internally a count span still
 * includes its last beat. A fractional span may be shorter than one beat. */
export const MIN_LOOP_S = 0.12;

/** A paused seek can land just short of its beat. Allow one frame of
 * tolerance without ever lighting the first beat outside an active loop. */
export function visibleCount(grid: CountGrid, t: number, step: number, end: number | undefined) {
  const time = Math.min(t + .04, end === undefined ? Infinity : end - .00001);
  return Math.floor(countAtTime(grid, time) / step) * step;
}

export function edges(grid: CountGrid, loop: LoopSpan | null, endS: number): [number, number] | null {
  if (!loop) return null;
  const [a, b] = loopTimesS(grid, loop);
  const start = Math.max(0, a), end = Math.min(b, endS);
  return Number.isFinite(start + end) && end - start >= MIN_LOOP_S - 1e-6 ? [start, end] : null;
}

export function fromSeconds(grid: CountGrid, start: number, end: number): LoopSpan {
  // Remove only floating-point noise. This also keeps whole-count completion
  // checks valid after a round trip through a drifting grid.
  const stable = (n: number) => Math.round(n * 1e9) / 1e9;
  return { startCount: stable(countAtTime(grid, start)), endCount: stable(countAtTime(grid, end) - 1) };
}

/** Seek to an actual subdivision boundary. From a paused off-beat the
 * back button lands on the beat just heard. Skip a decoder's roundoff. */
export function strideTo(grid: CountGrid, time: number, step: number, duration: number) {
  const n = Math.abs(step);
  const near = (countAtTime(grid, time) - 1) / n;
  const i = step > 0 ? Math.floor(near + 0.015) + 1 : Math.ceil(near - 0.015) - 1;
  return Math.max(0, Math.min(duration, timeOfCount(grid, 1 + n * i)));
}

export function shiftedLoop(grid: CountGrid, loop: LoopSpan, delta: number, endS: number) {
  const length = loop.endCount - loop.startCount + 1;
  const next = stepLoop(loop, 1, length, delta, grid.countTotal);
  // Half-count snapping and an invisible pickup can move a free loop.
  if (Number.isInteger(length) && Number.isInteger(loop.startCount) && edges(grid, next, endS)) return next;
  const lower = countAtTime(grid, 0), upper = countAtTime(grid, endS);
  const a = Math.max(lower, Math.min(upper - length, loop.startCount + delta * length));
  return { startCount: a, endCount: a + length - 1 };
}

export function clock(t: number, precise = false) {
  // The final sample is sometimes exactly a microsecond before the cut.
  const ticks = Math.max(0, Math.floor(t * 100 + .00011));
  const s = Math.floor(ticks / 100);
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0") +
    (precise ? "." + String(ticks % 100).padStart(2, "0") : "");
}
