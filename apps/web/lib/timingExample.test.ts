import { test } from "node:test";
import assert from "node:assert/strict";
import type { CountGrid } from "../../../packages/navigation/src/core";
import { firstOneTime, timingExample } from "./timingExample";

test("exports corrected and suggested timing with a variable beat map", () => {
  const beatTimesS = [0, 0.5, 1.05, 1.55, 2.1, 2.6, 3.15];
  const result = timingExample(
    { countOneS: 0.5, secondsPerCount: 0.51, countTotal: 20, beatTimesS },
    { countOneS: 0.5, secondsPerCount: 0.5, countTotal: 20 },
    3.2,
  );
  assert.deepEqual(result, {
    format: "stepwise.timing.v1",
    duration_s: 3.2,
    suggested: { count_one_s: 0.5, seconds_per_count: 0.5 },
    corrected: { count_one_s: 0.5, seconds_per_count: 0.51, beat_times_s: beatTimesS },
  });
  assert.notEqual(result?.corrected.beat_times_s, beatTimesS, "the beat map must be cloned");
});

test("finds the first visible count 1 after a pickup and clamps a tiny early hit", () => {
  assert.equal(firstOneTime({ countOneS: -3.5, secondsPerCount: 0.5, countTotal: 32 }), 0.5);
  assert.equal(firstOneTime({ countOneS: -4, secondsPerCount: 0.5, countTotal: 32 }), 0);
  const result = timingExample({ countOneS: -4.01, secondsPerCount: 0.5, countTotal: 32 }, null, 8);
  assert.equal(result?.corrected.count_one_s, 0);
});

test("returns null when corrected count 1 has no occurrence in the clip", () => {
  assert.equal(timingExample({ countOneS: 2, secondsPerCount: 0.5, countTotal: 8 }, null, 1.9), null);
  assert.equal(timingExample({ countOneS: 0, secondsPerCount: 0.5, countTotal: 8 }, null, NaN), null);
});

test("omits invalid or oversized beat maps and rejects out of range clip timing", () => {
  const invalidMaps: unknown[] = [[0, 0.5, 0.4], [0, Infinity], [0], new Array(4097).fill(0.5)];
  for (const beatTimesS of invalidMaps) {
    const result = timingExample({ countOneS: 0, secondsPerCount: 0.5, countTotal: 8, beatTimesS } as CountGrid, null, 3);
    assert.deepEqual(result?.corrected, { count_one_s: 0, seconds_per_count: 0.5 });
  }
  assert.equal(timingExample({ countOneS: 0, secondsPerCount: 0.5, countTotal: 8 }, null, -1), null);
  assert.equal(timingExample({ countOneS: 0, secondsPerCount: 0.5, countTotal: 8 }, null, 24 * 60 * 60 + 1), null);
});

test("projects numeric timing only and does not copy private grid metadata", () => {
  const grid = {
    countOneS: 0.25,
    secondsPerCount: 0.5,
    countTotal: 16,
    videoUrl: "https://private.example/video?token=secret",
    lessonId: "lesson-secret",
    partName: "private choreography",
    metadata: { token: "secret" },
  } as CountGrid;
  const suggestion = {
    countOneS: 0.5,
    secondsPerCount: 0.5,
    countTotal: 16,
    owner: "private name",
  } as CountGrid;
  const result = timingExample(grid, suggestion, 4);
  assert.deepEqual(result, {
    format: "stepwise.timing.v1",
    duration_s: 4,
    suggested: { count_one_s: 0.5, seconds_per_count: 0.5 },
    corrected: { count_one_s: 0.25, seconds_per_count: 0.5 },
  });
  assert.equal(JSON.stringify(result).includes("secret"), false);
  assert.equal(JSON.stringify(result).includes("private"), false);
});
