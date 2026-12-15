import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dancerBox, dancerLook, detectionBox, firstWellObserved, markerPoint, pickerBox, sideWord, spotlight, stillCrop } from "./dancers";
import type { Detections } from "./flow";
import { rootPlacementObserved, type MotionResult } from "./motion";

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public", "fixtures");
const load = (name: string): MotionResult => JSON.parse(readFileSync(path.join(fixtures, `${name}.json`), "utf-8"));

test("picker: each dancer gets a box in the frame, and two dancers are told apart by side", () => {
  const doc = load("two-dancers-apart");
  const boxes = doc.persons.map((_, i) => dancerBox(doc, i, firstWellObserved(doc, i)));
  for (const b of boxes) {
    assert.ok(b && b.width > 0 && b.height > 0);
    assert.ok(b!.x >= 0 && b!.y >= 0 && b!.x + b!.width <= 1 + 1e-9 && b!.y + b!.height <= 1 + 1e-9, "clamped to the frame");
  }
  const cx = boxes.map((b) => b!.x + b!.width / 2);
  assert.notEqual(Math.sign(cx[0] - 0.5), Math.sign(cx[1] - 0.5), `dancers sit either side of centre: ${cx}`);
  assert.notEqual(sideWord(boxes[0]), sideWord(boxes[1]));
});

test("picker crop is 3:4 in pixels, holds the dancer, and stays inside the frame", () => {
  const vw = 576, vh = 1024;
  for (const box of [
    { x: 0.1, y: 0.2, width: 0.2, height: 0.6 }, // tall dancer
    { x: 0.7, y: 0.5, width: 0.3, height: 0.1 }, // wide, at the edge
    { x: 0, y: 0, width: 1, height: 1 }, // whole frame
    null,
  ]) {
    const r = stillCrop(box, vw, vh);
    assert.ok(Math.abs((r.width * vw) / (r.height * vh) - 0.75) < 1e-9, `3:4: ${JSON.stringify(r)}`);
    assert.ok(r.x >= -1e-9 && r.y >= -1e-9 && r.x + r.width <= 1 + 1e-9 && r.y + r.height <= 1 + 1e-9, "inside the frame");
    if (box && box.height < 1) assert.ok(r.height * vh >= Math.min(box.height * vh, vh) - 1e-6, "tall enough for the dancer");
  }
});

test("the marker sits above the dancer's box, inside the frame", () => {
  const doc = load("good-lesson");
  const i = firstWellObserved(doc, 0);
  const m = markerPoint(doc, 0, i)!;
  const b = dancerBox(doc, 0, i)!;
  assert.ok(m, "a placed dancer gets a marker");
  assert.ok(m.x > b.x && m.x < b.x + b.width, "horizontally over the dancer");
  assert.ok(m.y < b.y + b.height * 0.3, "near the top of the body, not the middle");
});

test("an unplaced dancer gets no marker and a crop-rect box instead", () => {
  const doc = load("unplaced-dancer");
  const k = doc.persons.findIndex((_, i) => !rootPlacementObserved(doc, i));
  assert.ok(k >= 0, "fixture has an unplaced dancer");
  assert.equal(markerPoint(doc, k, 0), null);
  const b = dancerBox(doc, k, firstWellObserved(doc, k));
  // Either the crop rects gave a box, or there is honestly none; never a projected guess.
  if (b) assert.ok(b.width > 0 && b.height > 0);
});

/** `withNoFallbackBox`'s shape, but with placement AND crop rects both gone --
 * `dancerBox`'s own fallback chain exhausted, same as job_614ba56b…. */
function withNoFallbackBox(doc: MotionResult): MotionResult {
  const clone: MotionResult = JSON.parse(JSON.stringify(doc));
  for (const p of clone.persons) {
    for (const s of p.root_trajectory) s.provenance.observed = false;
    if (p.crop_rects.hands) p.crop_rects.hands = p.crop_rects.hands.map(() => null);
    if (p.crop_rects.feet) p.crop_rects.feet = p.crop_rects.feet.map(() => null);
  }
  return clone;
}

const detPoints = (cx: number, cy: number): ([number, number] | null)[] =>
  Array.from({ length: 17 }, (_, j) => [cx + (j % 2 ? 0.01 : -0.01), cy + j * 0.002] as [number, number]);

test("two unplaced side-by-side dancers no longer share one whole-frame thumbnail (job_614ba56b…)", () => {
  const doc = withNoFallbackBox(load("two-dancers"));
  const i0 = firstWellObserved(doc, 0), i1 = firstWellObserved(doc, 1);
  assert.equal(dancerBox(doc, 0, i0), null, "contract alone gives dancer 1 nothing");
  assert.equal(dancerBox(doc, 1, i1), null, "...or dancer 2 -- today's bug: both fall back to the same whole frame");

  const det: Detections = {
    fps: 15, width: doc.source_video.width_px, height: doc.source_video.height_px,
    times: doc.sample_times_s,
    dancers: doc.persons.map((p, k) => ({
      id: p.track_id,
      points: doc.sample_times_s.map(() => detPoints(k === 0 ? 0.15 : 0.75, k === 0 ? 0.3 : 0.32)),
    })),
  };

  const b0 = pickerBox(doc, 0, i0, det);
  const b1 = pickerBox(doc, 1, i1, det);
  assert.ok(b0 && b0.width > 0 && b0.height > 0, "dancer 1 gets a real box from the detector");
  assert.ok(b1 && b1.width > 0 && b1.height > 0, "dancer 2 gets a real box from the detector");
  assert.notDeepEqual(b0, b1, "two different cards, not one shared whole-frame crop");
  assert.notEqual(sideWord(b0), sideWord(b1));

  // `pickerBox` is a pure superset of `dancerBox`: unaffected dancers are untouched.
  assert.deepEqual(pickerBox(load("two-dancers-apart"), 0, 0, null), dancerBox(load("two-dancers-apart"), 0, 0));
});

test("detectionBox needs real width, not a stray single keypoint, and no such track is null", () => {
  const det: Detections = {
    fps: 10, width: 100, height: 100, times: [0, 0.1],
    dancers: [{ id: 5, points: [[[0.1, 0.1], null, null, null], null] }],
  };
  assert.equal(detectionBox(det, 5, 0), null, "one visible point is not enough to trust as a box");
  assert.equal(detectionBox(det, 9, 0), null, "no such track id");
});

test("mesh: only the selected dancer renders unless Show everyone, which brings the rest back faint", () => {
  const looks = (sel: number, all: boolean) => [0, 1, 2].map((i) => dancerLook(i, sel, all));
  assert.deepEqual(looks(1, false), ["hidden", "solo", "hidden"]);
  assert.deepEqual(looks(2, false), ["hidden", "hidden", "solo"], "switching swaps which mesh renders");
  assert.deepEqual(looks(0, true), ["solo", "faint", "faint"]);
  assert.equal(dancerLook(0, 0, true), "solo", "a single dancer is unchanged either way");
});

test("spotlight: a narrow dancer in a shared window is lit, a window-filling one is not", () => {
  const crop = { x: 0.2, y: 0, width: 0.4, height: 1 };
  assert.deepEqual(spotlight({ x: 0.2, y: 0.1, width: 0.2, height: 0.8 }, crop), { x: 0, y: 0.1, width: 0.5, height: 0.8 });
  assert.equal(spotlight({ x: 0.2, y: 0, width: 0.4, height: 1 }, crop), null);
  assert.equal(spotlight(null, crop), null);
});
