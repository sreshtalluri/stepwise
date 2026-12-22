"use client";

import { Component, lazy, memo, Suspense, useEffect, useMemo, useRef, useState } from "react";
import type { Stage3DProps } from "../Stage3D";
import { cropRegions, sampleIndexAt, steadyCropAt, steadyCropTrack, viewLabel,
  STEADY_CROP_SIGMA_REDUCED_S, STEADY_CROP_SIGMA_S, type CropRegion, type ViewId } from "../../lib/motion";
import { footContact, type FootContact } from "../../lib/footContact";
import { lesson as copy } from "../../lib/copy";
import { SAMPLE_ID } from "../../lib/lessons";
import { frameSource } from "../../lib/video";
import { useFocus } from "./useFocus";
import { prefersReducedMotion } from "../../lib/reveal";
import { CHECK_BEATS, CHECK_GAP_MS, soundTimingFrom, SYNC_MAX_MS, SYNC_MIN_MS } from "../../lib/metronome";
import { unlockAudio } from "./hooks";
import { heardPerfMs } from "./audioClock";
import type { Lesson } from "../LessonViewer";

const Model = lazy(() => import("../Stage3D"));

class StageBoundary extends Component<{ children: React.ReactNode; fallback: React.ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

// The source player and its clock stay independent of a slow or unsupported
// WebGL device, a dropped context, or a missing dancer file.
const Stage = memo(function Stage({ recover, ...props }: Stage3DProps & { recover: () => void }) {
  const [lost, setLost] = useState(false);
  const [visible, setVisible] = useState<string | null>(null);
  const source = props.glbUrls[props.selectedIndex];
  const wrapper = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = wrapper.current;
    const fail = () => setLost(true);
    host?.addEventListener("webglcontextlost", fail, true);
    return () => host?.removeEventListener("webglcontextlost", fail, true);
  }, []);
  const fallback = <div className="ls-unavailable" role="status">
    <span>3D couldn’t load on this device.</span>
    <button onClick={recover}>Return to video</button>
  </div>;
  return <div className="ls-model" ref={wrapper}>
    {lost ? fallback : <StageBoundary fallback={fallback}>
      <Suspense fallback={null}>
        <Model {...props} onReady={() => setVisible(source)} />
      </Suspense>
      {visible !== source && <div className="ls-wait" role="status">Loading 3D…</div>}
    </StageBoundary>}
  </div>;
});

/**
 * A 3D angle in a panel of its own, with its honesty tag in the corner: every angle but
 * the camera's is an estimate (DESIGN.md §7h), so it says "SIDE · est.".
 */
export function AnglePane({ l, angle }: { l: Lesson; angle: ViewId }) {
  // Dragged round, it is no longer the preset it is named after. A new angle starts fresh.
  const [orbited, setOrbited] = useState(false);
  useEffect(() => setOrbited(false), [angle]);
  if (!l.doc || !l.canMesh) return null;
  return (
    <div className="ls-pane">
      <Stage
        doc={l.doc}
        selectedIndex={l.selected}
        view={angle}
        mirrored={l.mirrored}
        timeRef={l.smoothTimeRef}
        follow={l.follow}
        recover={l.recoverVideo}
        glbUrls={l.glbUrls}
        showEveryone={l.showEveryone}
        onOrbit={setOrbited}
      />
      <span className="ls-tag ls-corner" title={orbited ? copy.views.orbitedHint : viewLabel(angle, l.mirrored)}>
        {orbited ? copy.views.orbited : angle}
        {l.mirrored && ` · ${copy.views.mirrored}`} · {copy.views.est}
      </span>
    </div>
  );
}

/**
 * The camera panel: the one `<video>` (the clock and the sound), with the mesh laid
 * over it from the clip's own camera ("On video") or bare ("Video"). With neither
 * picked it stays mounted off-screen, still playing: it is still the clock.
 */
