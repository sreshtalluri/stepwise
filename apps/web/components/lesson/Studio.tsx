"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AudioLines, Box, Check, ChevronLeft, ChevronRight, Copy, Ellipsis, FlipVertical2, FolderOpen, Gauge,
  Keyboard, Layers, ListMusic, Maximize, Minimize, Pause, Play, Repeat2, RotateCcw, Share2, StepBack,
  StepForward, Timer, Users, Volume2, X,
} from "lucide-react";
import { privacy } from "../../lib/copy";
import { track } from "../../lib/analytics";
import { lessonKind, sharedLessonUrl } from "../../lib/lessons";
import ShareLesson, { copyLessonLink } from "../ShareLesson";
import { speedText } from "../../lib/lessonEngine";
import { loopReadout } from "../../lib/beatLoop";
import type { Lesson } from "../LessonViewer";
import Mark from "../brand/Mark";
import { ClickTools, CreditLine } from "./pieces";
import { useWakeLock } from "./hooks";
import { useLeadIn } from "./useLeadIn";
import { useSteps } from "./useSteps";
import { Dancers, Stage, ViewTools } from "./Views";
import { Recovery, useRecovery } from "./Recovery";
import { StepEditor, Steps } from "./Steps";
import { Counts, Timeline } from "./Timeline";
import { LoopTools } from "./LoopTools";
import { bpm, SpeedTools, TimingTools } from "./Timing";
import { readSyncDiagnostics, useSyncReadoutEnabled } from "./SyncReadout";

const sheets = {
  steps: "Step by step", edit: "Edit step", views: "Views", dancers: "Choose a dancer",
  recover: "Find a dancer",
  speed: "Playback speed", loop: "Loop a section", timing: "Counts and timing",
  sound: "Sound", more: "Lesson options", keys: "Controls",
};
type Sheet = keyof typeof sheets;

function Dialog({ title, kind, close, children }: {
  title: string; kind: Sheet; close: () => void; children: ReactNode;
}) {
  const el = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = el.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useEffect(() => { el.current?.scrollTo(0, 0); }, [kind]);
  return <dialog ref={el} className="st-dialog" aria-labelledby="st-dialog-title" data-dialog={kind}
    onCancel={(e) => { e.preventDefault(); close(); }}
    onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
    <div className="st-dialog-body">
      <header>
        <h2 id="st-dialog-title">{title}</h2>
        <button className="st-icon" onClick={close} aria-label="Close"><X size={21}/></button>
      </header>
      {children}
    </div>
  </dialog>;
}

function Shortcuts() {
  return <div className="st-fields">
    <p>Tap the video to play or pause. Hold while playing to slow down. Swipe up or down for the next or previous step.</p>
    <p>Tap a number to jump there, or drag across several counts to repeat them. In Loop, drag from one count to another. The last number marks where the loop restarts.</p>
    <dl className="st-shortcuts">
      {[
        ["Play or pause", "Space"], ["Step a beat", "← →"], ["Half a beat", "Shift + ← →"],
        ["Step a quarter", "Alt + ← →"], ["Previous or next step", "↑ ↓"], ["Change speed", "− +"],
        ["Loop or release", "L"], ["Set count 1", "1"], ["Mirror", "M"], ["Metronome", "T"],
        ["Large counts", "F"], ["Close", "Esc"],
      ].map(([name,key]) => <div key={name}><dt>{name}</dt><dd>{key}</dd></div>)}
    </dl>
  </div>;
}

