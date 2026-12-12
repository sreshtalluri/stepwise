"use client";

import { useEffect, useRef } from "react";
import { COCO_BONES, detectionIndex, type Detections } from "../lib/flow";

/** Observed detector points for the selected performer only. The video
 * keeps its original frame and gaps in the track stay empty. */
export default function SkeletonOverlay({ det, video, trackId, mirrored }: {
  det: Detections; video: HTMLVideoElement | null; trackId: number | null; mirrored: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = canvas.current;
    if (!cv || !video || !det) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const lead = det.dancers.find((d) => d.id === trackId);
    if (!lead) return;
    const accent = "#ff9c35";
    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = cv.clientWidth;
      const h = cv.clientHeight;
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
        cv.width = Math.round(w * dpr);
        cv.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const i = detectionIndex(det, video.currentTime);
      const vw = video.videoWidth || det.width;
      const vh = video.videoHeight || det.height;
      if (i < 0 || !vw || !vh) return;
      const s = Math.min(w / vw, h / vh);
      const ox = (w - vw * s) / 2;
      const oy = (h - vh * s) / 2;
      const P = (p: [number, number]) => [ox + p[0] * vw * s, oy + p[1] * vh * s] as const;

      ctx.lineCap = "round";
      for (const d of [lead]) {
        const pts = d.points[i];
        if (!pts) continue;
        const color = accent;
        for (const [a, b] of COCO_BONES) {
          const pa = pts[a];
          const pb = pts[b];
          if (!pa || !pb) continue;
          const [x1, y1] = P(pa);
          const [x2, y2] = P(pb);
          // A dark underlay so the line reads on a bright frame too.
          ctx.strokeStyle = "rgba(18,16,15,0.55)";
          ctx.lineWidth = 6;
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
          ctx.strokeStyle = color;
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        }
        ctx.fillStyle = "#f2efe9";
        for (let k = 0; k < pts.length; k++) {
          const p = pts[k];
          if (!p || (k > 0 && k < 5)) continue; // nose only; eyes and ears are noise here
          const [x, y] = P(p);
          ctx.beginPath();
          ctx.arc(x, y, 2.4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [video, det, trackId]);

  return <canvas ref={canvas} className="st-gesture" style={{ transform: mirrored ? "scaleX(-1)" : undefined }} aria-hidden="true" />;
}
