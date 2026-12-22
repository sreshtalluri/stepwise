import { useMemo, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, Minus, Pause, Play, Plus, Repeat2 } from "lucide-react";
import { countAtTime, countLabel, timeOfCount } from "../../../../packages/navigation/src/core";
import { eightWindows, LABEL_EPS, loopReadout, nudgeBeat, suggestedEight, windowAtTime, type EightWindow, type LoopRange } from "../../lib/beatLoop";
import { clock, fromSeconds, MIN_LOOP_S } from "../../lib/transport";
import type { Lesson } from "../LessonViewer";
import { LoopHandles } from "./LoopHandles";

type Props = { l: Lesson; close: () => void };
type Change = (range: LoopRange, keep?: boolean) => void;
const windowName = (w: EightWindow) => !w.number ? "Intro" : "Eight " + w.number + (w.full ? "" : " · partial");

function BeatEditor({ l, range, windows, set }: {
  l: Lesson; range: LoopRange; windows: EightWindow[]; set: Change;
}) {
  const { grid } = l.structure;
  const { endS } = l;
  const [preview, setPreview] = useState<LoopRange | null>(null);
  const shown = preview ?? range;
  const { from, until, beats, length } = loopReadout(grid, shown, endS);
  const index = windowAtTime(windows, range[0]);
  const current = windows[index];
  const last = windows[windowAtTime(windows, range[1] - .00001)];
  const left = Math.min(current?.range[0] ?? 0, range[0]);
  const right = Math.max(last?.range[1] ?? endS, range[1]);
  const pct = (t: number) => 100 * (t - left) / (right - left) + "%";
  const ticks = useMemo(() => {
    const a = Math.ceil(countAtTime(grid, left) - LABEL_EPS);
    const b = Math.floor(countAtTime(grid, right) + LABEL_EPS);
    const step = b-a <= 9 ? 1 : b-a <= 18 ? 2 : b-a <= 36 ? 4 : Math.ceil((b-a)/72) * 8;
    const marks = [];
    for (let c = Math.max(1, a); c <= b; c++) {
      if ((c - 1) % step === 0) marks.push({ c, t: timeOfCount(grid, c) });
    }
    return marks;
  }, [grid, left, right]);
  function choose(i: number) { if (windows[i]) set(windows[i].range); }
  const provisional = l.countsFrom === "none";
  const available = countAtTime(grid, endS) - Math.round(countAtTime(grid, range[0]));
  return <>
    {current && <div className="st-eights">
      <button className="st-soft" aria-label="Previous eight" disabled={!index} onClick={() => choose(index-1)}><ChevronLeft/></button>
      <label>
        <select aria-label="Choose an eight" value={index} onChange={e => choose(Number(e.target.value))}>
          {windows.map((w, i) => <option key={i} value={i}>{windowName(w)} · {clock(w.range[0], true)}</option>)}
        </select>
        <ChevronDown size={16}/>
      </label>
      <button className="st-soft" aria-label="Next eight" disabled={index+1 >= windows.length} onClick={() => choose(index+1)}><ChevronRight/></button>
    </div>}
    <div className="st-beat-selection">
      <div className="st-ruler" role="group" aria-label="Drag between counts to loop">
        <div className="st-line"/>
        {ticks.map(({ c, t }) => <span key={c} className="st-ruler-tick" aria-hidden="true"
          data-one={countLabel(c) === 1} data-in={t >= shown[0] - 1e-6 && t < shown[1] - 1e-6}
          style={{ left: pct(t) }}>{countLabel(c)}</span>)}
        <LoopHandles l={l} range={range} preview={preview} view={[left, right]} onPreview={setPreview} onSet={set}/>
        {l.playing && l.displayTime >= left && l.displayTime < right &&
          <i className="st-ruler-head" style={{ left: pct(l.displayTime) }}/>}
      </div>
      <p>{provisional ? "Temporary counts. Set the beat in Counts and timing." :
        "Drag between counts or move either end."}</p>
    </div>
    <div className="st-boundaries">
      {([0,1] as const).map(i => {
        const before = nudgeBeat(grid, range, i, -1, endS);
        const after = nudgeBeat(grid, range, i, 1, endS);
        const name = i ? "End" : "Start";
        return <div key={i}>
          <button aria-label={name + " one beat earlier"} disabled={before === range} onClick={() => set(before, true)}><Minus size={17}/></button>
          <span><b>{i ? "Until " + until : "From " + from}</b><small>{clock(shown[i], true)}</small></span>
          <button aria-label={name + " one beat later"} disabled={after === range} onClick={() => set(after, true)}><Plus size={17}/></button>
        </div>;
      })}
    </div>
    <div className="st-length">
      <div className="st-split">
        <b role="status">{beats}</b>
        {current && <button className="st-link" onClick={() => choose(index)}>
          <Repeat2 size={16}/>{current.full ? "1 → next 1" : current.number ? "1 → end" : "Loop intro"}
        </button>}
      </div>
      <div className="st-tabs" role="group" aria-label="Loop length in beats">
        {[1,2,4,8,16].map(n => <button key={n} disabled={n > available + LABEL_EPS} aria-pressed={Math.abs(length - n) < LABEL_EPS}
          onClick={() => l.setLoopLen(n, range[0])}>{n}</button>)}
        <button aria-pressed={shown[0] < .00001 && shown[1] >= endS - .00001} onClick={() => set([0, endS])}>All</button>
      </div>
    </div>
  </>;
}

