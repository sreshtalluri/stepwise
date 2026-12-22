import { useEffect, useRef, useState } from "react";
import { Download, X } from "lucide-react";
import type { MotionResult } from "../../lib/motion";

type Audio = { samples: Float32Array; sampleRate: number };
type State = "ready" | "loading" | "failed" | "uncertain" | number;

/** The header and timing sheet share a single worker. Keep the quick
 * estimate and playback intact on cancellation, no signal or network loss. */
export function useDeviceCounts(audio: Audio | null, apply: (counts: NonNullable<MotionResult["proposed_counts"]>) => void) {
  const [state, setState] = useState<State>("ready");
  const pending = useRef<(() => void) | null>(null);
  useEffect(() => () => pending.current?.(), []);

  function refine() {
    if (!audio || pending.current) return;
    let worker: Worker | undefined;
    const timeout = window.setTimeout(() => finish("failed"), 120000);
    const stop = () => {
      clearTimeout(timeout);
      worker?.terminate();
      pending.current = null;
    };
    function finish(result: State) {
      if (pending.current !== stop) return;
      stop();
      setState(result);
    }
    setState("loading");
    pending.current = stop;
    try {
      worker = new Worker("/device-counts/worker.mjs", { type: "module" });
      worker.onerror = () => finish("failed");
      worker.onmessage = ({ data }) => {
        if (pending.current !== stop) return;
        if (typeof data.progress === "number") setState(Math.round(data.progress * 100));
        else if (data.counts) {
          apply(data.counts);
          finish("ready");
        } else finish(data.error ? "failed" : "uncertain");
      };
      // Transfer a copy. The audio clock still needs the original buffer.
      const samples = audio.samples.slice();
      worker.postMessage({ samples, sampleRate: audio.sampleRate }, [samples.buffer]);
    } catch { finish("failed"); }
  }

  if (!audio) return null;
  if (state === "loading" || typeof state === "number")
    return <button className="st-job st-refine" onClick={() => { pending.current?.(); setState("ready"); }}>
      {state === "loading" ? "Loading count model…" : "Finding counts · " + state + "%"} <X aria-hidden="true" size={14}/> Cancel
    </button>;
  if (state === "uncertain") return <span className="st-job" role="status">Unclear beat · Check count 1</span>;
  return <button className="st-job st-refine" onClick={refine}>
    <Download aria-hidden="true" size={14}/>
    {state === "failed" ? "Retry count model" : "Refine counts on device"} · 25 MB
  </button>;
}
