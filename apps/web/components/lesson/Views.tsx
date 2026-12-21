import { useEffect, useMemo, useRef, useState } from "react";
import { Box, Check, Clapperboard, FlipVertical2, Hand, Layers, Rotate3D, Footprints, PersonStanding, Users, Scan, ZoomOut } from "lucide-react";
import SkeletonOverlay from "../SkeletonOverlay";
import type { Lesson, PanelId } from "../LessonViewer";
import { firstWellObserved, markerPoint, pickerBox, sideWord } from "../../lib/dancers";
import { boundsAt, portraits } from "../../lib/performers";
import { lateMovementJump } from "../../lib/practicePlan";
import { containFit, sampleIndexAt, type Rect } from "../../lib/motion";
import { tileGrid } from "../../lib/tiles";
import { clock } from "../../lib/transport";
import { detectionIndex } from "../../lib/flow";
import { AnglePane, CropPanel, MainStage } from "./pieces";
import { useFrameGrabs } from "./hooks";
import { LargeCount } from "./Timeline";

const names: Record<PanelId, string> = {
  video: "Video", overlay: "Overlay", front: "Front", back: "Back", side: "Side", top: "Above", hands: "Hands", feet: "Feet",
};
const views: PanelId[] = ["video","back","front","side","top","overlay","hands","feet"];
const icons = { video: Clapperboard, back: Rotate3D, front: PersonStanding, side: Box, top: Box, overlay: Layers, hands: Hand, feet: Footprints };

export function ViewTools({ l, close, dancers, missing, pinpoint, togglePin }: {
  l: Lesson; close: () => void; dancers: () => void; missing: () => void; pinpoint: boolean; togglePin: () => void;
}) {
  const lead = l.cast.routines.find((r) => r.members.includes(l.trackId ?? -1))?.lead;
  const substitute = lead != null && !l.canMesh && l.doc?.persons.some((p) => p.track_id === lead);
  return <div className="st-fields">
    {l.multi && <button className="st-soft" onClick={dancers}><Users size={18}/> Choose a dancer</button>}
    {!l.multi && l.recoverDancer && <button className="st-soft" onClick={missing}><Users size={18}/> Someone missing?</button>}
    <div className="st-row">
      <button className="st-soft" aria-pressed={l.mirrored} onClick={() => l.setMirrored(!l.mirrored)}><FlipVertical2 size={18}/> Mirror</button>
      {l.multi && <button className="st-soft" aria-pressed={pinpoint} onClick={togglePin}>Mark dancer</button>}
    </div>
    {l.detections?.dancers.length ? <button className="st-soft" aria-pressed={l.trace} onClick={() => {
      l.setTrace(!l.trace);
      if (!l.trace) l.recoverVideo();
    }}>Show motion on video</button> : null}
    {l.canMesh ? <>
      <div>
        <h3>Compare views</h3>
        <p>Choose up to {l.maxPanels} views. Drag a 3D view to turn it. Double tap to reset.</p>
      </div>
      <div className="st-view-grid">
        {views.map((id) => {
          const Icon = icons[id];
          return <button className="st-soft" key={id} onClick={() => l.toggleView(id)} aria-pressed={l.panels.includes(id)}>
            <Icon size={21}/>{names[id]}
          </button>;
        })}
      </div>
      {l.bumped && <p role="status">{names[l.bumped]} closed to make room.</p>}
      <div className="st-row">
        <button className="st-soft" aria-pressed={l.follow} onClick={() => l.setFollow(!l.follow)}>Follow in 3D</button>
        {(l.doc?.persons.length ?? 0) > 1 &&
          <button className="st-soft" aria-pressed={l.showEveryone} onClick={() => l.setShowEveryone(!l.showEveryone)}>Show other models</button>}
      </div>
      <p>3D angles are estimates. Check the video for hands, foot contact and any movement hidden from the camera.</p>
      <button className="st-action" onClick={close}>Show {l.panels.map((p) => names[p]).join(" + ")}</button>
    </> : substitute ? <>
      <p>This dancer shares a routine with another performer. The 3D view follows the clearest dancer in each group.</p>
      <button className="st-action" onClick={() => { l.chooseDancer(lead); close(); }}>Switch to the 3D dancer</button>
    </> : <p>{l.local ? "On-device practice includes video and mirror. Create a cloud lesson to estimate 3D." :
      l.doc ? "Video and mirror are available for this dancer." : "You can practice in video while we look for a clear 3D view."}</p>}
  </div>;
}

/** Request one portrait per performer. One off-screen decoder seeks through
 * the best moments, independently of the lesson playhead. */
