import { useState } from "react";
import { ArrowLeftRight, Clock3, Download, Fingerprint, Minus, Pause, Play, Plus, RotateCcw, TrendingUp } from "lucide-react";
import { gridFromTaps, normalizeStructure, retempo, setCountOne } from "../../../../packages/navigation/src/core";
import { SPEED_PRESETS, speedText } from "../../lib/lessonEngine";
import { clock } from "../../lib/transport";
import { firstOneTime, timingExample } from "../../lib/timingExample";
import { Counts } from "./Timeline";
import type { Lesson } from "../LessonViewer";

type Props = { l: Lesson; close: () => void };
export function SpeedTools({ l, close }: Props) {
  return <div className="st-fields">
    <div className="st-speed" role="group" aria-label="Playback speed">
      <button className="st-soft" disabled={l.speed <= .25} onClick={() => l.nudgeSpeed(-1)} aria-label="Slower"><Minus/></button>
      <strong>{speedText(l.speed)}</strong>
      <button className="st-soft" disabled={l.speed >= 2} onClick={() => l.nudgeSpeed(1)} aria-label="Faster"><Plus/></button>
    </div>
    <input type="range" min={.25} max={2} step={.05} value={l.speed} aria-label="Playback speed" onChange={(e) => l.pickSpeed(e.target.valueAsNumber)}/>
    <div className="st-row st-wrap">
      {SPEED_PRESETS.map((k) => <button key={k} aria-pressed={!l.buildUp && k === l.speed} className="st-soft"
        onClick={() => { l.pickSpeed(k); close(); }}>{speedText(k)}</button>)}
    </div>
    <button className="st-soft" aria-pressed={l.buildUp} onClick={() => {
      if (!l.loop) l.stepLoop(0);
      l.setBuildUp(!l.buildUp);
    }}><TrendingUp/> Build up to full speed</button>
    <p>Repeat {l.loop ? "this loop" : "a section"} at 0.5×. Each pass gets 0.1× faster until you reach the original speed.</p>
    <button className="st-action" onClick={close}>Done</button>
  </div>;
}

export function bpm(l: Lesson) { return Number((60 / l.structure.grid.secondsPerCount).toFixed(1)); }

