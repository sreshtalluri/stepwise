"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ChevronsLeft, ChevronsRight, ExternalLink, Pause, Play, Repeat2, RotateCcw } from "lucide-react";
import { Lockup } from "./brand/Mark";
import { countAtTime, gridFromTaps, nudgeCountOne, setCountOne, startingStructure, tapOnOne, timeOfCount } from "../../../packages/navigation/src/core";
import { clock, strideTo } from "../lib/transport";
import { loopReadout } from "../lib/beatLoop";
import { useCountDrag } from "./lesson/useCountDrag";
import { load, save } from "../lib/structure";
import { tikTokPlayer } from "../lib/tikTokPlayer";
import "./embed.css";

type Player = {
  getDuration(): number; getCurrentTime(): number; getPlayerState(): number;
  getAvailablePlaybackRates?(): number[]; setPlaybackRate?(rate: number): void;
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

type Video = { id: string; provider: "YouTube" | "TikTok" };

export default function EmbedPractice(video: Video) {
  const [attempt, setAttempt] = useState(0);
  return <PracticeSession key={attempt} {...video} retry={() => setAttempt(n => n + 1)} />;
}

/** The public players expose playback state, with coarse seeking. All
 * practice controls sit outside the embed. No video or audio is extracted. */
function PracticeSession({ id, provider, retry }: Video & { retry(): void }) {
  const host = useRef<HTMLDivElement>(null);
  const player = useRef<Player | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(false);
  const [slow, setSlow] = useState(false);
  const [duration, setDuration] = useState(0);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rates, setRates] = useState([1]);
  const [rate, setRate] = useState(1);
  const [start, setStart] = useState<number | null>(null);
  const [end, setEnd] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const [tapPlayer, setTapPlayer] = useState(false);
  const [taps, setTaps] = useState<number[]>([]);
  const [structure, setGrid] = useState(() => startingStructure(180));
  const [authored, setAuthored] = useState(false);
  const { grid } = structure;
  const tiktok = provider === "TikTok";
  const key = (tiktok ? "tt-" : "yt-") + id;
  const loading = !ready || (tiktok && !duration);

  // Some blocked embeds return a blank frame with HTTP 200. Give the
  // learner a way out while still accepting a late start from the player.
  useEffect(() => {
    if (!loading || error) return;
    const timeout = window.setTimeout(() => setSlow(true), 12000);
    return () => window.clearTimeout(timeout);
  }, [loading, error]);

  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    let disposed = false;
    const iframe = document.createElement("iframe");
    iframe.title = provider + " video player";
    iframe.referrerPolicy = "strict-origin-when-cross-origin";
    iframe.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
    iframe.allowFullscreen = true;
    if (tiktok) {
      // TikTok may not initialise its player until the learner taps the
      // native play control. Absence of a ready message isn't an error.
      iframe.src = "https://www.tiktok.com/player/v1/" + id + "?autoplay=0&loop=0&controls=1&music_info=1";
      const controller = tikTokPlayer(iframe, {
        ready() { setReady(true); setTapPlayer(false); setError(false); },
        error(autoplay) {
          if (autoplay) {
            setError(false);
            setTapPlayer(true);
          } else {
            setError(true);
            setReady(false);
          }
        },
      });
      player.current = controller;
      parent.replaceChildren(iframe);
      return () => {
        controller.destroy();
        player.current = null;
        iframe.remove();
      };
    }
    iframe.src = "https://www.youtube-nocookie.com/embed/" + id +
      "?enablejsapi=1&playsinline=1&origin=" + encodeURIComponent(location.origin);
    parent.replaceChildren(iframe);
    const init = () => {
      if (disposed || !window.YT?.Player || player.current) return;
      player.current = new window.YT.Player(iframe, {
        events: {
          onReady({ target }) {
            if (disposed) return;
            setReady(true);
            setError(false);
            const d = target.getDuration();
            const supported = target.getAvailablePlaybackRates?.();
            if (supported?.length) setRates(supported);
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
      if (window.onYouTubeIframeAPIReady === init) delete window.onYouTubeIframeAPIReady;
      player.current?.destroy();
      player.current = null;
      iframe.remove();
    };
  }, [id, provider, tiktok]);

  useEffect(() => {
    if (!(duration > 0)) return;
    const saved = load(key, duration);
    setGrid(saved?.structure ?? startingStructure(duration));
    setAuthored(!!saved?.authored);
  }, [duration, key]);

  useEffect(() => {
    const controller = player.current;
    if (!ready || !controller) return;
    let lastWrap = -Infinity;
    const tick = () => {
      const state = controller.getPlayerState();
      const t = controller.getCurrentTime();
      const d = controller.getDuration();
      if (!duration && d > 0) {
        setDuration(d);
        const offered = controller.getAvailablePlaybackRates?.();
        if (offered?.length) setRates(offered);
      }
      setPlaying(state === 1);
      if (state === 1) setTapPlayer(false);
      if (start != null && end != null && (state === 0 || (state === 1 && t >= end)) && performance.now() - lastWrap > 350) {
        lastWrap = performance.now();
        controller.seekTo(start, true);
        controller.playVideo();
        // Don't briefly highlight the following eight as the loop wraps.
        // A tap on Previous here should move back a whole eight.
        setTime(start);
      } else {
        setTime(t);
      }
    };
    const timer = setInterval(tick, 50);
    return () => clearInterval(timer);
  }, [ready, start, end, duration]);

  function goTo(to: number) {
    const controller = player.current;
    if (!controller) return;
    if (start != null && end != null && (to < start || to >= end)) {
      setStart(null);
      setEnd(null);
    }
    setMessage("");
    controller.pauseVideo();
    controller.seekTo(to, true);
    setTime(to);
  }
  function jump(dir: number) {
    goTo(strideTo(grid, player.current?.getCurrentTime() ?? time, dir, duration));
  }
  function changeCounts(next: typeof structure) {
    setGrid(next);
    setAuthored(true);
    save(key, { structure: next, authored: true });
  }
  function tap() {
    const controller = player.current;
    if (!controller) return;
    if (!playing) { controller.playVideo(); setTaps([]); return; }
    const t = controller.getCurrentTime();
    const gap = t - (taps.at(-1) ?? -Infinity);
    if (gap >= 0 && gap < .18) return;
    const next = gap > 2 || gap < 0 ? [t] : [...taps, t];
    setTaps(next);
    if (next.length < 3) return;
    const result = gridFromTaps(structure, next, duration);
    if (result) changeCounts(result);
  }
  function repeat(a: number, b: number) {
    setStart(a);
    setEnd(b);
    setMessage("");
    setTaps([]);
    setTime(a);
    player.current?.seekTo(a, true);
    player.current?.playVideo();
  }
  function mark() {
    const t = player.current?.getCurrentTime() ?? time;
    if (start == null || end != null) {
      setStart(end != null ? null : t);
      setEnd(null);
      setMessage("");
      return;
    }
    if (t - start < .5) {
      setMessage("Choose an end at least half a second after A.");
      return;
    }
    repeat(start, t);
  }
  const c = Math.floor(countAtTime(grid, time) + 1e-6);
  const { first: one, preview, handlers } = useCountDrag(c, span => {
    const a = Math.max(0, timeOfCount(grid, span.startCount));
    const b = Math.min(duration, timeOfCount(grid, span.endCount + 1));
    if (b - a >= .5) repeat(a, b);
    else setMessage("Drag across at least half a second of music.");
  });
  // The clip may start or end partway through an eight.
  const first = Math.max(0, timeOfCount(grid, one));
  const following = Math.min(duration, timeOfCount(grid, one + 8));
  const waiting = tiktok && (loading || tapPlayer);
  return <main className="fd watch-practice" data-provider={provider}>
    <nav className="fd-nav"><Lockup/><div className="fd-nav-r"><Link href="/upload">Add a video</Link></div></nav>
    <section>
      <div className="watch-heading"><h1>Practice with {provider}</h1>
        <a href={(tiktok ? "https://www.tiktok.com/share/video/" : "https://www.youtube.com/watch?v=") + id}
          target="_blank" rel="noopener noreferrer">{provider} <ExternalLink size={16}/></a>
      </div>
      <div className="watch-frame" ref={host}/>
      <div className="watch-panel">
      {(error || (slow && loading)) && <div className="watch-start" role={error ? "alert" : "status"}>
        {error ? `The ${provider} player isn’t available for this video here.` :
          tiktok ? "Tap play in TikTok. If the video is blank, retry or use a file." : "YouTube is taking a while to load."}
        <div><button onClick={retry}><RotateCcw size={16}/>Retry player</button>
          <Link href="/upload">Choose another link or a file</Link></div>
      </div>}
      {!error && <>
        {waiting && !(slow && loading) && <p className="watch-start" role="status">Tap play in the TikTok video first to start practicing.</p>}
        <fieldset disabled={!ready || waiting}>
          <div className="watch-count" role="group" aria-label="Tap a beat or drag to loop counts">
            {Array.from({length:8},(_,i) => {
              const n = one + i, t = timeOfCount(grid,n);
              const selected = preview ? n >= preview.startCount && n <= preview.endCount :
                start != null && end != null && t >= start - 1e-5 && t < end - 1e-5;
              return <button key={n} disabled={!duration || t < 0 || t >= duration}
                data-loop={selected} aria-current={c===n ? "true" : undefined}
                {...handlers(n, () => goTo(t))}>{i+1}</button>;
            })}
          </div>
          <div className="watch-row">
            <button aria-label="Previous beat" disabled={!duration} onClick={() => jump(-1)}><ArrowLeft size={19}/></button>
            <button className="watch-play" onClick={() => playing ? player.current?.pauseVideo() : player.current?.playVideo()}>
              {playing ? <Pause size={17}/> : <Play size={17}/>}{playing ? "Pause" : "Play"}
            </button>
            <button aria-label="Next beat" disabled={!duration} onClick={() => jump(1)}><ArrowRight size={19}/></button>
            {!tiktok && <select value={rate} aria-label="YouTube speed" onChange={(e) => player.current?.setPlaybackRate?.(Number(e.target.value))}>
              {rates.map((r) => <option key={r} value={r}>{r}×</option>)}
            </select>}
            <button disabled={!duration} onClick={mark} aria-pressed={end != null}>
              <Repeat2 size={17}/>{start == null ? "Set A" : end == null ? "Set B" : "Clear loop"}
            </button>
          </div>
          {start!=null && <p>{end != null && <b>{loopReadout(grid,[start,end],duration).text} · </b>}
            {clock(start,true)} – {end!=null ? clock(end,true) : "Seek to the end of your loop and set B."}</p>}
          {message && <p role="status">{message}</p>}
          <div className="watch-row">
            <span>{authored ? Math.round(60/grid.secondsPerCount)+" BPM" : "Set tempo"}</span>
            <button disabled={playing && !duration} onClick={tap}>{!playing ? "Play to tap" : "Tap beat"} {taps.length || ""}</button>
            <button disabled={!duration} onClick={() => {
              const t = player.current?.getCurrentTime() ?? time;
              changeCounts(playing ? tapOnOne(structure, t, duration) : setCountOne(structure, t, duration));
              setTaps([]);
            }}>{playing ? "Tap on 1" : "Set 1 here"}</button>
            <button aria-label="Reset taps" onClick={()=>setTaps([])}><RotateCcw size={16}/></button>
          </div>
          {authored && <div className="watch-row watch-eights">
            <button aria-label="Previous eight" disabled={first <= .001}
              onClick={() => goTo(Math.max(0, timeOfCount(grid, one - 8)))}><ChevronsLeft size={18}/></button>
            <button disabled={following - first < .5} onClick={() => repeat(first, following)}>Loop this 8</button>
            <button aria-label="Next eight" disabled={following >= duration - .001}
              onClick={() => goTo(following)}><ChevronsRight size={18}/></button>
            <button onClick={() => {
              changeCounts(nudgeCountOne(structure, 4, duration));
              setTaps([]);
            }}>Swap 1 and 5</button>
          </div>}
        </fieldset>
        <p>{authored ? "Drag across counts to loop them. Tap on 1 as you play, or pause on a beat to set 1 there." :
          "Tap at least three beats, starting on 1. Counts start at 120 BPM until you set them."}
          {tiktok ? " Loops and jumps are approximate. For slow motion, use a video file." :
            " Loop timing and speeds depend on the YouTube player."}</p>
      </>}
      <p>For automatic counts, dancer selection and 3D, <Link href="/upload">make a full lesson</Link> from a file you can share.</p>
      </div>
    </section>
  </main>;
}
