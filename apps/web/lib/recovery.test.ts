import { test } from "node:test";
import assert from "node:assert/strict";
import { candidateFrame, candidates, inProgress } from "./recovery";

test("recovery cards never expose invalid thumbnails, duplicates or background pose rows", () => {
  const item = { id: 1, thumb: { time: 2.2, box: [-.1, .1, .5, 1.1] }, status: "available", points: [[]] };
  assert.throws(() => candidates(null));
  const found = candidates({ extras: [
    item, item, null, { ...item, id: Infinity }, { ...item, id: 2, status: "wrong" },
    { ...item, id: 3, thumb: { time: -5, box: [0,0,1,1] } },
    { ...item, id: 4, thumb: { time: 0, box: [.5,0,0,1] } },
    { ...item, id: 5, thumb: { time: 2, box: [0,0,NaN,1] } },
  ]});
  assert.equal(found.length, 1);
  assert.equal("points" in found[0], false);
  assert.deepEqual(candidateFrame(found[0]), { t: 2.2, box: { x: 0, y: .1, width: .5, height: .9 } });
  assert.equal(inProgress(found[0]), false);
  assert.equal(inProgress({ ...found[0], status: "processing" }), true);
  assert.equal(inProgress({ ...found[0], status: "queued" }), true);
  assert.equal(inProgress({ ...found[0], status: "failed" }), false);
});