export function Dancers({ l, close, missing }: { l: Lesson; close: () => void; missing: () => void }) {
  const { doc, detections, cast, mirrored } = l;
  const requests = useMemo(() => {
    const byId = detections ? portraits(detections) : null;
    return cast.ids.map((id) => {
      const b = byId?.get(id);
      if (b) {
        const box: Rect = { x: b.x - b.width * .13, y: b.y - b.height * .19, width: b.width * 1.26, height: b.height * 1.28 };
        return { t: b.time, box };
      }
      const i = doc?.persons.findIndex((p) => p.track_id === id) ?? -1;
      if (!doc || i < 0) return { t: 0, box: null };
      const k = firstWellObserved(doc, i);
      return { t: doc.sample_times_s[k] ?? 0, box: pickerBox(doc, i, k, detections) };
    });
  }, [doc, detections, cast]);
  const jumps = useMemo(() => new Map(detections?.dancers.map((d) =>
    [d.id, lateMovementJump(detections, d.id)])), [detections]);
  const shots = useFrameGrabs(l.videoUrl, requests, true);
  const same = cast.routines.length === 1;
  const card = (id: number) => {
    const i = cast.ids.indexOf(id);
    const image = shots[i];
    const { box, t } = requests[i];
    const place = sideWord(box && mirrored ? { ...box, x: 1-box.x-box.width } : box);
    const has = doc?.persons.some((p) => p.track_id === id);
    const jump = jumps.get(id);
    const jumpLabel = jump != null ? `Jump to move · ${clock(Math.round(jump))}` : "";
    return <div className="st-person-option" key={id}>
      <button className="st-person" aria-pressed={l.trackId === id}
        onClick={() => { l.chooseDancer(id); close(); }}>
        <span className="st-shot">
          {image ? <img src={image} alt="" style={{transform: mirrored ? "scaleX(-1)" : undefined}}/> :
            image === null ? <PersonStanding aria-hidden="true"/> : "Loading…"}
          {l.trackId === id && <i><Check size={15}/></i>}
        </span>
        <span><b>Dancer {i + 1}</b><small>{place && place + " · "}{clock(t, true)}</small>
          <small>{has ? "Video + 3D" : "Video"}</small></span>
      </button>
      {jump != null && jump < l.endS && <button className="st-soft st-person-jump"
        aria-label={`${jumpLabel} for Dancer ${i + 1}`}
        onClick={() => { l.pause(); l.chooseDancer(id); l.jump(jump); close(); }}>
        {jumpLabel}
      </button>}
    </div>;
  };
  return <div className="st-fields">
    <p>{same ? "These dancers appear to share one routine. We selected the clearest angle. Pick another dancer to follow their steps." :
      "We found different movements. Choose whose steps to practice. You can switch any time."}</p>
    {cast.routines.map((r, i) => <section key={r.lead}>
      <h3>{same ? "Shared routine" : "Routine " + (i+1)}</h3>
      <div className="st-people">{r.members.map(card)}</div>
    </section>)}
    <button className="st-soft" onClick={() => { if (l.trackId != null) l.chooseDancer(l.trackId); close(); }}>Keep current dancer</button>
    {l.recoverDancer && <button className="st-soft" onClick={missing}>Someone missing?</button>}
  </div>;
}

