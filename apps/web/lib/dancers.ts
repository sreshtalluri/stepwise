/**
 * Telling dancers apart from THIS clip's own pixels: the "Who are you learning?"
 * picker's thumbnails and the numbered markers over the video. Pure, tested in
 * dancers.test.ts.
 *
 * Both come from the contract's joints pushed through the clip's own camera
 * (`jointWorldPosition` + `projectToFrameNorm`), so a thumbnail shows exactly the
 * person whose mesh takes that colour. A dancer the pipeline never placed
 * (`rootPlacementObserved` false) has no position in the frame to project, so their
 * thumbnail falls back to the hand/foot crop rects, and they get no marker — a
 * number floating in the wrong place is worse than none.
 */
import { jointWorldPosition } from "./footContact";
import { detectionIndex, type Detections } from "./flow";
import { lookupJoint } from "./regions";
import { projectToFrameNorm, rootPlacementObserved, type MotionResult, type Rect } from "./motion";

/** A sample counts as well observed once this share of the dancer's joints were seen. */
export const WELL_OBSERVED = 0.8;

function observedShare(doc: MotionResult, personIndex: number, sampleIndex: number): number {
  const joints = doc.persons[personIndex].samples[sampleIndex]?.joints ?? [];
  if (!joints.length) return 0;
  return joints.filter((j) => j.visibility === "observed").length / joints.length;
}

/** First sample where the dancer is well observed; else their best-observed one. */
export function firstWellObserved(doc: MotionResult, personIndex: number): number {
  let best = 0;
  let bestShare = -1;
  for (let i = 0; i < doc.sample_times_s.length; i++) {
    const s = observedShare(doc, personIndex, i);
    if (s >= WELL_OBSERVED) return i;
    if (s > bestShare) [best, bestShare] = [i, s];
  }
  return best;
}

const clampRect = (r: Rect): Rect => {
  const x0 = Math.max(0, r.x), y0 = Math.max(0, r.y);
  const x1 = Math.min(1, r.x + r.width), y1 = Math.min(1, r.y + r.height);
  return { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) };
};

/**
 * The dancer's box in [0,1] frame space at one sample, padded, clamped to the frame.
 * Projected joints when the dancer was placed, else the union of their hand and foot
 * crop rects stretched upward to a body, else null (the caller shows the whole frame).
 */
export function dancerBox(doc: MotionResult, personIndex: number, sampleIndex: number): Rect | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const grow = (x: number, y: number) => {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  };
  if (rootPlacementObserved(doc, personIndex)) {
    for (let j = 0; j < doc.joint_hierarchy.joints.length; j++) {
      let p: [number, number, number];
      try {
        p = jointWorldPosition(doc, personIndex, sampleIndex, j);
      } catch {
        continue; // a joint outside the root's subtree
      }
      const uv = projectToFrameNorm(doc, p);
      if (uv) grow(uv.x, uv.y);
    }
  }
  if (!(x1 > x0)) {
    const rects = doc.persons[personIndex].crop_rects;
    for (const r of [rects.hands?.[sampleIndex], rects.feet?.[sampleIndex]]) {
      if (r) { grow(r.x, r.y); grow(r.x + r.width, r.y + r.height); }
    }
    if (!(x1 > x0)) return null;
    // Hands and feet miss the head; a standing body is ~1.2x the hands-to-feet span.
    y0 = Math.max(0, y1 - (y1 - y0) * 1.25);
  }
  const padX = (x1 - x0) * 0.15 + 0.02, padY = (y1 - y0) * 0.1 + 0.02;
  return clampRect({ x: x0 - padX, y: y0 - padY, width: x1 - x0 + 2 * padX, height: y1 - y0 + 2 * padY });
}

/**
 * `dancerBox`'s last resort when the clip gives it nothing to centre on --
 * no world placement AND no hand/foot crop rects, which happens for real
 * (motion.ts's `projectBoxToFrame` notes both null for most of the
 * `failure-lesson` fixture). Without this every such dancer's card fell back
 * to the SAME whole, un-cropped frame, so two unplaced dancers standing side
 * by side got one identical "two-person" thumbnail (job_614ba56b…) instead
 * of two different ones.
 *
 * The detector's own 2D keypoints (`GET /jobs/{job_id}/detections`,
 * `lib/flow.ts`) are the one signal that is still THIS dancer's own and
 * nobody else's even when the 3D solve failed for them: `track_id` (carried
 * on every `persons[]` entry precisely so pipeline-internal ids like this one
 * can still be matched up) finds their row, and the nearest sample with
 * enough visible points becomes the box.
 */
