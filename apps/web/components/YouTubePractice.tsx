"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ExternalLink, Pause, Play, Repeat2, RotateCcw } from "lucide-react";
import { Lockup } from "./brand/Mark";
import { countAtTime, countLabel, gridFromTaps, startingStructure, tapOnOne, timeOfCount } from "../../../packages/navigation/src/core";
import { clock, strideTo } from "../lib/transport";
import { load, save } from "../lib/structure";
import "./youtube.css";

type Player = {
  getDuration(): number; getCurrentTime(): number; getPlayerState(): number;
  getAvailablePlaybackRates(): number[]; setPlaybackRate(rate: number): void; getPlaybackRate(): number;
  pauseVideo(): void; playVideo(): void; seekTo(time: number, seek: boolean): void;
  destroy(): void;
};
type Controller = new (video: HTMLIFrameElement, options: {
  events: {
    onReady: (e: { target: Player }) => void;
    onError: () => void;
    onPlaybackRateChange: (e: { data: number }) => void;
  };
}) => Player;

declare global {
  interface Window { YT?: { Player: Controller }; onYouTubeIframeAPIReady?: () => void }
}

/** The official embed offers coarse seeking and a video-specific rate list.
 * It never exposes frames or audio samples to the motion pipeline. All
 * Stepwise controls sit outside the embed and use the public Player API. */