function Marker({ l }: { l: Lesson }) {
  const el = useRef<HTMLSpanElement>(null);
  const { doc, detections, trackId, selected, mirrored, timeRef, aspect } = l;
  useEffect(() => {
    const pin = el.current;
    const host = pin?.parentElement;
    if (!pin || !host) return;
    const dancer = detections?.dancers.find((d) => d.id === trackId);
    let frame = 0;
    let last = -1;
    function draw() {
      frame = requestAnimationFrame(draw);
      if (!pin || !host) return;
      const t = timeRef.current;
      if (t === last) return;
      last = t;
      const d = dancer && detections ? boundsAt(dancer.points[detectionIndex(detections, t)], t) : null;
      const p = d ? { x: d.x + d.width/2, y: d.y - .07 } :
        doc && selected >= 0 ? markerPoint(doc, selected, sampleIndexAt(doc.sample_times_s,t)) : null;
      pin.hidden = !p;
      if (!p) return;
      const fit = containFit(aspect, host.clientWidth, host.clientHeight);
      pin.style.left = (50 + ((mirrored ? 1-p.x : p.x) - .5) * fit.x * 100) + "%";
      pin.style.top = "max(25px," + (50 + (p.y - .5) * fit.y * 100) + "%)";
    }
    const observer = new ResizeObserver(() => { last = -1; });
    observer.observe(host);
    draw();
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [doc, detections, trackId, selected, mirrored, timeRef, aspect]);
  return <span ref={el} className="st-pin" aria-hidden="true" hidden>{l.cast.ids.indexOf(trackId ?? -1) + 1}</span>;
}

export function Stage({ l, pinpoint, big, play, move, countIn }: {
  l: Lesson; pinpoint: boolean; big: boolean; play: () => void; move: (dir: number) => void; countIn: number | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 600, h: 480 });
  const [slower, setSlower] = useState(false);
  const [focus, setFocus] = useState(false);
  const canFocus = l.multi && l.detections?.dancers.some((d) => d.id === l.trackId);
  const gesture = useRef<{ x: number; y: number; hold: number; slow: boolean } | null>(null);
  useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(([entry]) => setSize({ w: entry.contentRect.width, h: entry.contentRect.height }));
    observer.observe(ref.current);
    return () => { observer.disconnect(); clearTimeout(gesture.current?.hold); };
  }, []);
  const camera = l.panels.find((p) => p === "video" || p === "overlay");
  const layout = tileGrid(l.panels.map((p) => p === "overlay" || p === "video" ? l.aspect :
    p === "hands" || p === "feet" ? 1 : .75), size.w, size.h, 3);
  function tile(i: number) {
    const [c, r, cs, rs] = layout.areas[i];
    return { gridColumn: c + " / span " + cs, gridRow: r + " / span " + rs };
  }
  function cancel() {
    clearTimeout(gesture.current?.hold);
    gesture.current = null;
    l.setHoldSlow(false);
    setSlower(false);
  }
  return <section className="st-stage" aria-label="Dance video" ref={ref}
    style={{ gridTemplateColumns: layout.cols.map((w) => w + "fr").join(" "), gridTemplateRows: layout.rows.map((h) => h + "fr").join(" ") }}>
    <div className={"st-video-tile" + (camera ? "" : " ls-offstage")} style={camera ? tile(0) : {}}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (e.button || !e.isPrimary || (e.target as HTMLElement).closest("button, a")) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        gesture.current = { x: e.clientX, y: e.clientY, slow: false, hold: window.setTimeout(() => {
          if (!gesture.current || !l.playing) return;
          gesture.current.slow = true;
          setSlower(true);
          l.setHoldSlow(true);
        }, 340) };
      }}
      onPointerMove={(e) => {
        const g = gesture.current;
        if (g && Math.abs(e.clientY - g.y) > 12) clearTimeout(g.hold);
      }}
      onPointerCancel={cancel} onLostPointerCapture={cancel}
      onPointerUp={(e) => {
        const g = gesture.current;
        cancel();
        if (!g || g.slow) return;
        const dy = e.clientY - g.y;
        if (Math.abs(dy) > 42) move(dy < 0 ? 1 : -1);
        else if (Math.abs(dy) < 16 && Math.abs(e.clientX-g.x) < 16) play();
      }}>
      <MainStage l={l} view={camera ?? "video"} hidden={!camera} focus={!!canFocus && focus}>
        {camera === "video" && l.trace && l.detections &&
          <SkeletonOverlay det={l.detections} video={l.video} trackId={l.trackId} mirrored={l.mirrored}/>}
        {camera && pinpoint && l.multi && <Marker l={l}/>}
      </MainStage>
      {camera && canFocus && <button className="st-focus" onClick={() => setFocus(!focus)}
        aria-label={focus ? "Full frame" : "Focus on dancer " + (l.cast.ids.indexOf(l.trackId!) + 1)}>
        {focus ? <ZoomOut size={17}/> : <Scan size={17}/>}<span>{focus ? "Full frame" : "Focus"}</span>
      </button>}
    </div>
    {l.panels.map((id, i) => id === "video" || id === "overlay" ? null :
      <div key={id} className="st-tile" style={tile(i)}>
        {id === "hands" || id === "feet" ? <CropPanel l={l} kind={id}/> : <AnglePane l={l} angle={id}/>}
      </div>)}
    {big && <LargeCount l={l}/>}
    {slower && <span className="st-slow">Half speed</span>}
    {countIn != null && <button className="st-count-in" onClick={play} aria-label="Cancel count-in"><strong>{countIn}</strong><span>Tap to cancel</span></button>}
    {l.error && <div className="ls-unavailable" role="alert"><span>{l.error}</span>
      <button onClick={() => { l.setError(""); l.video?.load(); }}>Reload video</button></div>}
  </section>;
}
