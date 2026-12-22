import type { Dancer } from "./performers";
import { boundsAt } from "./performers";
import { cropTransform, type Rect } from "./motion";

const full = { x: 0, y: 0, width: 1, height: 1 };

/** A bidirectional camera path for one performer. It depends on source time
 * alone, so a paused seek and successive passes have identical framing. */
export function focusPath({ points }: Dancer, fps: number, aspect: number): Rect[] {
  const boxes = points.map((pose, i) => {
    const b = boundsAt(pose, i / fps);
    if (!b) return null;
    // COCO stops at the nose, wrists and ankles. Leave room beyond them.
    const dx = .12 * b.height / aspect;
    const x = Math.max(0, b.x - dx), y = Math.max(0, b.y - .16 * b.height);
    return { x, y, width: Math.min(1, b.x + b.width + dx) - x,
      height: Math.min(1, b.y + 1.1 * b.height) - y };
  });
  // Bridge isolated misses. After a longer disappearance, ease back out
  // to the whole frame, with no assumption about who comes back where.
  for (let i = 0; i < boxes.length;) {
    if (boxes[i]) { i++; continue; }
    let j = i;
    while (j < boxes.length && !boxes[j]) j++;
    if (i > 0 && j < boxes.length && j - i <= fps * .35) boxes.fill(boxes[i - 1], i, j);
    i = j;
  }
  // The first window is wider than the second by one sample. Every union
  // being averaged therefore contains today's pose AND its neighbours.
  // This protects a fast kick even when interpolating the camera at 60 Hz.
  const radius = Math.max(1, Math.round(Math.min(60, fps) * .36));
  const envelope = boxes.map((_, i) => {
    let x = 1, y = 1, right = 0, bottom = 0;
    for (let j = Math.max(0, i-radius-1); j <= Math.min(i+radius+1, boxes.length-1); j++) {
      const b = boxes[j];
      if (!b) return full;
      x = Math.min(x, b.x);
      y = Math.min(y, b.y);
      right = Math.max(right, b.x + b.width);
      bottom = Math.max(bottom, b.y + b.height);
    }
    return { x, y, width: right-x, height: bottom-y };
  });
  return envelope.map((_, i) => {
    let x = 0, y = 0, width = 0, height = 0, n = 0;
    for (let j = Math.max(0, i-radius); j <= Math.min(i+radius, envelope.length-1); j++) {
      const b = envelope[j];
      x += b.x;
      y += b.y;
      width += b.width;
      height += b.height;
      n++;
    }
    return { x: x/n, y: y/n, width: width/n, height: height/n };
  });
}

export function focusAt(path: Rect[], frame: number, fit: { x: number; y: number }, mirrored: boolean) {
  const i = Math.max(0, Math.min(path.length-1, Math.floor(frame)));
  const a = path[i] ?? full, b = path[i+1] ?? a;
  const u = Math.max(0, Math.min(1, frame-i));
  const mix = (k: keyof Rect) => a[k] + u * (b[k]-a[k]);
  const box = { x: mix("x"), y: mix("y"), width: mix("width"), height: mix("height") };
  if (mirrored) box.x = 1 - box.x - box.width;
  const { zoom, tx, ty } = cropTransform(box, fit, "contain");
  // Keep the horizontal highlight useful in portrait clips where the
  // dancer is already as tall as the screen and zoom alone can't help.
  const left = .5 + (box.x - .5) * fit.x;
  return { zoom, tx, ty, left, right: left + box.width * fit.x };
}