export function MainStage({
  l,
  children,
  className = "",
  view,
  focus,
  hidden = false,
}: {
  l: Lesson;
  children?: React.ReactNode;
  className?: string;
  view: "overlay" | "video";
  focus: boolean;
  hidden?: boolean;
}) {
  const { mirrored } = l;
  const media = useFocus(l, focus && !hidden);
  const tag = view === "overlay" ? copy.views.overlay : copy.views.video;
  return (
    <div className={`ls-stage ${hidden ? "ls-offstage" : ""} ${className}`} data-view={view} aria-hidden={hidden || undefined}>
      <div ref={media} className="st-media" data-focus={focus}>
        <video
          ref={l.setVideo}
          className="ls-video"
          style={mirrored ? { transform: "scaleX(-1)" } : undefined}
          aria-label={l.title}
          onLoadedData={() => l.setError("")}
          onError={() => l.setError("Video unavailable. Check the connection or choose a compatible file.")}
          // CORS like the thumbnail and the dancer stills (captureThumb, useFrameGrabs) on
          // the same URL. R2 sends ACAO only to a request with an Origin, with no Vary and
          // a year's max-age, so a plain request first cached a copy without it, and the
          // canvas grab in the same second failed: job_345's black My lessons card.
          crossOrigin="anonymous"
          src={frameSource(l.videoUrl)}
          poster={l.lessonId === SAMPLE_ID ? "/sample/side-to-side.webp" : undefined}
          muted={l.replacement || undefined}
          playsInline
          preload="auto"
          onPlay={() => l.setPlaying(true)}
          onPause={() => l.setPlaying(false)}
        />
        {view === "overlay" && l.doc && l.canMesh && (
          // Mirrored by CSS with the video, never on the mesh, so the two flip together.
          <div className="ls-overlay" style={mirrored ? { transform: "scaleX(-1)" } : undefined}>
            <Stage recover={l.recoverVideo} doc={l.doc} selectedIndex={l.selected} view="overlay" mirrored={false} timeRef={l.meshTimeRef} glbUrls={l.glbUrls} onAbsent={l.setAbsent} showEveryone={l.showEveryone} overlay />
          </div>
        )}
        {children}
      </div>
      <span className="ls-tag ls-corner">
        {tag}
        {mirrored && ` · ${copy.views.mirrored}`}
      </span>
      {/* Not in frame / unsure, for screen readers; sighted learners get it under "?". */}
      <p className="sr-only" aria-live="polite">
        {l.absent.join(", ")}
      </p>
    </div>
  );
}

