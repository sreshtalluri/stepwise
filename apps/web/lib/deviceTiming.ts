import { usableBeatTimes } from "../../../packages/navigation/src/core";
import type { MotionResult } from "./motion";

type Counts = NonNullable<MotionResult["proposed_counts"]>;
// Change version when a new detector or fitter should replace earlier guesses.
// The local lesson ID already includes the video, optional song and its offset.
const key = (id: string) => "stepwise.device-timing.v1." + id;

/** Keep only numbers for an explicitly requested refinement. The learner's
 * manual edits live separately in structure.ts and always take precedence. */
export function saveDeviceTiming(id: string, counts: Counts) {
  if (!id.startsWith("local-") || counts.count_one_source !== "detector") return;
  const { count_one_s, seconds_per_count, confidence, count_one_confidence, phrase_contrast, beat_times_s } = counts;
  try {
    localStorage.setItem(key(id), JSON.stringify({
      count_one_s, seconds_per_count, confidence, count_one_confidence, phrase_contrast, beat_times_s,
    }));
  } catch { /* Keep the working estimate in memory when storage is unavailable. */ }
}

export function loadDeviceTiming(id: string, duration: number): Counts | undefined {
  if (!id.startsWith("local-")) return;
  try {
    const raw = localStorage.getItem(key(id));
    if (!raw || raw.length > 100_000) return;
    const { count_one_s: one, seconds_per_count: period, confidence, count_one_confidence: bar,
      phrase_contrast: phrase, beat_times_s: times } = JSON.parse(raw);
    if (!Number.isFinite(one) || one < 0 || one >= duration ||
        !Number.isFinite(period) || period < .2 || period > 1.5 ||
        ![confidence, bar, phrase].every(v => Number.isFinite(v) && v >= 0 && v <= 1)) return;
    if (times !== undefined && (!usableBeatTimes(times) || times[0] < 0 || times.at(-1)! > duration + .1)) return;
    return {
      count_one_s: one, seconds_per_count: period, bpm: 60 / period,
      count_total: Math.max(1, Math.ceil((duration - one) / period)),
      confidence, count_one_confidence: bar, phrase_contrast: phrase, count_one_source: "detector",
      ...(times ? { beat_times_s: times } : {}),
      warnings: ["On-device model. Check count 1."], alternates: [],
    };
  } catch { return; }
}
