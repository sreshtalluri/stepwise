import { useEffect, useRef } from "react";

/** Show the exact frame under the dialog. One decode path, including
 * blob URLs, so changing a cut never triggers a second video download. */
export function PreviewFrame({ video, mirror }: { video: HTMLVideoElement | null; mirror: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d", {alpha: false});
    if (!ctx || !canvas || !video) return;
    let id = 0;
    const paint = () => {
      if (video.readyState < 2 || !video.videoWidth) return;
      const scale = Math.min(1, 540 / Math.max(video.videoWidth, video.videoHeight));
      const w = Math.round(video.videoWidth * scale);
      const h = Math.round(video.videoHeight * scale);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      ctx.drawImage(video,0,0,w,h);
    };
    const frame = () => {
      paint();
      if (!video.paused && !video.ended) id = requestAnimationFrame(frame);
    };
    const run = () => { cancelAnimationFrame(id); frame(); };
    const events = ["loadeddata", "play", "pause", "seeked", "resize"];
    for (const event of events) video.addEventListener(event,run);
    run();
    return () => {
      cancelAnimationFrame(id);
      for (const event of events) video.removeEventListener(event,run);
    };
  },[video]);
  return <canvas className="st-cut-preview" data-mirror={mirror} ref={ref} aria-label="Video at the playhead"/>;
}