export function CropPeek({
  l,
  region,
  contacts,
  onClick,
  pressed,
}: {
  l: Lesson;
  region: CropRegion;
  contacts: { left: FootContact; right: FootContact }[] | null;
  onClick?: () => void;
  pressed?: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cueRef = useRef<HTMLSpanElement | null>(null);
  const [live, setLive] = useState(false);
  const { video, doc, timeRef, selected, mirrored } = l;

  useEffect(() => {
    if (!video || !doc || selected < 0) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d") ?? null;
    if (!canvas || !ctx) return;
    let handle = 0;
    let reported = false;
    let lastCue = "";
    const sigma = prefersReducedMotion() ? STEADY_CROP_SIGMA_REDUCED_S : STEADY_CROP_SIGMA_S;
    const track = steadyCropTrack(doc, selected, region, sigma);
    const feet = region === "feet" || region === "left_foot" || region === "right_foot";

    const tick = () => {
      handle = requestAnimationFrame(tick);
      const t = timeRef.current;
      const rect = steadyCropAt(doc.sample_times_s, track, t);
      if (feet && contacts && cueRef.current) {
        const c = contacts[sampleIndexAt(doc.sample_times_s, t)];
        const word = (f: FootContact) => (f === "planted" ? copy.crop.down : f === "lifted" ? copy.crop.lifted : "");
        // Compact: "down" when both feet are planted, else which foot is lifted.
        const lifted = c && [c.right === "lifted" && copy.crop.rightShort, c.left === "lifted" && copy.crop.leftShort].filter(Boolean);
        const cue =
          !rect || !c
            ? ""
            : region === "left_foot"
              ? word(c.left)
              : region === "right_foot"
                ? word(c.right)
                : c.left === "unknown" || c.right === "unknown"
                  ? ""
                  : !lifted || lifted.length === 0
                    ? copy.crop.down
                    : lifted.length === 2
                      ? copy.crop.lifted
                      : `${lifted[0]} ${copy.crop.lifted}`;
        if (cue !== lastCue) {
          lastCue = cue;
          cueRef.current.textContent = cue;
          cueRef.current.dataset.lifted = /lifted/.test(cue) ? "1" : "0";
        }
      }
      if (!rect || video.readyState < 2) {
        if (reported) {
          reported = false;
          setLive(false);
        }
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        return;
      }
      const vw = video.videoWidth || doc.source_video.width_px;
      const vh = video.videoHeight || doc.source_video.height_px;
      if (!vw || !vh) return;
      if (!reported) {
        reported = true;
        setLive(true);
      }
      const sx = rect.x * vw, sy = rect.y * vh, sw = rect.width * vw, sh = rect.height * vh;
      const scale = Math.min(canvas.width / sw, canvas.height / sh);
      const dw = sw * scale, dh = sh * scale;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(video, sx, sy, sw, sh, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh);
    };
    handle = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(handle);
  }, [video, doc, timeRef, selected, region, contacts]);

  const Tag = onClick ? "button" : "div";
  return (
    <Tag
      className="ls-peek"
      {...(onClick ? { type: "button" as const, onClick, "aria-pressed": !!pressed, "aria-label": copy.crop.showIn3d(copy.crop[region]) } : {})}
    >
      <canvas ref={canvasRef} width={420} height={420} style={mirrored ? { transform: "scaleX(-1)" } : undefined} />
      <span className="ls-peek-label">{copy.crop[region]}</span>
      <span className="ls-peek-cue" ref={cueRef} />
      {!live && <span className="ls-peek-off">{copy.crop.unavailable}</span>}
    </Tag>
  );
}

/** Per-sample foot contact for the selected dancer, computed once per dancer. */
export function useFootContacts(l: Lesson, on: boolean) {
  const { doc, selected } = l;
  return useMemo(
    () => (on && doc && selected >= 0 && doc.grounding.status === "grounded" ? doc.sample_times_s.map((_, i) => footContact(doc, selected, i)) : null),
    [on, doc, selected],
  );
}

/** The Hands or Feet panel: that region's close-ups (one per side when the lesson has them). */
export function CropPanel({ l, kind }: { l: Lesson; kind: "hands" | "feet" }) {
  const contacts = useFootContacts(l, kind === "feet");
  if (!l.doc || l.selected < 0) return null;
  const regions = cropRegions(l.doc, l.selected, l.mirrored).filter((r) => (kind === "hands" ? r.includes("hand") : !r.includes("hand")));
  return (
    <div className="ls-pane ls-crops" data-n={regions.length}>
      {!regions.length && <span className="ls-peek-off">No clear view in this clip</span>}
      {regions.map((r) => (
        <CropPeek key={r} l={l} region={r} contacts={contacts} />
      ))}
    </div>
  );
}

export function CreditLine({ l, className = "" }: { l: Lesson; className?: string }) {
  if (!l.credit) return null;
  const stop = (e: React.PointerEvent) => e.stopPropagation();
  const post = copy.postCredit(l.credit);
  const original = copy.credit(l.credit.host, l.credit.creator);
  return (
    <div className={`ls-credit ${className}`} onPointerDown={stop} onPointerUp={stop}>
      <a href={l.credit.url} target="_blank" rel="noopener noreferrer" title={original}>
        {original}
      </a>
      {post && <span className="ls-credit-post" title={copy.postCreditTitle(post)}>{post}</span>}
    </div>
  );
}
export function ClickTools({ l }: { l: Lesson }) {
  return (
    <div className="ls-group" role="group" aria-labelledby="ls-click-h">
      <span className="ls-group-label" id="ls-click-h">
        {copy.click.heading}
      </span>
      <div className="ls-group-row">
        <button type="button" className="ls-chip" aria-pressed={l.clickOn} onClick={() => l.setClickOn(!l.clickOn)}>
          {l.clickOn ? copy.click.on : copy.click.off}
        </button>
        {(["counts", "ands"] as const).map((m) => (
          <button key={m} type="button" className="ls-chip" aria-pressed={l.clickMode === m} onClick={() => (l.setClickMode(m), l.setClickOn(true))}>
            {copy.click[m]}
          </button>
        ))}
      </div>
      <label className="ls-vol">
        <span>{copy.click.volume}</span>
        <input type="range" min={0} max={1} step={0.05} value={l.clickVol} onChange={(e) => l.setClickVol(Number(e.target.value))} />
      </label>
      <label className="ls-vol">
          <span>{copy.click.music}</span>
          <input type="range" min={0} max={1} step={0.05} value={l.musicVol} onChange={(e) => l.setMusicVol(Number(e.target.value))} />
      </label>
      <span className="ls-hint">{l.countsFrom === "hand" ? copy.click.yours : copy.click.guess}</span>
      <label className="ls-vol">
        <span>{copy.click.timing(l.syncOffsetMs)}</span>
        <input type="range" min={SYNC_MIN_MS} max={SYNC_MAX_MS} step={10} value={l.syncOffsetMs} onChange={(e) => l.setSyncOffset(Number(e.target.value))} />
      </label>
      <span className="ls-hint">{copy.click.timingHint}</span>
      <SoundCheck l={l} />
    </div>
  );
}

/**
 * "Check sound timing": tap with a flash, then with a click (lib/metronome.ts
 * `soundTimingFrom`), and the Sound timing above is set from the difference. For the
 * delay the browser does not report (AirPods on an iPhone, most speakers); what it
 * does report is already allowed for (audioClock.ts ctxTimeAt).
 * ponytail: one value per device, not per output: no browser names the output
 * without a microphone permission. Key it by output if one ever does.
 */
function SoundCheck({ l }: { l: Lesson }) {
  const [phase, setPhase] = useState<"idle" | "flash" | "click" | "done" | "again">("idle");
  const dot = useRef<HTMLSpanElement>(null);
  const [result, setResult] = useState(0);
  const run = useRef<{ taps: number[]; stop: () => void } | null>(null);
  useEffect(() => () => run.current?.stop(), []);

  const start = () => {
    const a = unlockAudio();
    if (!a) return;
    const { ctx } = a;
    l.pause();
    const flash = { beats: [] as number[], taps: [] as number[] };
    const click = { beats: [] as number[], taps: [] as number[] };
    const oscs: OscillatorNode[] = [];
    let raf = 0;
    let timer = 0;
    const stop = () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      oscs.forEach((o) => o.disconnect());
      run.current = null;
    };
    run.current = { taps: flash.taps, stop };
    const t0 = performance.now() + 1000;
    setPhase("flash");
    // Lit straight on the element, not through React, and each beat taken as the frame
    // it was really lit on: a busy page (the 3D view) must not make the flash late
    // where the video's own frames are not.
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (flash.beats.length < CHECK_BEATS && now >= t0 + flash.beats.length * CHECK_GAP_MS - 8) flash.beats.push(now);
      const last = flash.beats[flash.beats.length - 1];
      dot.current?.classList.toggle("ls-on", last !== undefined && now - last < 120);
    };
    raf = requestAnimationFrame(frame);
    timer = window.setTimeout(() => {
      cancelAnimationFrame(raf);
      dot.current?.classList.remove("ls-on");
      const out = ctx.createGain();
      out.gain.value = 0.6;
      out.connect(ctx.destination);
      const first = ctx.currentTime + 1;
      for (let i = 0; i < CHECK_BEATS; i++) {
        const when = first + (i * CHECK_GAP_MS) / 1000;
        const osc = ctx.createOscillator();
        const env = ctx.createGain();
        osc.frequency.value = 1320;
        env.gain.setValueAtTime(0, when);
        env.gain.linearRampToValueAtTime(1, when + 0.002);
        env.gain.exponentialRampToValueAtTime(0.001, when + 0.045);
        osc.connect(env).connect(out);
        osc.start(when);
        osc.stop(when + 0.05);
        oscs.push(osc);
        click.beats.push(heardPerfMs(ctx, when));
      }
      run.current = { taps: click.taps, stop };
      setPhase("click");
      timer = window.setTimeout(() => {
        run.current = null;
        const ms = soundTimingFrom(flash, click);
        if (ms === null) return setPhase("again");
        l.setSyncOffset(ms);
        setResult(ms);
        setPhase("done");
      }, 1000 + CHECK_BEATS * CHECK_GAP_MS + 300);
    }, t0 - performance.now() + CHECK_BEATS * CHECK_GAP_MS + 300);
  };
  // The event's own time, not the handler's: the handler can run a frame late.
  const tap = (e: { timeStamp: number }) => run.current?.taps.push(e.timeStamp);

  if (phase === "flash" || phase === "click") {
    return (
      <div className="ls-check" role="group" aria-label={copy.click.check}>
        <span className="ls-hint" aria-live="polite">{phase === "flash" ? copy.click.checkFlash : copy.click.checkClick}</span>
        <div className="ls-group-row">
          <span ref={dot} className="ls-check-dot" aria-hidden="true" />
          <button
            type="button"
            className="ls-check-tap"
            onPointerDown={tap}
            onKeyDown={(e) => (e.key === " " || e.key === "Enter") && !e.repeat && (e.preventDefault(), tap(e))}
          >
            {copy.click.tap}
          </button>
          <button type="button" className="ls-chip" onClick={() => (run.current?.stop(), setPhase("idle"))}>
            {copy.click.skip}
          </button>
        </div>
      </div>
    );
  }
  return (
    <>
      {phase === "done" && <span className="ls-hint" aria-live="polite">{copy.click.checkDone(result)}</span>}
      {phase === "again" && <span className="ls-hint" aria-live="polite">{copy.click.checkAgain}</span>}
      <div className="ls-group-row">
        <button type="button" className="ls-chip" onClick={start}>
          {copy.click.check}
        </button>
      </div>
    </>
  );
}
