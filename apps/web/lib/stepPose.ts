import type { Pt } from "./countoff";
import type { Pose } from "./performers";

/** Convert an observed COCO pose to the same drawing coordinates as the
 * Stepwise figure. Keep the camera's proportions, including for portrait clips. */
export function stepPose(pose: Pose, aspect: number): Pt[] | null {
  if (!pose || !(aspect > 0) || !Number.isFinite(aspect)) return null;
  const joints: Pt[] = [];
  for (const j of [0, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]) {
    const p = pose[j];
    if (!p || !Number.isFinite(p[0] + p[1]) || p[0] < 0 || p[0] > 1 || p[1] < 0 || p[1] > 1) return null;
    joints.push([p[0] * aspect, p[1]]);
  }
  const [head, ls, rs, le, re, lw, rw, lh, rh, lk, rk, la, ra] = joints;
  const mid = (a: Pt, b: Pt): Pt => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const body = [head, mid(ls, rs), mid(lh, rh), le, lw, re, rw, lk, la, rk, ra];
  const xs = body.map(p => p[0]), ys = body.map(p => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  const w = Math.max(...xs) - x, h = Math.max(...ys) - y;
  const size = Math.max(w, h);
  if (size < .035 || !Number.isFinite(size)) return null;
  // Leave padding for the head and rounded limb ends in a 240-unit square.
  const scale = 180 / size;
  return body.map(([u, v]) => [(u - x - w / 2) * scale, (v - y - h / 2) * scale]);
}
