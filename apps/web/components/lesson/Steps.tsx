import { memo, useEffect, useRef, useState } from "react";
import { Check, ChevronRight, ChevronsRight, ChevronLeft, Play, Pause, Repeat2, Scissors, Pencil, Undo2, ArrowRight, Link2, Clock3 } from "lucide-react";
import { countAtTime, timeOfCount } from "../../../../packages/navigation/src/core";
import { stepKey } from "../../lib/notebook";
import { figureParts } from "../../lib/countoff";
import { detectionIndex } from "../../lib/flow";
import type { Pose } from "../../lib/performers";
import { stepPose } from "../../lib/stepPose";
import { stepRange, type Detail } from "../../lib/practicePlan";
import { clock } from "../../lib/transport";
import type { Lesson } from "../LessonViewer";
import { PreviewFrame } from "./PreviewFrame";
import type { Practice } from "./useSteps";

type Props = { l: Lesson; p: Practice; edit: (i: number) => void; close?: () => void };

const levels: [Detail, string][] = [["phrase", "Phrases"], ["move", "Moves"], ["detail", "Details"]];

// Use the same frame as Freeze pose, without decoding the video again.
const PosePreview = memo(function PosePreview({ pose, aspect }: { pose: Pose; aspect: number }) {
  const points = stepPose(pose, aspect);
  if (!points) return null;
  const { lines, head, r } = figureParts(points, 15);
  const path = lines.map(line => "M" + line.map(([x, y]) => Math.round(x) + " " + Math.round(y)).join("L")).join("");
  return <svg className="st-pose" viewBox="-120 -120 240 240" aria-hidden="true">
    <path d={path} stroke="currentColor" strokeWidth={r} strokeLinecap="round" strokeLinejoin="round" fill="none"/>
    <circle cx={head[0]} cy={head[1]} r={r} fill="var(--orange)"/>
  </svg>;
});

export function Steps({ l, p, edit, close }: Props) {
  const list = useRef<HTMLDivElement>(null);
  const { index, current, steps, book, active, learned, progress, motion, track } = p;
  const dancer = track?.dancers.find(d => d.id === l.trackId);
  const isLoop = active >= 0;
  const finished = steps.length && progress === steps.length;
  const [confirm, setConfirm] = useState<Detail | null>(null);
  const [browsing, setBrowsing] = useState(false);
  // Scroll this list only. scrollIntoView also scrolls pinned phone toolbars.
  useEffect(() => {
    const el = list.current;
    const target = el?.children[index] as HTMLElement | null;
    if (!el || !target || browsing) return;
    const top = target.offsetTop - el.scrollTop;
    if (top < 0 || top + target.offsetHeight > el.clientHeight)
      el.scrollTop = target.offsetTop - (el.clientHeight - target.offsetHeight) / 2;
  }, [index, browsing, steps.length]);
  const play = (i: number, join = false) => {
    setBrowsing(false);
    p.practice(i, true, join);
    close?.();
  };
  const choose = (d: Detail) => {
    if (book.cuts) setConfirm(d);
    else p.changeDetail(d);
  };
  if (!current) return <p>Open a video to see steps.</p>;
  return <div className="st-steps">
    <div className="st-lesson-head">
      <div className="st-split">
        <h2>Step by step</h2>
        <span className="st-tally" aria-label={progress + " of " + steps.length + " learned"}>
          <Check size={15}/>{progress}/{steps.length}
        </span>
      </div>
      <div className="st-progress"><i style={{width: (100 * progress / steps.length) + "%"}}/></div>
      <div className="st-tabs" role="group" aria-label="How much to learn at a time">
        {levels.map(([d, name]) => <button key={d} aria-pressed={book.detail === d && !book.cuts} onClick={() => choose(d)}>{name}</button>)}
      </div>
      {confirm && <div className="st-ask">
        <p>Replace your edited cuts with suggested steps?</p>
        <button onClick={() => { p.changeDetail(confirm); setConfirm(null); }}>Replace cuts</button>
        <button onClick={() => setConfirm(null)}>Keep edits</button>
      </div>}
      <div className="st-split st-hint">
        <span>{book.cuts ? "Your edited steps" : p.sample ? "Choreography notes" : motion ? "Suggested from movement" : l.countsFrom === "none" ? "Set the beat for better steps" : "Suggested from counts"}</span>
        {book.cuts ? <button onClick={() => setConfirm(book.detail)}>Reset</button> :
          (p.trimmed || book.intro) && <button onClick={() => p.includeAll(!book.intro)}>{book.intro ? "Trim pauses" : "Include all"}</button>}
      </div>
    </div>
    <div ref={list} className="st-step-list" data-mirror={l.mirrored} role="list" aria-label="Practice steps" onWheel={() => setBrowsing(true)} onTouchMove={() => setBrowsing(true)}>
      {steps.map((s, i) => {
        const done = learned.has(stepKey(s));
        const selected = index === i;
        return <div key={stepKey(s)} role="listitem" className="st-step" data-current={selected} data-done={done}>
          <button className="st-step-play" aria-current={selected ? "step" : undefined} onClick={() => play(i)}>
            <span className="st-num" title={done ? "Learned" : undefined}>
              <span className="sr-only">Practice step {done ? (i + 1) + ", learned " : ""}</span>
              {done ? <Check size={17}/> : i + 1}
            </span>
            <span><b>{s.title}</b><small>{stepRange(l.structure.grid, s)} <span>·</span> {clock(s.start)}</small></span>
            {active === i && <Repeat2 size={17}/>}
            {track && dancer && s.moment != null && <PosePreview
              pose={dancer.points[detectionIndex(track, s.moment)]} aspect={track.width / track.height}/>}
          </button>
          <button className="st-edit" onClick={() => edit(i)} aria-label={"Edit step " + (i + 1)}><Pencil size={15}/></button>
        </div>;
      })}
    </div>
    <div className="st-step-footer">
      {browsing && <button className="st-return" onClick={() => setBrowsing(false)}>Show current step</button>}
      {p.saveError && <p role="alert">Can’t save on this browser. Changes last for this visit.</p>}
      {current.cue && isLoop && <p className="st-cue">{current.cue}</p>}
      {isLoop ? <>
        <div className="st-split st-upnext">
          <b>{p.joined ? "Steps " + index + " + " : "Step "}{index + 1}</b>
          {current.moment != null ? <button title="Pause on this step’s key pose"
            onClick={() => { l.pause(); l.seek(current.moment!); close?.(); }}>Freeze pose</button> :
            <span>Pass {l.passes + 1}</span>}
          <button onClick={() => l.setLoop(null)}>Exit loop</button>
        </div>
        <div className="st-row">
          <button className="st-soft" disabled={index === 0} onClick={() => play(index, !p.joined)}>
            <Link2 size={16}/>{p.joined ? "Separate" : "Join previous"}
          </button>
          <button className="st-action" onClick={() => { p.mark(index, true); close?.(); }}>
            {index + 1 === steps.length ? "Finish" : "Got it"} <ArrowRight size={17}/>
          </button>
        </div>
      </> : <>
        {finished ? <p>Every step learned. Try the whole dance.</p> : <p>Pick a step to repeat it at your pace.</p>}
        <button className="st-action" onClick={() => {
          if (finished) { l.jump(0); l.play(); close?.(); }
          else play(!l.playing && l.displayTime < 0.1 && p.resume != null ? p.resume : index);
        }}>
          <Play size={16} fill="currentColor"/>{finished ? "Play it through" :
          !l.playing && l.displayTime < 0.1 && p.resume ? "Resume step " + (p.resume + 1) : "Practice step " + (index + 1)}
        </button>
      </>}
    </div>
  </div>;
}

