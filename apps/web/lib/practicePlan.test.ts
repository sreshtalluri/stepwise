import { test } from "node:test";
import assert from "node:assert/strict";
import { startingStructure, timeOfCount } from "../../../packages/navigation/src/core";
import { lateMovementJump, measureMotion, sections, stepAt, stepRange, suggestSteps, type MotionFrame } from "./practicePlan";
import { castOf, portraits } from "./performers";
import { blankBook, editCut, editedSteps, stepKey } from "./notebook";
import type { Detections } from "./flow";

const grid = startingStructure(16, 0.5).grid;

function moves(length = 241): MotionFrame[] {
  return Array.from({ length }, (_, i) => ({
    t: i / 15, arms: 0.4 + Math.abs(Math.sin(i / 3)), legs: i % 12 ? 1 : 0.2, upper: 0.21,
    highHands: false, wideFeet: false, reversal: (i % 8) / 8,
  }));
}

test("nested movement suggestions cover the dance without gaps, including pickups and the final partial count", () => {
  for (const period of [0.276, 0.404, 0.5, 0.87, 1.12]) {
    for (const end of [0.08, 0.4, 1.101, 15.877, 180]) {
      const g = { countOneS: -3 * period, secondsPerCount: period, countTotal: 4 + Math.floor(end / period) };
      let boundaries: number[] = [];
      for (const d of ["phrase", "move", "detail"] as const) {
        const { steps } = suggestSteps(g, end, moves(), d, true);
        assert.equal(steps[0].start, 0);
        assert.equal(steps.at(-1)?.end, end);
        assert.ok(steps.every((s, i) => s.end > s.start && (!i || steps[i - 1].end === s.start)));
        const starts = steps.map((s) => s.start);
        assert.ok(boundaries.every((x) => starts.includes(x)));
        boundaries = starts;
      }
    }
  }
});

test("a silent intro and outro can be skipped without losing the option to learn them", () => {
  const f = moves().map((x) => x.t < 3 || x.t > 12 ? { ...x, arms: 0, legs: 0, upper: 0 } : x);
  const p = suggestSteps(grid, 16, f);
  assert.ok(p.trimmed && p.steps[0].start > 1 && p.steps.at(-1)!.end < 14);
  assert.equal(suggestSteps(grid, 16, f, "move", true).steps[0].start, 0);
  const noData = suggestSteps(grid, 16, []);
  assert.ok(!noData.motion && noData.steps.every((s) => s.focus === "counts"));
  assert.equal(stepAt(noData.steps, 1), 1);
});

test("cues need observed points, and timing uses a variable pulse", () => {
  const beatTimesS = Array.from({ length: 33 }, (_, i) => i * 0.5 + 0.08 * Math.sin(i * 0.5));
  const g = { ...grid, beatTimesS };
  const { steps } = suggestSteps(g, beatTimesS.at(-1)!, moves().map((f) => ({ ...f, highHands: true })));
  assert.ok(steps.some((s) => s.title === "Hands up high"));
  assert.ok(steps.some((s) => s.start === timeOfCount(g, 9)));
  assert.equal(stepRange(grid, { ...steps[0], start: 0.25, end: 0.5 }), "Count 1&");
  const empty = { dancers: [{ id: 1, points: Array(20).fill(null) }], times: moves(20).map((f) => f.t), fps: 15, width: 200, height: 400 };
  assert.deepEqual(measureMotion(empty, 1), []);
});

test("freeze on the strongest observed lift with both hands up inside this step", () => {
  const lifts = moves(12).map((f, i) => ({
    ...f, highHands: i < 3 || i >= 7,
    handHeight: i === 1 ? 1.8 : i === 4 || i === 11 ? 2 : 1.3,
  }));
  const [step] = sections([0, lifts[11].t], lifts);
  assert.equal(step.title, "Hands up high");
  assert.equal(step.moment, lifts[1].t);
});

test("jump to a late entrance after sustained motion, whether waiting or absent", () => {
  function detection(fps: number, start: number, end: number, absent = false, rests = false): Detections {
    const times = Array.from({ length: 15 * fps }, (_, i) => i / fps);
    const rest: [number, number][] = [
      [.5, .12], [.48, .11], [.52, .11], [.46, .12], [.54, .12],
      [.44, .24], [.56, .24], [.42, .36], [.58, .36], [.41, .49], [.59, .49],
      [.46, .4], [.54, .4], [.46, .62], [.54, .62], [.46, .84], [.54, .84],
    ];
    const points = times.map((t) => {
      if (absent && t < start) return null;
      const elapsed = t - start;
      const pause = rests && elapsed >= 1 && elapsed < 2;
      const move = t >= start && t < end && !pause ? .1 * Math.sin(5 * elapsed) : 0;
      return rest.map(([x, y], j): [number, number] =>
        [x + ([7, 9, 13, 15].includes(j) ? move : [8, 10, 14, 16].includes(j) ? -move : 0), y]);
    });
    return { times, dancers: [{ id: 1, points }], fps, width: 768, height: 960 };
  }
  for (const fps of [10, 15, 60]) {
    for (const absent of [false, true]) {
      const t = lateMovementJump(detection(fps, 7, 15, absent), 1);
      assert.ok(t != null && t > 6.3 && t < 7, `Unexpected jump ${t} at ${fps}fps`);
    }
    assert.equal(lateMovementJump(detection(fps, 0, 15), 1), null);
    assert.equal(lateMovementJump(detection(fps, 2, 15), 1), null);
    assert.equal(lateMovementJump(detection(fps, 7, 7.45), 1), null);
    assert.equal(lateMovementJump(detection(fps, 15, 15), 1), null);
    // A short solo can have a full second of stillness between gestures.
    const intermittent = lateMovementJump(detection(fps, 7, 10, false, true), 1);
    assert.ok(intermittent != null && intermittent > 6.3 && intermittent < 7,
      `Unexpected jump ${intermittent} at ${fps}fps with a pause`);
  }
});

test("split, trim, name and merge preserve contiguous timings and stable learner notes", () => {
  const { steps } = suggestSteps(grid, 16, []);
  const cuts = editCut(steps, 0, "split", 0.25, 16)!;
  assert.equal(cuts[1], 0.25);
  assert.equal(editCut(steps, 0, "split", 0.01, 16), undefined);
  assert.equal(editCut(steps, 0, "end", 15, 16), undefined);
  const split = sections(cuts, []);
  assert.equal(editCut(split, 0, "merge", 0, 16)?.[1], steps[0].end);
  const book = { ...blankBook(), cuts, names: { [stepKey(split[0])]: "Small kick" } };
  assert.equal(editedSteps(book, steps, [])[0].title, "Small kick");
  assert.equal(editedSteps(book, steps, [])[1].title, "Follow the counts");
});

test("every active person stays on video and a later entry gets its own visible portrait", () => {
  const p: [number, number][] = Array.from({ length: 17 }, (_, i) => [0.2 + i / 80, 0.1 + i / 20]);
  const q: [number, number][] = p.map(([x, y]) => [x + 0.4, y]);
  const det: Detections = { fps: 5, width: 480, height: 640, times: [0, 0.2, 0.4],
    dancers: [{ id: 7, points: [p, p, p] }, { id: 4, points: [null, p, q] }, { id: 2, points: [null, null, null] }],
    routines: [{ lead: 7, members: [4, 7, 7, 1] }] };
  assert.deepEqual(castOf(null, det).routines, [{ lead: 7, members: [7, 4] }, { lead: 2, members: [2] }]);
  assert.equal(portraits(det).get(4)?.time, 0.4);
  assert.ok(!portraits(det).has(2));
});
