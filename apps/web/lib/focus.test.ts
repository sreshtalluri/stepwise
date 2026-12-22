import { test } from "node:test";
import assert from "node:assert/strict";
import { focusAt, focusPath } from "./focus";
import { containFit } from "./motion";
import type { Pose } from "./performers";

function pose(x: number, reach = .06): Pose {
  return [[x,.2], [x-.06,.25], [x+.06,.25], [x+reach,.39], [x-.04,.64], [x+.04,.63]];
}

test("framing follows this dancer and includes a one-frame reach on both sides of a seek", () => {
  const points = Array.from({ length: 90 }, (_, i) => pose(.1 + .008*i, i === 38 ? .51 : .06));
  for (const aspect of [9/16, 1, 16/9]) {
    const path = focusPath({ id: 42, points }, 15, aspect);
    for (const [w,h] of [[358, 446], [768, 920], [1370,540]]) {
      const fit = containFit(aspect,w,h);
      for (let i = 0; i < points.length; i++) {
        for (const t of [i-.49, i, i+.49]) {
          const c = focusAt(path, t, fit, false);
          const m = focusAt(path, t, fit, true);
          assert.ok(c.zoom >= 1 && c.zoom <= 4 && c.zoom === m.zoom);
          assert.ok(Math.abs(c.tx + m.tx) < 1e-8 && Math.abs(c.left + m.right - 1) < 1e-8);
          for (const p of points[i]!) {
            const [x,y] = p!;
            assert.ok(Math.abs((x-.5)*fit.x*c.zoom + c.tx) <= .500001);
            assert.ok(Math.abs((y-.5)*fit.y*c.zoom + c.ty) <= .500001);
          }
        }
      }
    }
  }
});

test("isolated missing poses stay steady and a longer exit returns to the original frame", () => {
  const points = Array.from({ length: 92 }, (_, i) => i === 15 || (i > 40 && i < 65) ? null : pose(.7));
  const path = focusPath({ id: 0, points }, 15, 1.6);
  const fit = containFit(1.6, 370, 480);
  const at = (t: number) => focusAt(path, t, fit, false);
  assert.ok(at(15).zoom > 1.6 && at(15).tx < 0);
  assert.deepEqual(at(15), at(12));
  assert.equal(at(52).zoom, 1);
  assert.equal(at(52).tx, 0);
  assert.ok(Math.abs(at(88).tx - at(15).tx) < 1e-8 && Math.abs(at(88).zoom - at(15).zoom) < 1e-8);
  assert.equal(focusAt([], 0, fit, false).zoom, 1);
});