/** Editor can be opened for any step, even while a different one is playing. */
export function StepEditor({ l, p, i, close }: { l: Lesson; p: Practice; i: number; close: () => void }) {
  // An analysis update can change every suggested cut while this dialog
  // is open. Keep the selected interval and its neighbours until dismissal.
  const [draft] = useState(() => ({ steps: p.steps, dancer: l.trackId }));
  const s = draft.steps[i];
  const [title, setTitle] = useState(s?.title ?? "");
  const [problem, setProblem] = useState("");
  const grid = l.structure.grid;
  if (!s || s.start >= l.endS || (draft.dancer != null && draft.dancer !== l.trackId)) {
    return <div className="st-fields">
      <p>The available steps changed. Reopen the movement you want to edit.</p>
      <button onClick={close}>Return to lesson</button>
    </div>;
  }
  const adjust = (kind: Parameters<Practice["edit"]>[1], at = l.timeRef.current) => {
    if (p.edit(i, kind, at, draft.steps)) close();
    else setProblem("Keep at least 0.12 seconds in each step and stay inside the video.");
  };
  const done = p.learned.has(stepKey(s));
  const at = (t: number, d: number) => timeOfCount(grid, countAtTime(grid, t) + d);
  return <div className="st-fields">
    <form onSubmit={(e) => { e.preventDefault(); p.rename(s, title); close(); }}>
      <label htmlFor="st-name">Name this step</label>
      <div className="st-row"><input id="st-name" maxLength={60} value={title} onChange={(e) => setTitle(e.target.value)}/>
        <button className="st-action">Save</button></div>
    </form>
    <PreviewFrame video={l.video} mirror={l.mirrored}/>
    <div className="st-row">
      <button className="st-soft" onClick={() => { l.setLoop(null); l.seek(s.start); l.play(); }}><Play size={16}/>From start</button>
      <button className="st-soft" onClick={l.togglePlay}>{l.playing ? <Pause size={16}/> : <Play size={16}/>}{l.playing ? "Pause" : "Play"}</button>
    </div>
    <label className="st-time"><Clock3 size={16}/>Cut at {clock(l.displayTime, true)}
      <input type="range" aria-label="Cut position" min={s.start} max={s.end} step={0.01}
        value={Math.max(s.start, Math.min(s.end, l.displayTime))}
        onInput={(e) => { l.pause(); l.jump(e.currentTarget.valueAsNumber); }}/>
    </label>
    <div className="st-row">
      <button className="st-soft" onClick={() => adjust("split")}><Scissors size={16}/>Split here</button>
      <button className="st-soft" disabled={!draft.steps[i + 1]} onClick={() => adjust("merge")}><ChevronsRight size={16}/>Merge next</button>
    </div>
    <p>Move an edge by a quarter count. This also adjusts the neighboring step.</p>
    {(["start", "end"] as const).map((kind) => <div key={kind} className="st-row">
      <span>{kind === "start" ? "Start" : "End"} {clock(s[kind], true)}</span>
      <button className="st-soft" aria-label={kind + " earlier"} onClick={() => adjust(kind, at(s[kind], -.25))}><ChevronLeft size={16}/>¼</button>
      <button className="st-soft" aria-label={kind + " later"} onClick={() => adjust(kind, at(s[kind], .25))}>¼<ChevronRight size={16}/></button>
    </div>)}
    {problem && <p role="alert">{problem}</p>}
    <button className="st-soft" onClick={() => { p.mark(i, false, draft.steps); close(); }}>{done ? <Undo2/> : <Check/>}{done ? "Mark as still learning" : "Mark as learned"}</button>
  </div>;
}
