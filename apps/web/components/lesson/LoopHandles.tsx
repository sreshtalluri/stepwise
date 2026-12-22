import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { beatLabel, dragBeats, moveEdge, nudgeBeat, type Edge, type LoopRange } from "../../lib/beatLoop";
import { clock, fromSeconds, MIN_LOOP_S } from "../../lib/transport";
import type { Lesson } from "../LessonViewer";

type Gesture = {
  pointer: number; edge: Edge | null; position: number; x: number;
  secondsPerPixel: number; playing: boolean; moved: boolean;
};

/** The sheet and the player share one set of handles. Keep a drag local
 * until release, so it doesn't seek the decoder on every finger movement. */
export function LoopHandles({ l, range, view, preview, onPreview, onSet }: {
  l: Lesson; range: LoopRange; view?: LoopRange; preview: LoopRange | null;
  onPreview: (range: LoopRange | null) => void; onSet?: (range: LoopRange, keep: boolean) => void;
}) {
  const { grid } = l.structure;
  const drag = useRef<Gesture | null>(null);
  const [left, right] = view ?? [0, l.endS];
  const pct = (t: number) => 100 * (t - left) / (right - left) + "%";
  const shown = preview ?? range;
  function apply(next: LoopRange, keep = true) {
    if (onSet) onSet(next, keep);
    else l.setLoop(fromSeconds(grid, ...next), { keep, via: "drag" });
  }
  function down(e: PointerEvent, edge: Edge | null) {
    if (!e.isPrimary || e.button !== 0 || drag.current) return;
    const r = e.currentTarget.parentElement!.getBoundingClientRect();
    if (!r.width) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const secondsPerPixel = (right - left) / r.width;
    drag.current = {
      pointer: e.pointerId, edge, x: e.clientX, secondsPerPixel, moved: false, playing: l.playing,
      position: edge === null ? left + (e.clientX - r.left) * secondsPerPixel : range[edge],
    };
    if (l.playing) l.pause();
  }
  function selection(e: PointerEvent, d: Gesture) {
    const dx = e.clientX - d.x;
    d.moved ||= Math.abs(dx) >= 3;
    const t = Math.max(left, Math.min(right, d.position + dx * d.secondsPerPixel));
    if (d.edge === null) return dragBeats(grid, range, d.position, t, l.endS);
    if (!d.moved) return range;
    return moveEdge(grid, range, d.edge, t, l.endS, e.altKey ? 0 : e.shiftKey ? .5 : 1);
  }
  function finish(e: PointerEvent, commit: boolean) {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    drag.current = null;
    onPreview(null);
    const result = commit ? selection(e, d) : range;
    if (result !== range) apply(result, d.edge !== null);
    if (d.playing) l.play();
  }
  const events = {
    onPointerMove(e: PointerEvent) {
      const d = drag.current;
      if (d?.pointer === e.pointerId) onPreview(selection(e, d));
    },
    onPointerUp: (e: PointerEvent) => finish(e, true),
    onPointerCancel: (e: PointerEvent) => finish(e, false),
    onLostPointerCapture: (e: PointerEvent) => finish(e, false),
  };
  function key(e: KeyboardEvent, i: Edge) {
    const dir = e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 :
      e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : 0;
    if (!dir && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const next = !dir ? moveEdge(grid, range, i, e.key === "Home" ? 0 : l.endS, l.endS) :
      e.altKey ? moveEdge(grid, range, i, range[i] + dir * .02, l.endS, 0) :
      nudgeBeat(grid, range, i, dir * (e.shiftKey ? .5 : 1), l.endS);
    if (next !== range) apply(next);
  }

  return <>
    <div className="st-selection" style={{ left: pct(shown[0]), width: 100 * (shown[1] - shown[0]) / (right - left) + "%" }}/>
    {view && <div className="st-draw" aria-hidden="true" onPointerDown={e => down(e, null)} {...events}/>}
    {([0, 1] as const).map(i => {
      const t = shown[i];
      return <button key={i} role="slider" aria-label={i ? "Loop end" : "Loop start"}
        aria-valuemin={i ? shown[0] + MIN_LOOP_S : 0} aria-valuemax={i ? l.endS : shown[1] - MIN_LOOP_S}
        aria-valuenow={t} aria-valuetext={"Count " + beatLabel(grid, t, l.endS) + ", " + clock(t, true)}
        className="st-edge" data-end={i} style={{ left: pct(t) }}
        onPointerDown={e => down(e, i)} {...events} onKeyDown={e => key(e, i)}><i/></button>;
    })}
  </>;
}