export function TimingTools({ l, close }: Props) {
  const { grid } = l.structure;
  const [taps, setTaps] = useState<number[]>([]);
  const [input, setInput] = useState("");
  const [error, setError] = useState("");
  const tempo = bpm(l);
  const first = firstOneTime(grid);
  function download() {
    const example = timingExample(grid, l.suggestion, l.endS);
    if (!example) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(example, null, 2)], { type: "application/json" }));
    a.download = "stepwise-timing.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }
  const status = l.authored ? "Your timing" : l.countsFrom === "none" ? "Set the beat" :
    l.countsFrom === "weak" ? "Beat needs checking" : l.oneChecked ? "Count 1 checked" : l.oneUnsure ? "Check count 1" : "From the music";
  const tap = () => {
    if (!l.playing) {
      setTaps([]);
      l.setLoop(null);
      l.play();
      return;
    }
    const t = l.video?.currentTime ?? l.timeRef.current;
    const last = taps.at(-1);
    const next = last == null || t <= last || t-last > 2.1 ? [t] : [...taps,t];
    const result = gridFromTaps(l.structure, next, l.endS);
    if (result && t-last! >= .16 && result.grid.secondsPerCount <= 2) {
      if (next.length >= 3) l.editStructure(result);
    } else if (last != null && t - last < .16) return;
    setTaps(next);
  };
  const shift = (d: number) => l.editStructure(setCountOne(l.structure, grid.countOneS + d, l.endS));
  function manual() {
    const n = Number(input);
    if (!Number.isFinite(n) || n < 30 || n > 320) { setError("Enter a tempo between 30 and 320 BPM."); return; }
    setError("");
    setInput("");
    setTaps([]);
    l.editStructure(normalizeStructure({ ...l.structure, grid: { ...grid, beatTimesS: undefined,
      countOneS: first, secondsPerCount: 60/n } }, l.endS));
  }
  return <div className="st-fields st-timing">
    <div className="st-split">
      <h3>{status}</h3>
      <span>{tempo} BPM{grid.beatTimesS ? " · variable" : ""}</span>
    </div>
    {l.local && !l.authored && l.status}
    <p>{l.countsFrom === "none" ? "These counts use a temporary tempo. Play and tap along to set your own." :
      "Listen for the start of an eight. If it falls on 5, swap the two bar starts."}</p>
    <Counts l={l}/>
    <div className="st-row">
      <button className="st-soft" onClick={l.togglePlay}>{l.playing ? <Pause size={16}/> : <Play size={16}/>}{l.playing ? "Pause" : "Play"}</button>
      <button className="st-action" onClick={l.tapOne}>Tap on 1</button>
      <button className="st-soft" onClick={() => l.nudgeOne(4)}><ArrowLeftRight size={16}/>1 and 5</button>
    </div>
    <div className="st-split"><span className="st-time"><Clock3 size={15}/>First 1 {first >= l.endS ? "outside clip" : clock(first,true)}</span>
      <button className="st-link" onClick={() => l.tryOne(l.timeRef.current)}>Set 1 exactly here</button>
    </div>
    <div className="st-row st-wrap">
      <button className="st-soft" onClick={() => l.nudgeOne(-1)}>−1 beat</button>
      <button className="st-soft" onClick={() => shift(-.02)}>−20 ms</button>
      <button className="st-soft" onClick={() => shift(.02)}>+20 ms</button>
      <button className="st-soft" onClick={() => l.nudgeOne(1)}>+1 beat</button>
    </div>
    <details>
      <summary>Change tempo or tap the beat</summary>
      <div className="st-fields">
        <div className="st-row">
          <button className="st-soft" disabled={tempo < 60} onClick={() => l.editStructure(retempo(l.structure, "half", l.endS))}>Half tempo</button>
          <button className="st-soft" disabled={tempo > 160} onClick={() => l.editStructure(retempo(l.structure, "double", l.endS))}>Double tempo</button>
        </div>
        <form className="st-row" onSubmit={(e) => { e.preventDefault(); manual(); }}>
          <label htmlFor="st-bpm">Fixed BPM</label>
          <input type="number" min={30} max={320} step="any" required id="st-bpm" value={input} placeholder={String(tempo)}
            onChange={(e) => setInput(e.target.value)}/>
          <button className="st-soft">Set</button>
        </form>
        {error && <p role="alert">{error}</p>}
        <p>Tap at least three beats, starting on 1. This replaces the tempo with your average.</p>
        <div className="st-row">
          <button className="st-action" onClick={tap}><Fingerprint size={17}/>{!l.playing ? "Play to tap" : "Tap the beat"}{taps.length ? " · " + taps.length : ""}</button>
          <button className="st-soft" onClick={() => setTaps([])}>New taps</button>
        </div>
      </div>
    </details>
    <div className="st-row">
      <button className="st-soft" aria-pressed={l.showAnds} onClick={() => l.setShowAnds(!l.showAnds)}>Show “&amp;”</button>
      <button className="st-soft" aria-pressed={l.clickOn} onClick={() => l.setClickOn(!l.clickOn)}>Metronome</button>
    </div>
    {l.authored && first < l.endS && <details>
      <summary>Export this timing correction</summary>
      <div className="st-fields">
        <p>Download your counts and any suggested timing for review. The file leaves out the audio, video and lesson link. You choose whether to share it.</p>
        <button className="st-soft" onClick={download}><Download size={16}/>Download timing example</button>
      </div>
    </details>}
    <div className="st-row">
      <button className="st-soft" disabled={!l.authored} onClick={() => { l.resetCounts(); setTaps([]); }}><RotateCcw size={16}/>Reset counts</button>
      <button className="st-action" onClick={close}>Done</button>
    </div>
  </div>;
}