export default function YouTubePractice({ id }: { id: string }) {
  const host = useRef<HTMLDivElement>(null);
  const player = useRef<Player | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(false);
  const [duration, setDuration] = useState(0);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rates, setRates] = useState([1]);
  const [rate, setRate] = useState(1);
  const [start, setStart] = useState<number | null>(null);
  const [end, setEnd] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const [taps,setTaps] = useState<number[]>([]);
  const [structure, setGrid] = useState(() => startingStructure(180));
  const [authored, setAuthored] = useState(false);
  const { grid } = structure;
  const key = "yt-" + id;

  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    let disposed = false;
    const iframe = document.createElement("iframe");
    iframe.src = "https://www.youtube-nocookie.com/embed/" + id +
      "?enablejsapi=1&playsinline=1&origin=" + encodeURIComponent(location.origin);
    iframe.title = "YouTube video player";
    iframe.referrerPolicy = "strict-origin-when-cross-origin";
    iframe.allow = "accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture; fullscreen";
    iframe.allowFullscreen = true;
    parent.replaceChildren(iframe);
    const timeout = setTimeout(() => setError(true), 18000);
    const init = () => {
      if (disposed || !window.YT?.Player || player.current) return;
      player.current = new window.YT.Player(iframe, {
        events: {
          onReady({ target }) {
            if (disposed) return;
            clearTimeout(timeout);
            setReady(true);
            setError(false);
            const d = target.getDuration();
            const supported = target.getAvailablePlaybackRates();
            if (supported.length) setRates(supported);
            if (d > 0) setDuration(d);
          },
          onError() { if (!disposed) { setError(true); setReady(false); } },
          onPlaybackRateChange(e) { if (!disposed) setRate(e.data); },
        },
      });
    };
    if (window.YT?.Player) init();
    else {
      window.onYouTubeIframeAPIReady = init;
      if (!document.getElementById("yt-player-api")) {
        const script = document.createElement("script");
        script.id = "yt-player-api";
        script.src = "https://www.youtube.com/iframe_api";
        script.async = true;
        script.onerror = () => { script.remove(); if (!disposed) setError(true); };
        document.head.appendChild(script);
      }
    }
    return () => {
      disposed = true;
      clearTimeout(timeout);
      if (window.onYouTubeIframeAPIReady === init) delete window.onYouTubeIframeAPIReady;
      player.current?.destroy();
      player.current = null;
      iframe.remove();
    };
  }, [id]);

  useEffect(() => {
    if (!(duration > 0)) return;
    const saved = load(key, duration);
    setGrid(saved?.structure ?? startingStructure(duration));
    setAuthored(!!saved?.authored);
  }, [duration, key]);

  useEffect(() => {
    const yt = player.current;
    if (!ready || !yt) return;
    let lastWrap = -Infinity;
    const tick = () => {
      const state = yt.getPlayerState();
      const t = yt.getCurrentTime();
      const d = yt.getDuration();
      if (!duration && d > 0) {
        setDuration(d);
        const offered = yt.getAvailablePlaybackRates();
        if (offered.length) setRates(offered);
      }
      setTime(t);
      setPlaying(state === 1);
      if (start != null && end != null && (state === 0 || (state === 1 && t >= end)) && performance.now() - lastWrap > 350) {
        lastWrap = performance.now();
        yt.seekTo(start,true);
        yt.playVideo();
      }
    };
    const timer = setInterval(tick, 50);
    return () => clearInterval(timer);
  },[ready,start,end,duration]);

  function jump(dir: number) {
    const yt = player.current;
    if (!yt) return;
    const to = strideTo(grid,yt.getCurrentTime(),dir,duration);
    if (start != null && end != null && (to < start || to >= end)) { setStart(null);setEnd(null); }
    yt.pauseVideo(); yt.seekTo(to,true);
  }
  function tap() {
    const yt = player.current;
    if (!yt) return;
    if (!playing) { yt.playVideo(); setTaps([]); return; }
    const t = yt.getCurrentTime();
    const gap = t - (taps.at(-1) ?? -Infinity);
    if (gap >= 0 && gap < .18) return;
    const next = gap > 2 || gap < 0 ? [t] : [...taps,t];
    setTaps(next);
    if (next.length < 3) return;
    const result = gridFromTaps(structure,next,duration);
    if (result) { setGrid(result); setAuthored(true); save(key,{ structure:result,authored:true }); }
  }
  const mark = () => {
    const t = player.current?.getCurrentTime() ?? time;
    if (start == null || end != null) { setStart(end != null ? null : t); setEnd(null); setMessage(""); return; }
    if (t-start < .5) { setMessage("Choose an end at least half a second after A."); return; }
    setEnd(t); setMessage(""); player.current?.seekTo(start,true); player.current?.playVideo();
  };
  const c = Math.floor(countAtTime(grid,time));
  const one = c - countLabel(Math.max(1,c))+1;
  return <main className="fd yt-practice">
    <nav className="fd-nav"><Lockup/><div className="fd-nav-r"><Link href="/upload">Add a video</Link></div></nav>
    <section>
      <div className="yt-heading"><h1>Practice with YouTube</h1>
        <a href={"https://www.youtube.com/watch?v="+id} target="_blank" rel="noopener noreferrer">YouTube <ExternalLink size={16}/></a>
      </div>
      <div className="yt-frame" ref={host}/>
      {error ? <p role="alert">The YouTube player isn’t available for this video here. <Link href="/upload">Choose another link or a file.</Link></p> :
        <fieldset disabled={!ready}>
          <div className="yt-count" aria-label="Beat numbers">
            {Array.from({length:8},(_,i) => <button key={i} disabled={!duration || timeOfCount(grid,one+i)<0 || timeOfCount(grid,one+i)>=duration}
              aria-current={c===one+i ? "true" : undefined} onClick={()=>{player.current?.pauseVideo();player.current?.seekTo(timeOfCount(grid,one+i),true);}}>{i+1}</button>)}
          </div>
          <div className="yt-row">
            <button aria-label="Previous beat" onClick={() => jump(-1)}><ArrowLeft size={19}/></button>
            <button className="yt-play" onClick={() => playing ? player.current?.pauseVideo() : player.current?.playVideo()}>
              {playing ? <Pause size={17}/> : <Play size={17}/>}{playing ? "Pause" : "Play"}
            </button>
            <button aria-label="Next beat" onClick={() => jump(1)}><ArrowRight size={19}/></button>
            <select value={rate} aria-label="YouTube speed" onChange={(e) => player.current?.setPlaybackRate(Number(e.target.value))}>
              {rates.map((r) => <option key={r} value={r}>{r}×</option>)}
            </select>
            <button onClick={mark} aria-pressed={end!=null}><Repeat2 size={17}/>{start==null ? "Set A" : end==null ? "Set B" : "Clear loop"}</button>
          </div>
          {start!=null && <p>{clock(start,true)} – {end!=null ? clock(end,true) : "Seek to the end of your loop and set B."}</p>}
          {message && <p role="status">{message}</p>}
          <div className="yt-row">
            <span>{authored ? Math.round(60/grid.secondsPerCount)+" BPM" : "Set tempo"}</span>
            <button onClick={tap}>{!playing ? "Play to tap" : "Tap beat"} {taps.length||""}</button>
            <button onClick={() => {
              const next = tapOnOne(structure,player.current?.getCurrentTime() ?? time,duration);
              setGrid(next);setAuthored(true);save(key,{structure:next,authored:true});
            }}>Tap on 1</button>
            <button aria-label="Reset taps" onClick={()=>setTaps([])}><RotateCcw size={16}/></button>
          </div>
        </fieldset>}
      <p>Play and tap at least three beats, starting on 1. Counts start at 120 BPM until you set them. Loop timing and speeds depend on the YouTube player.</p>
      <p>For automatic counts, dancer selection and 3D, <Link href="/upload">make a full lesson</Link> from a file you can share.</p>
    </section>
  </main>;
}