export function detectionBox(det: Detections, trackId: number, atTime: number): Rect | null {
  const dancer = det.dancers.find((d) => d.id === trackId);
  if (!dancer || !dancer.points.length) return null;
  const idx = detectionIndex(det, atTime);
  const want = idx >= 0 ? idx : dancer.points.length - 1;

  let best: ([number, number] | null)[] | null = null, bestDist = Infinity;
  for (let i = 0; i < dancer.points.length; i++) {
    const pts = dancer.points[i];
    if (!pts || pts.filter((p) => p).length < 4) continue; // too few to trust as a box
    const dist = Math.abs(i - want);
    if (dist < bestDist) [best, bestDist] = [pts, dist];
  }
  if (!best) return null;

  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of best) if (p) {
    x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]);
    x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]);
  }
  // COCO-17 starts at the shoulders: stretched up for the head, the same
  // correction dancerBox's own hands/feet fallback makes and for the same
  // reason -- these keypoints miss it too.
  y0 = Math.max(0, y0 - (y1 - y0) * 0.35);
  const padX = (x1 - x0) * 0.25 + 0.03, padY = (y1 - y0) * 0.1 + 0.03;
  return clampRect({ x: x0 - padX, y: y0 - padY, width: x1 - x0 + 2 * padX, height: y1 - y0 + 2 * padY });
}

/**
 * The picker's box for one dancer: `dancerBox`, falling back to
 * `detectionBox` when the contract alone gave nothing AND the detector's
 * sidecar happens to be available (it is pipeline-internal and not fetched
 * just for this -- callers pass what they already have, or `null`).
 */
export function pickerBox(
  doc: MotionResult,
  personIndex: number,
  sampleIndex: number,
  det: Detections | null,
): Rect | null {
  const box = dancerBox(doc, personIndex, sampleIndex);
  if (box || !det) return box;
  return detectionBox(det, doc.persons[personIndex].track_id, doc.sample_times_s[sampleIndex]);
}

/**
 * Where `box` sits inside the card's `stillCrop` window, as fractions of that
 * window, or null when the box fills most of it anyway. Two dancers side by
 * side in a landscape clip share one 3:4 window (it must be a body tall), so
 * the card dims everything but its own dancer rather than cropping tighter
 * and cutting off heads or feet.
 */
export function spotlight(box: Rect | null, crop: Rect): Rect | null {
  if (!box) return null;
  const x0 = Math.max(0, (box.x - crop.x) / crop.width), x1 = Math.min(1, (box.x + box.width - crop.x) / crop.width);
  const y0 = Math.max(0, (box.y - crop.y) / crop.height), y1 = Math.min(1, (box.y + box.height - crop.y) / crop.height);
  if (!(x1 > x0 && y1 > y0) || (x1 - x0) * (y1 - y0) > 0.8) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/**
 * The picker card's window onto the frame, in [0,1] frame space: centred on the
 * dancer's box, grown to a 3:4 portrait IN PIXELS (so a 3:4 card shows it
 * undistorted), and slid back inside the frame rather than padded past its edge.
 * Shared by the canvas still and the live-video fallback so both frame the same.
 */
export function stillCrop(box: Rect | null, vw: number, vh: number): Rect {
  const b = box ?? { x: 0, y: 0, width: 1, height: 1 };
  let w = b.width * vw, h = b.height * vh;
  if (w / h < 0.75) w = h * 0.75;
  else h = w / 0.75;
  // Too big for the frame: shrink both, keeping 3:4.
  const fit = Math.min(1, vw / w, vh / h);
  w *= fit;
  h *= fit;
  const cx = (b.x + b.width / 2) * vw, cy = (b.y + b.height / 2) * vh;
  const sx = Math.min(Math.max(cx - w / 2, 0), vw - w), sy = Math.min(Math.max(cy - h / 2, 0), vh - h);
  return { x: sx / vw, y: sy / vh, width: w / vw, height: h / vh };
}

/** "left" / "middle" / "right" of the frame, for the picker's second line. */
export function sideWord(box: Rect | null): "left" | "middle" | "right" | null {
  if (!box) return null;
  const cx = box.x + box.width / 2;
  return cx < 0.4 ? "left" : cx > 0.6 ? "right" : "middle";
}

/**
 * Where to pin a dancer's number on the frame: just above the head, in [0,1] frame
 * space. Null for an unplaced dancer, a missing head joint, or a point behind the camera.
 */
export function markerPoint(doc: MotionResult, personIndex: number, sampleIndex: number): { x: number; y: number } | null {
  if (!rootPlacementObserved(doc, personIndex)) return null;
  const byName = new Map(doc.joint_hierarchy.joints.map((j) => [j.name, j.index]));
  const head = lookupJoint(byName, "head");
  if (head === undefined) return null;
  let p: [number, number, number];
  try {
    p = jointWorldPosition(doc, personIndex, sampleIndex, head);
  } catch {
    return null;
  }
  const up = doc.grounding.status === "none" ? [0, 1, 0] : doc.grounding.floor_plane?.normal ?? [0, 1, 0];
  return projectToFrameNorm(doc, [p[0] + up[0] * 0.28, p[1] + up[1] * 0.28, p[2] + up[2] * 0.28]);
}

/**
 * How each dancer's mesh is drawn. Only the one being learned by default, so a group
 * clip is not a crowd of bodies to tell apart; "Show everyone" brings the rest back
 * faint (grey, see-through, no shadow) for when the formation matters.
 */
export type DancerLook = "solo" | "faint" | "hidden";

export function dancerLook(personIndex: number, selectedIndex: number, showEveryone: boolean): DancerLook {
  if (personIndex === selectedIndex) return "solo";
  return showEveryone ? "faint" : "hidden";
}
