import { useEffect, useMemo, useRef } from "react";
import { countLabel, countAtTime, eightStartCount, timeOfCount } from "../../../../packages/navigation/src/core";
import { countLoop } from "../../lib/lessonEngine";
import { clock, fromSeconds, MIN_LOOP_S } from "../../lib/transport";
import type { Lesson } from "../LessonViewer";
import { CountNumeral } from "./CountNumeral";
import { useCount } from "./hooks";

export function Counts({ l }: { l: Lesson }) {
  const { grid } = l.structure;
  const c = useCount(l.timeRef, grid, l.showAnds ? 0.5 : 1, l.loopTimes?.[1]);
  const now = Math.min(Math.floor(c), grid.countTotal);
  const first = eightStartCount(Math.max(1, now));
  const drag = useRef<{ at: number; to: number; x: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const ready = l.countsFrom !== "none";
  return <div className="st-counts" role="group" aria-label={ready ? "Jump to a count or drag to loop counts" : "Provisional counts at 120 BPM"} data-ready={ready}>
    {Array.from({length: 8}, (_, i) => {
      const n = first + i;
      const t = timeOfCount(grid, n);
      const disabled = t < -0.02 || t >= l.endS - .003 || n > grid.countTotal;
      const inLoop = l.loop && n >= l.loop.startCount - 1e-5 && n < l.loop.endCount + 1 - 1e-5;
      return <button key={n} data-count={n} aria-label={"Jump to count " + (i + 1)}
        disabled={disabled} aria-current={now === n && !disabled ? "true" : undefined}
        data-loop={!!inLoop} data-downbeat={i === 0 || i === 4}
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0) return;
          suppressClick.current = false;
          drag.current = { at: n, to: n, x: e.clientX, moved: false };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || !e.currentTarget.hasPointerCapture(e.pointerId) || Math.abs(e.clientX - d.x) < 6) return;
          const target = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("button[data-count]");
          if (!target || target.matches(":disabled")) return;
          d.to = Number(target.dataset.count);
          d.moved = true;
        }}
        onPointerCancel={() => { drag.current = null; }}
        onPointerUp={() => {
          if (drag.current?.moved) {
            l.setLoop(countLoop(drag.current.at, 1, grid.countTotal, drag.current.to), { via: "count" });
            suppressClick.current = true;
          }
          drag.current = null;
        }}
        onClick={(e) => {
          if (suppressClick.current && e.detail !== 0) { suppressClick.current = false; return; }
          if (e.shiftKey) l.setLoop(countLoop(n, 1, grid.countTotal, l.loop?.startCount ?? Math.max(1, now)), { via: "count" });
          else l.jump(Math.max(0, t));
        }}>
        {disabled ? <span className="st-rest" aria-hidden="true">·</span> :
          <CountNumeral c={n} total={grid.countTotal} half={c} ands={l.showAnds}/>}
      </button>;
    })}
  </div>;
}

export function LargeCount({ l }: { l: Lesson }) {
  const { grid } = l.structure;
  const c = useCount(l.timeRef, grid, l.showAnds ? .5 : 1, l.loopTimes?.[1]);
  if (c < 1 || c > grid.countTotal + .5 || timeOfCount(grid, Math.floor(c)) < -0.02) return null;
  return <span className="st-big-count">{c % 1 === 0 ? countLabel(c) : "&"}</span>;
}

export function Timeline({ l }: { l: Lesson }) {
  const { endS, timeRef, structure: { grid }, displayTime, loopTimes } = l;
  const track = useRef<HTMLDivElement>(null);
  const handle = useRef<HTMLDivElement>(null);
  const wasPlaying = useRef(false);
  const ticks = useMemo(() => {
    const every = grid.countTotal > 320 ? 8 : grid.countTotal > 132 ? 4 : 1;
    const points = [];
    for (let i = 1; i <= grid.countTotal; i += every) {
      const t = timeOfCount(grid, i);
      if (t > 0 && t < endS) points.push({ n: i, left: 100*t/endS + "%", first: (i - 1) % 8 === 0 });
    }
    return points;
  }, [grid, endS]);
  useEffect(() => {
    let id = 0;
    let last = -1;
    const paint = () => {
      id = requestAnimationFrame(paint);
      const t = timeRef.current;
      if (!handle.current || last === t) return;
      last = t;
      handle.current.style.width = 100 * Math.min(1, t/endS) + "%";
    };
    paint();
    return () => cancelAnimationFrame(id);
  }, [timeRef, endS]);
  function pause() { wasPlaying.current = l.playing; l.pause(); }
  function resume() { if (wasPlaying.current) l.play(); wasPlaying.current = false; }
  function adjust(i: number, time: number) {
    if (!loopTimes) return;
    const [a, b] = loopTimes;
    const t = Math.min(endS, Math.max(0, time));
    const span = i ? fromSeconds(grid, a, Math.max(a + MIN_LOOP_S, t)) :
      fromSeconds(grid, Math.min(t, b - MIN_LOOP_S), b);
    l.setLoop(span, { keep: true, via: "drag" });
  }

  return <div className="st-timeline">
    <span>{clock(displayTime)}</span>
    <div ref={track} className="st-track">
      <div className="st-line"/>
      {ticks.map((tick) => <i key={tick.n} className="st-tick" data-first={tick.first} style={{ left: tick.left }}/>)}
      <div className="st-played" ref={handle}/>
      {/* One input event per move. A trailing change can read back a
          different rounded value while this controlled slider rerenders. */}
      <input aria-label="Video position" type="range" min="0" max={endS} step={0.01}
        value={Math.min(endS, displayTime)} aria-valuetext={clock(displayTime, true)}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); pause(); }}
        onInput={(e) => l.jump(e.currentTarget.valueAsNumber)}
        onPointerUp={resume} onPointerCancel={resume}/>
      {loopTimes && <>
        <div className="st-selection" style={{left: 100*loopTimes[0]/endS + "%", width: 100*(loopTimes[1]-loopTimes[0])/endS + "%"}}/>
        {loopTimes.map((t, i) =>
          <button key={i} role="slider" aria-label={i ? "Loop end" : "Loop start"}
            aria-valuemin={i ? loopTimes[0] + MIN_LOOP_S : 0} aria-valuemax={i ? endS : loopTimes[1] - MIN_LOOP_S}
            aria-valuenow={t} aria-valuetext={clock(t, true)}
            className="st-edge" data-end={i} style={{left: 100*t/endS + "%"}}
            onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); pause(); }}
            onPointerMove={(e) => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId) || !track.current) return;
              const r = track.current.getBoundingClientRect();
              const pos = (e.clientX-r.left)/r.width * endS;
              const snap = e.shiftKey ? .5 : 1;
              const t = e.altKey || e.pointerType === "touch" ? pos :
                timeOfCount(grid, Math.round(countAtTime(grid, pos)/snap)*snap);
              adjust(i, t);
            }}
            onPointerUp={resume} onPointerCancel={resume}
            onKeyDown={(e) => {
              const dir = e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : 0;
              if (!dir) return;
              e.preventDefault();
              adjust(i, e.altKey ? t + .02 * dir : timeOfCount(grid, countAtTime(grid,t) + dir*(e.shiftKey ? .5 : 1)));
            }}>
            <i/>
          </button>
        )}
      </>}
    </div>
    <span>{clock(endS)}</span>
  </div>;
}
