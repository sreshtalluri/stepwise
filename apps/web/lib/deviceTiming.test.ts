import { test } from "node:test";
import assert from "node:assert/strict";
import { loadDeviceTiming, saveDeviceTiming } from "./deviceTiming";
import type { MotionResult } from "./motion";

type Counts = NonNullable<MotionResult["proposed_counts"]>;

function storage() {
  const values = new Map<string, string>();
  const store = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: store });
  return { values, store };
}

const refined: Counts = {
  count_one_s: 1.25,
  seconds_per_count: 0.48,
  count_total: 99,
  confidence: 0.83,
  bpm: 125,
  alternates: [],
  beat_times_s: [1.25, 1.72, 2.20, 2.68],
  phrase_contrast: 0.61,
  count_one_confidence: 0.74,
  count_one_source: "detector",
  warnings: ["temporary message"],
};

test("local refinement round-trips only numeric timing and rederives display fields", () => {
  const { values } = storage();
  saveDeviceTiming("local-video-a", refined);

  const raw = values.get("stepwise.device-timing.v1.local-video-a");
  assert.ok(raw);
  assert.deepEqual(Object.keys(JSON.parse(raw)).sort(), [
    "beat_times_s", "confidence", "count_one_confidence", "count_one_s", "phrase_contrast", "revision", "seconds_per_count",
  ]);
  assert.equal(raw.includes("temporary message"), false);
  assert.equal(raw.includes("song"), false);

  const loaded = loadDeviceTiming("local-video-a", 12);
  assert.ok(loaded);
  assert.equal(loaded.count_one_s, refined.count_one_s);
  assert.equal(loaded.seconds_per_count, refined.seconds_per_count);
  assert.equal(loaded.bpm, 60 / refined.seconds_per_count);
  assert.equal(loaded.count_total, Math.ceil((12 - refined.count_one_s) / refined.seconds_per_count));
  assert.equal(loaded.count_one_source, "detector");
  assert.deepEqual(loaded.beat_times_s, refined.beat_times_s);
  assert.deepEqual(loaded.alternates, []);
  assert.notDeepEqual(loaded.warnings, refined.warnings);
});

test("timings are isolated by local lesson ID", () => {
  storage();
  saveDeviceTiming("local-a", refined);
  saveDeviceTiming("local-b", { ...refined, count_one_s: 2 });
  assert.equal(loadDeviceTiming("local-a", 12)?.count_one_s, 1.25);
  assert.equal(loadDeviceTiming("local-b", 12)?.count_one_s, 2);
});

test("quick estimates and owner or remote IDs are not persisted", () => {
  const { values } = storage();
  saveDeviceTiming("local-quick", { ...refined, count_one_source: undefined });
  saveDeviceTiming("local-owner", { ...refined, count_one_source: "owner" });
  saveDeviceTiming("remote-lesson", refined);
  assert.equal(values.size, 0);
  assert.equal(loadDeviceTiming("remote-lesson", 12), undefined);
});

test("corrupt and invalid timing entries are ignored", () => {
  const { values } = storage();
  values.set("stepwise.device-timing.v1.local-bad-json", "{");
  assert.equal(loadDeviceTiming("local-bad-json", 12), undefined);
  const id = "local-bad-value";
  const key = "stepwise.device-timing.v1." + id;
  saveDeviceTiming(id, refined);
  const data = JSON.parse(values.get(key)!);
  for (const change of [{ revision: 1 }, { seconds_per_count: 0 }, { beat_times_s: [1, .2] }]) {
    values.set(key, JSON.stringify({ ...data, ...change }));
    assert.equal(loadDeviceTiming(id, 12), undefined);
  }
});

test("blocked storage does not break saving or loading", () => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem() { throw new Error("storage blocked"); },
      setItem() { throw new Error("storage blocked"); },
    },
  });
  assert.doesNotThrow(() => saveDeviceTiming("local-blocked", refined));
  assert.equal(loadDeviceTiming("local-blocked", 12), undefined);
});
