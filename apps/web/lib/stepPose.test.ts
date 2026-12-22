import { test } from "node:test";
import assert from "node:assert/strict";
import { stepPose } from "./stepPose";
import type { Pose } from "./performers";

const near = (a: number, b: number, epsilon = 1e-8) => Math.abs(a - b) < epsilon;
const distance = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// COCO-17: head, face points, shoulders, elbows, wrists, hips, knees, ankles.
function pose(): NonNullable<Pose> {
  return [
    [0.5, 0.1], null, null, null, null,
    [0.4, 0.2], [0.6, 0.2],
    [0.3, 0.3], [0.7, 0.3],
    [0.2, 0.4], [0.8, 0.4],
    [0.45, 0.5], [0.55, 0.5],
    [0.4, 0.7], [0.6, 0.7],
    [0.35, 0.9], [0.65, 0.9],
  ];
}

test("stepPose: maps COCO joints to the 11-point figure without requiring face points", () => {
  const result = stepPose(pose(), 1);
  assert.ok(result);
  assert.equal(result.length, 11);
  // Compare positions relative to the hip and expressed in torso lengths.
  const [x, y] = result[2];
  const torso = distance(result[1], result[2]);
  const relative = result.map(([u, v]) => [Math.round((u-x)*30/torso), Math.round((v-y)*30/torso)]);
  assert.deepEqual(relative, [
    [0, -40], [0, -30], [0, 0],
    [-20, -20], [-30, -10], [20, -20], [30, -10],
    [-10, 20], [-15, 40], [10, 20], [15, 40],
  ]);
});

test("stepPose: corrects aspect while preserving orientation and distance ratios", () => {
  const p = pose();
  // Elbow separation .4 x .5 aspect = .2 image-height units, twice the head-to-neck distance.
  const result = stepPose(p, 0.5);
  assert.ok(result);
  assert.ok(near(distance(result[3], result[5]) / distance(result[0], result[1]), 2));
  assert.ok(result[3][0] < result[5][0], "left elbow remains left of right elbow");
  assert.ok(result[7][1] < result[8][1], "left knee remains above left ankle");
});

test("stepPose: omits a pose when any required wrist or ankle is missing", () => {
  for (const index of [9, 10, 15, 16]) {
    const p = pose();
    p[index] = null;
    assert.equal(stepPose(p, 1), null, `COCO index ${index}`);
  }
});

test("stepPose: omits degenerate and invalid poses", () => {
  assert.equal(stepPose(null, 1), null);
  const collapsed = Array.from({ length: 17 }, () => [0.5, 0.5] as [number, number]) as Pose;
  assert.equal(stepPose(collapsed, 1), null);

  const invalidPoint = pose();
  invalidPoint[0] = [Number.NaN, 0.1];
  assert.equal(stepPose(invalidPoint, 1), null);
  const offscreen = pose();
  offscreen[10] = [1.1, 0.5];
  assert.equal(stepPose(offscreen, 1), null);
  assert.equal(stepPose(pose(), 0), null);
  assert.equal(stepPose(pose(), Number.NaN), null);
});