export default function Studio({ l }: { l: Lesson }) {
  const p = useSteps(l);
  const lead = useLeadIn(l);
  const [drawer, setDrawer] = useState<Sheet | null>(null);
  const [editAt, setEditAt] = useState(0);
  const [big, setBig] = useState(false);
  const [pinpoint, setPinpoint] = useState(true);
  const [forget, setForget] = useState(false);
  const [copied, setCopied] = useState("");
  const syncDiagnostics = useSyncReadoutEnabled();
  const sheet = drawer ?? (l.pickerOpen ? "dancers" : null);
  const recovery = useRecovery(l, sheet === "recover");
  const missing = () => open("recover");
  const status = recovery.notice ? <button className="st-job" onClick={missing}>{recovery.notice}</button> :
    l.local && l.authored ? <span className="st-job">On device · Your timing</span> : l.status;
  const { number } = lead;
  const current = p.current;
  useWakeLock(l.playing || number !== null);

  function close() {
    setForget(false);
    setCopied("");
    l.setPickerOpen(false);
    setDrawer(null);
  }
  function open(kind: Sheet) {
    lead.stop();
    if (kind === "dancers" || kind === "recover") l.pause();
    l.setPickerOpen(false);
    setDrawer(kind);
  }
  function edit(i: number) {
    const step = p.steps[i];
    if (!step) return;
    l.pause();
    if (l.timeRef.current < step.start || l.timeRef.current >= step.end) l.jump((step.start + step.end)/2);
    setEditAt(i);
    open("edit");
  }
  function move(dir: number) {
    const i = p.index + dir;
    if (i < 0 || i >= p.steps.length) return;
    lead.stop();
    if (p.active >= 0) p.practice(i, l.playing);
    else if (l.loop) l.stepLoop(dir);
    else l.jump(p.steps[i].start);
  }
  function play() { if (number !== null) lead.stop(); else l.togglePlay(); }
  function loop() { if (l.loop) l.setLoop(null); else l.stepLoop(0); }
  async function copyLink() {
    const id = l.lessonId;
    const url = sharedLessonUrl(id, location.origin);
    track("share_started", { surface: "options", kind: lessonKind(id) }, id);
    setCopied(await copyLessonLink(id, "options", url) ?
      "Lesson link copied. Your edits stay on this device." : url);
  }
  async function copySyncDiagnostics() {
    const text = `${readSyncDiagnostics()}\n${navigator.userAgent}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied("Sync diagnostics copied.");
    } catch { setCopied(text); }
  }

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.defaultPrevented || document.querySelector("dialog[open]")) return;
      const target = e.target as HTMLElement;
      if (target?.matches("input, textarea, select, [contenteditable], [role=slider]")) return;
      if (e.key === " " && target?.closest("button") && target.matches(":focus-visible")) return;
      if (number != null) {
        if (e.key === "Escape" || e.key === " ") { e.preventDefault(); lead.stop(); }
        return;
      }
      const step = e.altKey ? .25 : e.shiftKey ? .5 : 1;
      switch (e.key.toLowerCase()) {
        case " ": play(); break;
        case "arrowleft": l.stepBeat(-step); break;
        case "arrowright": l.stepBeat(step); break;
        case "arrowup": move(-1); break;
        case "arrowdown": move(1); break;
        case "1": l.tapOne(); break;
        case "s": l.cycleSpeed(); break;
        case "-": case "_": case "<": l.nudgeSpeed(-1); break;
        case "=": case "+": case ">": l.nudgeSpeed(1); break;
        case "m": l.setMirrored(!l.mirrored); break;
        case "t": l.setClickOn(!l.clickOn); break;
        case "l": loop(); break;
        case "f": setBig(!big); break;
        case "escape": if (big) setBig(false); else l.setLoop(null); break;
        case "?": open("keys"); break;
        default: return;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  const isSingle = l.panels.length === 1;
  const playing = l.playing || number !== null;
  const uncertain = l.oneUnsure || l.countsFrom === "weak" || l.countsFrom === "none";
  const countLabel = l.countsFrom === "none" ? "Set beat" : uncertain ? "Check 1" : bpm(l) + " BPM";
  const active = p.active >= 0;
  const stepLabel = l.loop && !active ? "Custom loop" : "Step " + (p.index+1) + " of " + p.steps.length;
  const loopInfo = l.loopTimes && loopReadout(l.structure.grid, l.loopTimes, l.endS);
  const stepDetail = loopInfo?.text ?? current?.title;
  const prev = () => l.stepBeat(-1);
  const next = () => l.stepBeat(1);
  return <main className="ls studio" data-big={big} data-loop={!!l.loop}>
    <header className="st-top">
      <div className="st-heading">
        <Link href="/" className="st-home" aria-label="Stepwise home"><Mark/><span>stepwise</span></Link>
        <div className="st-title">
          <h1 title={l.title}>{l.title}</h1>
          {status ?? <CreditLine l={l}/>}
        </div>
      </div>
      <nav aria-label="Video views" className="st-camera">
        {l.canMesh && <div className="st-switch">
          <button onClick={l.recoverVideo} aria-pressed={isSingle && l.panels[0] === "video"}>Video</button>
          <button onClick={() => l.setPanels(["back"])} aria-pressed={isSingle && l.panels[0] === "back"}><Box size={16}/>Back</button>
        </div>}
        <button className="st-control" aria-pressed={l.mirrored} aria-label="Mirror" title="Mirror" onClick={() => l.setMirrored(!l.mirrored)}>
          <FlipVertical2 size={19}/><span>Mirror</span>
        </button>
        {(l.canMesh || l.multi || !!l.detections?.dancers.length) && <button className="st-control" aria-label="Views" title="Views" onClick={() => open("views")}>
          <Layers size={18}/><span>Views</span>
        </button>}
      </nav>
      <div className="st-tools">
        <button className="st-control st-plan-shortcut" aria-label="Open practice steps" onClick={() => open("steps")}>
          <ListMusic size={19}/><span>Steps</span>
        </button>
        {l.multi && <button className="st-control" aria-label="Choose a dancer" title="Choose a dancer" onClick={() => open("dancers")}>
          <Users size={19}/><span>Dancer {l.cast.ids.indexOf(l.trackId ?? -1)+1}</span>
        </button>}
        <button className="st-icon st-enlarge" aria-label={big ? "Exit large view" : "Large view"} title="Large view" onClick={() => setBig(!big)}>
          {big ? <Minimize size={19}/> : <Maximize size={19}/>}
        </button>
        {!l.local && <ShareLesson id={l.lessonId} beforeShare={() => { lead.stop(); l.pause(); }}/>}
        <button className="st-icon" aria-label="Lesson options" title="Lesson options" onClick={() => open("more")}><Ellipsis size={23}/></button>
      </div>
    </header>
    {(status || l.credit) && <div className="st-mobile-status">{status ?? <CreditLine l={l}/>}</div>}
    <div className="st-work">
      <Stage l={l} pinpoint={pinpoint} big={big} move={move} countIn={number} play={play}/>
      <aside className="st-side" aria-label="Practice plan" inert={big || l.phone}>
        {!l.phone && !big && <Steps l={l} p={p} edit={edit}/>}
      </aside>
    </div>
    {current && <div className="st-mini">
      <button className="st-icon" aria-label="Previous step" disabled={!p.index} onClick={() => move(-1)}><ChevronLeft size={19}/></button>
      <button className="st-mini-title" onClick={() => open("steps")}>
        <span className="sr-only">Step by step, </span>
        <ListMusic size={18}/><span><b>{stepLabel}</b><small>{stepDetail}</small></span>
      </button>
      {active ? <button className="st-action" onClick={() => p.mark(p.index,true)}><Check size={16}/>{p.index + 1 === p.steps.length ? "Finish" : "Got it"}</button>
        : <button className="st-soft" onClick={() => p.practice()} aria-label="Practice this step"><Repeat2 size={16}/>Step</button>}
      <button className="st-icon" aria-label="Next step" disabled={p.index + 1 === p.steps.length} onClick={() => move(1)}><ChevronRight size={19}/></button>
    </div>}
    <section className="st-console" aria-label="Playback">
      <div className="st-count-row">
        <button className="st-control st-tempo" aria-label={"Counts and timing, " + countLabel} title="Counts and timing" data-uncertain={uncertain} onClick={() => open("timing")}>
          <AudioLines size={18}/><span>{countLabel}</span>
        </button>
        <Counts l={l}/>
        <button className="st-control st-leadin" aria-label="Four beat count-in" title="Start with a four beat count-in" onClick={number === null ? lead.start : lead.stop}>
          <Timer size={18}/>Count-in
        </button>
      </div>
      <Timeline l={l}/>
      <div className="st-transport">
        <div className="st-bank">
          <button className="st-control st-speed-key" aria-label={"Playback speed, " + speedText(l.speed)} title="Playback speed" onClick={() => open("speed")}>
            {l.buildUp ? <Trending/> : <Gauge size={19}/>}{speedText(l.speed)}
          </button>
          <div className="st-loop-key" data-on={!!l.loop}>
            <button className="st-control" aria-label={l.loop ? "Loop a section, pass " + (l.passes+1) : "Loop a section"} title={loopInfo?.text ?? "Loop a section"} onClick={() => open("loop")}>
              <Repeat2 size={19}/><span>{loopInfo ? <>{loopInfo.from} → {loopInfo.until} · Pass {l.passes+1}</> : "Loop"}</span>
            </button>
            {l.loop && <button aria-label="Clear loop" onClick={() => l.setLoop(null)}><X size={15}/></button>}
          </div>
        </div>
        <div className="st-center">
          <button className="st-icon st-fine" aria-label="Back half a beat −½" title="Back half a beat" onClick={() => l.stepBeat(-.5)}>−½</button>
          <button className="st-icon" aria-label="Previous beat" title="Previous beat" onClick={prev}><StepBack size={23}/></button>
          <button className="st-play" aria-label={number != null ? "Cancel count-in" : l.playing ? "Pause" : "Play"} onClick={play}>
            {playing ? <Pause size={23} fill="currentColor"/> : <Play size={23} fill="currentColor"/>}
          </button>
          <button className="st-icon" aria-label="Next beat" title="Next beat" onClick={next}><StepForward size={23}/></button>
          <button className="st-icon st-fine" aria-label="Forward half a beat +½" title="Forward half a beat" onClick={() => l.stepBeat(.5)}>+½</button>
        </div>
        <div className="st-bank st-bank-right">
          <button className="st-icon st-replay" aria-label="Replay" title="Replay" onClick={() => { l.seek(l.loopTimes?.[0] ?? 0); l.play(); }}><RotateCcw size={19}/></button>
          <button className="st-control" aria-label="Sound" title="Music and metronome" aria-pressed={l.clickOn} onClick={() => open("sound")}>
            <Volume2 size={20}/><span>Sound</span>
          </button>
          <button className="st-icon st-key-help" aria-label="Controls" title="Controls" onClick={() => open("keys")}><Keyboard size={20}/></button>
          <button className="st-icon st-small-lead" aria-label="Count-in" onClick={number === null ? lead.start : lead.stop}><Timer size={20}/></button>
        </div>
      </div>
    </section>
    {sheet && <Dialog title={sheets[sheet] + (sheet === "edit" ? " " + (editAt+1) : "")} kind={sheet} close={close}>
      {sheet === "steps" && <Steps l={l} p={p} edit={edit} close={close}/>}
      {sheet === "edit" && <StepEditor l={l} p={p} i={editAt} close={close}/>}
      {sheet === "speed" && <SpeedTools l={l} close={close}/>}
      {sheet === "loop" && <LoopTools l={l} close={close}/>}
      {sheet === "timing" && <TimingTools l={l} close={close}/>}
      {sheet === "sound" && <ClickTools l={l}/>}
      {sheet === "views" && <ViewTools l={l} close={close} dancers={() => open("dancers")} missing={missing} pinpoint={pinpoint} togglePin={() => setPinpoint(!pinpoint)}/>}
      {sheet === "dancers" && <Dancers l={l} close={close} missing={missing}/>}
      {sheet === "recover" && <Recovery l={l} state={recovery} close={close}/>}
      {sheet === "keys" && <Shortcuts/>}
      {sheet === "more" && <div className="st-fields st-options">
        <div><h3>{l.title}</h3><CreditLine l={l}/>
          <p>{l.local ? "The file stays on this device. Reopen the same file to practice again." :
            "Step names, timing and progress are saved on this browser."}</p>
        </div>
        <div className="st-options-list">
          <button onClick={() => { setBig(!big); close(); }}><Maximize/>{big ? "Exit large view" : "Large view with counts"}</button>
          <button onClick={() => open("steps")}><ListMusic/>Step by step</button>
          <button onClick={() => open("timing")}><AudioLines/>Counts and timing</button>
          {l.recoverDancer && <button onClick={missing}><Users/>Someone missing?</button>}
          <button onClick={() => { close(); lead.start(); }}><Timer/>Start with a count-in</button>
          <button onClick={() => open("keys")}><Keyboard/>Controls</button>
          {!l.local && <button onClick={copyLink}><Share2/>Copy lesson link</button>}
          {syncDiagnostics && <button onClick={copySyncDiagnostics}><Copy/>Copy sync diagnostics</button>}
          <Link href="/lessons"><FolderOpen/>My lessons</Link>
        </div>
        {copied && <p role="status" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{copied}</p>}
        {(l.onReportOrRemove || l.onRemoveFromMyLessons) && <div className="st-options-list">
          {l.onRemoveFromMyLessons && (forget ? <div className="st-ask">
            <p>Erase this browser’s progress, edits and saved link? The cloud lesson will stay available.</p>
            <button onClick={() => { l.pause(); close(); l.onRemoveFromMyLessons?.(); }}>Forget lesson</button>
            <button onClick={() => setForget(false)}>Keep it</button>
          </div> : <button onClick={() => setForget(true)}>Forget on this device</button>)}
          {l.onReportOrRemove && <button onClick={() => { l.pause(); close(); l.onReportOrRemove?.(); }}>Report or remove video</button>}
        </div>}
        <div className="st-split"><Link href="/privacy">Privacy</Link><a href={"mailto:"+privacy.contact}>Contact</a></div>
      </div>}
    </Dialog>}
  </main>;
}

function Trending() { return <span aria-hidden="true">↗</span>; }
