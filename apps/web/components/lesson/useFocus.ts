import { useEffect, useRef } from "react";
import type { Lesson } from "../LessonViewer";
import { focusAt, focusPath } from "../../lib/focus";
import { containFit } from "../../lib/motion";

/** Transform a common parent of the native video and its overlays. There
 * is one decoder, including when scrubbing, rotating or comparing views. */
export function useFocus({ detections, trackId, aspect, timeRef, mirrored }: Lesson, active: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const media = ref.current;
    const dancer = detections?.dancers.find(d => d.id === trackId);
    if (!active || !media || !detections || !dancer) return;
    const path = focusPath(dancer, detections.fps, aspect);
    let fit = { x: 1, y: 1 };
    let last = -1, raf = 0;
    const resize = () => {
      fit = containFit(aspect, media.clientWidth, media.clientHeight);
      last = -1;
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(media);
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const t = timeRef.current;
      if (last === t) return;
      last = t;
      const at = (t - detections.times[0]) * detections.fps;
      const { tx, ty, zoom, left, right } = focusAt(path, at, fit, mirrored);
      media.style.transform = "translate(" + tx*100 + "%," + ty*100 + "%) scale(" + zoom + ")";
      media.style.setProperty("--left", left*100 + "%");
      media.style.setProperty("--right", right*100 + "%");
      media.style.setProperty("--shrink", String(1 / zoom));
    };
    draw();
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      media.style.removeProperty("transform");
      for (const key of ["--left", "--right", "--shrink"]) media.style.removeProperty(key);
    };
  }, [active, detections, trackId, aspect, timeRef, mirrored]);
  return ref;
}
