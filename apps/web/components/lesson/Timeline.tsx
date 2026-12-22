import { useEffect, useMemo, useRef, useState } from "react";
import { countLabel, timeOfCount } from "../../../../packages/navigation/src/core";
import { countLoop } from "../../lib/lessonEngine";
import { clock } from "../../lib/transport";
import { loopReadout, type LoopRange } from "../../lib/beatLoop";
import { LoopHandles } from "./LoopHandles";
import type { Lesson } from "../LessonViewer";
import { CountNumeral } from "./CountNumeral";
import { useCountDrag } from "./useCountDrag";
import { useCount } from "./hooks";

export function Counts({ l }: { l: Lesson }) {
  const { grid } = l.structure;
  const c = useCount(l.timeRef, grid, l.showAnds ? 0.5 : 1, l.loopTimes?.[1]);
  const now = Math.min(Math.floor(c), grid.countTotal);
  const { first, preview, handlers } = useCountDrag(Math.max(1, now), span => l.setLoop(span, { via: "count" }));
  const selected = preview ?? l.loop;
  const ready = l.countsFrom !== "none";
  return <div className="st-counts" role="group" aria-label={ready ? "Jump to a count or drag to loop counts" : "Provisional counts at 120 BPM"} data-ready={ready}>
    {Array.from({length: 8}, (_, i) => {
      const n = first + i;
      const t = timeOfCount(grid, n);
      const disabled = t < -0.02 || t >= l.endS - .003 || n > grid.countTotal;
      const inLoop = selected && n >= selected.startCount - 1e-5 && n < selected.endCount + 1 - 1e-5;
      return <button key={n} aria-label={"Jump to count " + (i + 1)}
        disabled={disabled} aria-current={now === n && !disabled ? "true" : undefined}
        data-loop={!!inLoop} data-downbeat={i === 0 || i === 4}
        {...handlers(n, e => {
          if (e.shiftKey) l.setLoop(countLoop(n, 1, grid.countTotal, l.loop?.startCount ?? Math.max(1, now)), { via: "count" });
          else l.jump(Math.max(0, t));
        })}>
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
  const [preview, setPreview] = useState<LoopRange | null>(null);

  return <div className="st-timeline">
    <span>{clock(displayTime)}</span>
    <div className="st-track">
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
      {loopTimes && <LoopHandles l={l} range={loopTimes} preview={preview} onPreview={setPreview}/>}
      {preview && <span className="st-drag-preview" aria-hidden="true" style={{
        left: "clamp(70px, " + (50 * (preview[0] + preview[1]) / endS) + "%, 100% - 70px)",
      }}>{loopReadout(grid, preview, endS).text}</span>}
    </div>
    <span>{clock(endS)}</span>
  </div>;
}
