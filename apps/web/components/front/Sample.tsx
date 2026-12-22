"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, FlipVertical2, Pause, Play, Volume2, VolumeX } from "lucide-react";
import { LESSONS, SAMPLE_ID } from "../../lib/lessons";
import { frameSource, seekFrame } from "../../lib/video";
import { useHydrated } from "./useHydrated";

const COUNT = .6;
const beats = Array.from({length: 8}, (_, i) => i);

/** A single small, on-demand video. Load the full editor and 3D only when
 * someone opens the lesson. The authoring grid has a true count 1 at zero. */
export default function Sample() {
  const hydrated = useHydrated();
  const video = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [count, setCount] = useState(0);
  const [mirror, setMirror] = useState(false);
  const [muted, setMuted] = useState(false);
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState(false);
  const [started, setStarted] = useState(false);

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    const stop = () => v.pause();
    const hide = () => { if (document.hidden) stop(); };
    const observer = new IntersectionObserver(([entry]) => { if (!entry.isIntersecting) stop(); });
    observer.observe(v);
    document.addEventListener("visibilitychange", hide);
    document.addEventListener("cancel-demo", stop);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", hide);
      document.removeEventListener("cancel-demo", stop);
    };
  }, []);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = -1;
    function step() {
      const beat = Math.floor((video.current?.currentTime ?? 0) / COUNT) % 8;
      if (beat !== last) { setCount(beat); last = beat; }
      raf = requestAnimationFrame(step);
    }
    step();
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  function play() {
    const v = video.current;
    if (!v) return;
    if (!v.paused) { v.pause(); return; }
    setError(false);
    v.playbackRate = slow ? .5 : 1;
    void v.play().catch((e) => { if (e.name !== "AbortError") setError(true); });
  }
  function seek(i: number) {
    const v = video.current;
    if (!v) return;
    const target = (Math.min(2,Math.floor(v.currentTime/(COUNT*8))) * 8 + i)*COUNT;
    setCount(i);
    setStarted(true);
    // Safari may not have loaded metadata before this tap.
    if (v.readyState === 0) { v.preload = "auto"; v.load(); }
    seekFrame(v, target + .001);
  }
  const label = playing ? "Pause sample" : "Play sample";
  return <section className="home-example" aria-label="Try a sample">
    <div className="ex-stage" aria-busy={!hydrated}>
      {!hydrated && <span className="sr-only" role="status">Loading sample controls</span>}
      <button className="ex-screen" aria-label={label} onClick={play} disabled={!hydrated}>
        <video src={frameSource("/sample/side-to-side.mp4")} poster="/sample/side-to-side.webp" preload="none"
          playsInline loop ref={video} data-flip={mirror} muted={muted}
          onPlay={() => { setPlaying(true); setStarted(true); }} onPause={() => setPlaying(false)}/>
        {!started && <span className="ex-try"><Play size={15} fill="currentColor"/>Play sample</span>}
      </button>
      <div className="ex-options">
        <button onClick={() => setMirror(!mirror)} disabled={!hydrated} aria-label="Mirror sample" aria-pressed={mirror}
          title="Mirror sample"><FlipVertical2 size={19}/></button>
        <button aria-label="Mute sample" title="Mute sample" aria-pressed={muted} disabled={!hydrated} onClick={() => setMuted(!muted)}>
          {muted ? <VolumeX size={19}/> : <Volume2 size={19}/>}
        </button>
      </div>
      <div className="ex-beats">
        <button aria-label={label} onClick={play} disabled={!hydrated}>
          {playing ? <Pause size={18} fill="currentColor"/> : <Play size={18} fill="currentColor"/>}
        </button>
        {beats.map((i) => <button aria-label={"Preview count " + (i+1)} key={i} onClick={() => seek(i)} disabled={!hydrated}
          aria-current={i===count ? "step" : undefined}><span>{i+1}</span></button>)}
        <button aria-label={"Half speed, currently " + (slow ? "½×" : "1×")} aria-pressed={slow} title="Half speed" disabled={!hydrated}
          onClick={() => {
            if (video.current) video.current.playbackRate = slow ? 1 : .5;
            setSlow(!slow);
          }}>
          {slow ? "½×" : "1×"}
        </button>
      </div>
    </div>
    <Link className="ex-link" prefetch={false} href={"/lesson/"+SAMPLE_ID}>
      <span><b>{LESSONS[SAMPLE_ID].title}</b><small>24 counts · 100 bpm</small></span>
      <span>Try the lesson <ArrowUpRight size={19}/></span>
    </Link>
    {error && <p role="alert">Open the lesson to try the full player.</p>}
  </section>;
}
