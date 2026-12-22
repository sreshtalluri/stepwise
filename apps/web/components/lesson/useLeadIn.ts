import { useCallback, useEffect, useRef, useState } from "react";
import { countAtTime, timeOfCount } from "../../../../packages/navigation/src/core";
import type { Lesson } from "../LessonViewer";
import { unlockAudio } from "./hooks";

/** Four preparatory pulses in the tempo and playback rate of the section.
 * Book the sounds on the audio context so a busy renderer won't skip one. */
export function useLeadIn(l: Lesson) {
  const [number, show] = useState<number | null>(null);
  const active = useRef<(() => void) | null>(null);
  const stop = useCallback(() => {
    active.current?.();
    active.current = null;
    show(null);
  }, []);
  const { video } = l;
  useEffect(() => {
    const hide = () => { if (document.hidden) stop(); };
    document.addEventListener("visibilitychange", hide);
    return () => { active.current?.(); document.removeEventListener("visibilitychange", hide); };
  }, [video, stop]);

  function start() {
    if (active.current || !video) return;
    l.pause();
    const t = l.loopTimes?.[0] ?? (video.ended ? 0 : video.currentTime);
    l.seek(t);
    const grid = l.structure.grid;
    const count = Math.ceil(countAtTime(grid, t)-1e-5);
    const seconds = (timeOfCount(grid, count + 1) - timeOfCount(grid, count)) / l.speed;
    const ticks: number[] = [];
    const nodes: OscillatorNode[] = [];
    const a = unlockAudio();
    const t0 = (a?.ctx.currentTime ?? 0) + .07;
    show(5);
    for (let i = 0; i < 4; i++) {
      if (a) {
        const osc = a.ctx.createOscillator();
        const env = a.ctx.createGain();
        const on = t0 + seconds*i;
        osc.frequency.value = i === 0 ? 1180 : 840;
        env.gain.setValueAtTime(0, on);
        env.gain.linearRampToValueAtTime(Math.max(.001, l.clickVol * .8), on+.003);
        env.gain.exponentialRampToValueAtTime(.0001, on+.08);
        osc.connect(env).connect(a.out);
        osc.start(on);
        osc.stop(on+.09);
        nodes.push(osc);
      }
      if (i) ticks.push(window.setTimeout(() => show(5+i), 70+i*seconds*1000));
    }
    ticks.push(window.setTimeout(() => { stop(); l.play(); }, 70+4000*seconds));
    active.current = () => {
      ticks.forEach((n) => clearTimeout(n));
      nodes.forEach((n) => n.disconnect());
    };
  }
  return { number, start, stop };
}