export function LoopTools({ l, close }: Props) {
  const { grid } = l.structure;
  // Opening the sheet proposes an eight. Closing it without touching
  // anything leaves the running clip alone.
  const [at] = useState(() => l.timeRef.current);
  const [exact, setExact] = useState(false);
  const [error, setError] = useState("");
  const [first, setFirst] = useState<number | null>(null);
  const windows = useMemo(() => eightWindows(grid, l.endS), [grid, l.endS]);
  const range: LoopRange = l.loopTimes ?? suggestedEight(windows, at) ?? [0, l.endS];
  const [a,b] = range;
  function set([start, end]: LoopRange, keep = false) {
    start = Math.max(0, start);
    end = Math.min(l.endS, end);
    if (!Number.isFinite(start + end) || end - start < MIN_LOOP_S - 1e-6) {
      setError("End the loop at least 0.12 seconds after it starts.");
      return;
    }
    setError("");
    setFirst(null);
    l.setLoop(fromSeconds(grid, start, end), { keep, via: exact ? "marker" : "drag" });
  }
  return <div className="st-fields st-loop-tools">
    <div className="st-tabs" role="group" aria-label="Choose loop by">
      <button aria-pressed={!exact} onClick={() => { setExact(false); setError(""); setFirst(null); }}>Beats</button>
      <button aria-pressed={exact} onClick={() => setExact(true)}>Exact time</button>
    </div>
    {!exact ? <BeatEditor l={l} range={range} windows={windows} set={set}/> : <>
      <p>Move the playhead, set A, then move it again and set B.</p>
      <div className="st-row st-marker">
        <button className="st-soft" onClick={l.togglePlay} aria-label={l.playing ? "Pause clip" : "Play clip"}>{l.playing ? <Pause size={15}/> : <Play size={15}/>}</button>
        <input aria-label="Loop marker position" type="range" min={0} max={l.endS} value={l.displayTime} step={0.01}
          onInput={(e) => { l.pause(); l.jump(e.currentTarget.valueAsNumber); }}/>
        <span>{clock(l.displayTime,true)}</span>
      </div>
      <div className="st-row">
        <button className="st-soft" aria-pressed={first != null} onClick={() => {
          l.setLoop(null); setError(""); setFirst(l.timeRef.current);
        }}>Set A {first != null ? clock(first,true) : ""}</button>
        <button className="st-soft" disabled={first == null && !l.loop} onClick={() => set([first ?? a, l.timeRef.current])}>Set B</button>
      </div>
      {l.loopTimes && <>
        <b>{loopReadout(grid, range, l.endS).text}</b>
        {[a,b].map((t, i) => <div className="st-row" key={i}>
          <span>{i ? "B" : "A"} · {clock(t, true)}</span>
          {[-1,1].map((d) => <button key={d} className="st-soft" aria-label={(i ? "End" : "Start") + (d < 0 ? " 50ms earlier" : " 50ms later")}
            onClick={() => set(i ? [a,b+.05*d] : [a+.05*d,b])}>{d < 0 ? "−" : "+"}50 ms</button>)}
        </div>)}
        <div className="st-row">
          <button className="st-soft" disabled={a <= .001} onClick={() => l.stepLoop(-1)}><ChevronLeft size={16}/>Previous loop</button>
          <button className="st-soft" disabled={b >= l.endS - .001} onClick={() => l.stepLoop(1)}>Next loop<ChevronRight size={16}/></button>
        </div>
      </>}
    </>}
    {error && <p role="alert">{error}</p>}
    <div className="st-row">
      <button disabled={!l.loop && first === null} className="st-soft" onClick={() => { l.setLoop(null); close(); }}>Clear loop</button>
      <button className="st-action" disabled={exact ? !l.loop : b - a < MIN_LOOP_S - 1e-6}
        onClick={() => { if (!l.loop) set(range); else l.seek(a); l.play(); close(); }}><Repeat2 size={18}/>Play loop</button>
    </div>
  </div>;
}
