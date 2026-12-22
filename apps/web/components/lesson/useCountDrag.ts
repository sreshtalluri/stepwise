import { useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { eightStartCount, type LoopSpan } from "../../../../packages/navigation/src/core";

/** Buttons represent the beats you hear, including the last one touched.
 * Hold the visible eight steady when playback crosses a 1 under the finger. */
export function useCountDrag(current: number, repeat: (span: LoopSpan) => void) {
  const [held, setHeld] = useState<number | null>(null);
  const [preview, setPreview] = useState<LoopSpan | null>(null);
  const drag = useRef<{ pointer: number; at: number; to: number; moved: boolean } | null>(null);
  const suppress = useRef(false);
  function clear() {
    drag.current = null;
    setHeld(null);
    setPreview(null);
  }
  function span(a: number, b: number) {
    return { startCount: Math.min(a, b), endCount: Math.max(a, b) };
  }
  function handlers(n: number, jump: (e: MouseEvent<HTMLButtonElement>) => void) {
    return {
      "data-count": n,
      onPointerDown(e: PointerEvent<HTMLButtonElement>) {
        if (!e.isPrimary || e.button !== 0) return;
        suppress.current = false;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { pointer: e.pointerId, at: n, to: n, moved: false };
        setHeld(eightStartCount(n));
      },
      onPointerMove(e: PointerEvent<HTMLButtonElement>) {
        const d = drag.current;
        if (d?.pointer !== e.pointerId) return;
        const target = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("button[data-count]");
        if (!target || target.parentElement !== e.currentTarget.parentElement || target.matches(":disabled")) return;
        const to = Number(target.dataset.count);
        if (to === d.to) return;
        d.to = to;
        d.moved = true;
        setPreview(span(d.at, to));
      },
      onPointerUp(e: PointerEvent<HTMLButtonElement>) {
        const d = drag.current;
        if (d?.pointer !== e.pointerId) return;
        if (d.moved) {
          repeat(span(d.at, d.to));
          suppress.current = true;
        }
        clear();
      },
      onLostPointerCapture(e: PointerEvent<HTMLButtonElement>) {
        if (drag.current?.pointer === e.pointerId) clear();
      },
      onPointerCancel: clear,
      onClick(e: MouseEvent<HTMLButtonElement>) {
        if (suppress.current && e.detail !== 0) { suppress.current = false; return; }
        jump(e);
      },
    };
  }
  return { first: held ?? eightStartCount(current), preview, handlers };
}
