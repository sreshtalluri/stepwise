import { countAtTime, timeOfCount, usableBeatTimes, type CountGrid } from "../../../packages/navigation/src/core";

const MAX_DURATION_S = 24 * 60 * 60;

export interface TimingExampleSection {
  count_one_s: number;
  seconds_per_count: number;
  beat_times_s?: number[];
}

export interface TimingExample {
  format: "stepwise.timing.v1";
  duration_s: number;
  suggested: TimingExampleSection | null;
  corrected: TimingExampleSection;
}

/** Earliest count 1 boundary that is visible in this clip. */
export function firstOneTime(grid: CountGrid): number {
  const countAtClipEdge = countAtTime(grid, -0.02);
  // The tolerance keeps an exact boundary from rounding into the next eight.
  const countOne = 1 + 8 * Math.ceil((countAtClipEdge - 1 - 1e-9) / 8);
  const time = timeOfCount(grid, countOne);
  return time < 0 && time >= -0.02 - 1e-9 ? 0 : time;
}

function validGrid(grid: CountGrid, endS: number): boolean {
  return !!grid && Number.isFinite(grid.countOneS) &&
    grid.countOneS >= -60 && grid.countOneS <= endS + 60 &&
    Number.isFinite(grid.secondsPerCount) && grid.secondsPerCount >= 0.04 && grid.secondsPerCount <= 60;
}

function section(grid: CountGrid, endS: number): TimingExampleSection | null {
  if (!validGrid(grid, endS)) return null;
  const beatTimes = usableBeatTimes(grid.beatTimesS) && grid.beatTimesS.every((time) => time >= -60 && time <= endS + 60)
    ? [...grid.beatTimesS] : undefined;
  const safeGrid: CountGrid = {
    countOneS: grid.countOneS,
    secondsPerCount: grid.secondsPerCount,
    countTotal: grid.countTotal,
    ...(beatTimes ? { beatTimesS: beatTimes } : {}),
  };
  const countOneS = firstOneTime(safeGrid);
  if (!Number.isFinite(countOneS) || countOneS < 0 || countOneS >= endS) return null;
  return {
    count_one_s: countOneS,
    seconds_per_count: grid.secondsPerCount,
    ...(beatTimes ? { beat_times_s: beatTimes } : {}),
  };
}

/** Project only public numeric timing fields; never copy the source grids. */
export function timingExample(
  grid: CountGrid,
  suggestion: CountGrid | null,
  endS: number,
): TimingExample | null {
  if (!Number.isFinite(endS) || endS <= 0 || endS > MAX_DURATION_S) return null;
  const corrected = section(grid, endS);
  if (!corrected) return null;
  const suggested = suggestion ? section(suggestion, endS) : null;
  return { format: "stepwise.timing.v1", duration_s: endS, suggested, corrected };
}
