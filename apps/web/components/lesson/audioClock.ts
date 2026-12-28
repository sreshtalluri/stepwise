"use client";

import { alignSong } from "../../lib/localLesson";
import { localAacTiming, sameAacTimeline } from "../../lib/aacTiming";

import { useEffect, useRef } from "react";
import {
  aroundLoop, loopFor, mediaAt, nextSeekLatency, playStart, SEEK_LATENCY_START_S, steadyOffset, untilWrap, wrapsAt,
  type Loop, type TimeMap,
} from "../../lib/clockMap";

/**
 * One audio clock for the lesson: the music and the click both play through the
 * page's AudioContext, so whatever the device adds after it (speaker buffering,
 * Bluetooth, Safari's own path) delays both equally and they cannot drift apart.
 * Music vs click needs no per-device calibration. Before this, the music came out of the `<video>` and
 * the click out of Web Audio, two paths whose offset depended on the device:
 * +170 ms on a MacBook, −102 ms on an iPhone (/dev/click-probe, 2026-10-22).
 *
 * The music is the lesson video's own audio, decoded once, played through Signalsmith
 * Stretch (MIT, WASM in an AudioWorklet, public/vendor/) so slower speeds keep their pitch. The
 * `<video>` stays the transport every control already drives (play, pause, seek, loop
 * wraps): this follows its events, and the video plays muted, nudged back onto the
 * audio clock whenever it drifts. Routing the `<video>` itself into Web Audio
 * (createMediaElementSource, #64) is NOT an option: on an iPhone it went choppy at any
 * speed but 1× and could not be undone (#66).
 *
 * The loop is the music's too. The stretcher folds the loop's end onto its start
 * with no gap, on the count, at any speed, so a looped eight keeps time pass after
 * pass; before, each wrap waited for a video frame past the end and then for a video
 * seek, which is a different length on every phone. The clock knows when each wrap
 * comes, so the click is booked across it and the picture is sent to the loop's start
 * one seek early (how long a seek takes is measured as they happen), to land with it.
 *
 * `offsetMs` is the learner's own nudge for sound that reaches them later than the
 * browser says (ctxTimeAt): wireless headphones and speakers whose delay is not
 * reported, set by ear or by the tap-along check (ClickTools). It moves
 * the picture and the mesh against the sound; the click needs none (same path).
 *
 * Anything that fails (no Web Audio, decode refused, context not unlocked yet) leaves
 * the video playing its own sound, exactly as before.
 */

export interface AudioClock {
  ctx: AudioContext;
  /** Save the exact requested frame before the browser advances it. */
  preparePlay(video: HTMLVideoElement): void;
  /** play() has been requested but the browser has yet to deliver play. */
  readonly starting: boolean;
  /** Music is coming from here right now (else the video's own sound is). */
  engaged: boolean;
  /** Don't click or show an earlier count while rendering a fresh play. */
  audibleFrom: number;
  rate: number;
  /** Media seconds the music plays at context time `at`. Valid while engaged. */
  mediaAt(at: number): number;
  /** Media seconds the learner hears at `perfMs` (performance.now() clock). */
  heardAt(perfMs: number): number;
  /** The loop the music is running, [start, end) in media seconds. */
  loop: Loop | null;
}

/** What the clock last measured, for the `?sync=1` readout (SyncReadout.tsx). */
export const syncStats = {
  engaged: false,
  webkit: false,
  rate: 1,
  /** Picture minus music, ms: + is the picture ahead of the sound. */
  pictureMs: NaN,
  /** How long a video seek takes here, ms (learned). */
  seekMs: SEEK_LATENCY_START_S * 1000,
  wraps: 0,
  /** Picture minus music on the first frame after the last loop wrap, ms. */
  landedMs: NaN,
  offsetMs: 0,
  outputLatencyMs: NaN,
  baseLatencyMs: NaN,
  /** The browser reports when a sample reaches the speaker (else the context's own time). */
  outputTimestamp: false,
  /** Where the audio clock has got to: off, loading, waiting for a tap, starting, ready, failed: why. */
  stage: "off",
  /** Where the music was decoded from: the lesson's own audio file, or the video. */
  source: "",
  ctx: "",
  shiftMs: 0,
  /** The output latency the browser left out of its timestamp, and so added here, ms. */
  addedMs: 0,
  /** The overlay mesh's lead over the last video frame (NaN: the frame itself), and how
   * late frame callbacks run after the frame's display time, ms (hooks.ts). */
  meshLeadMs: NaN,
  frameLateMs: 0,
};

/**
 * `?audioShift=<ms>`: the decoded song sits this many ms LATE in its buffer
 * (negative: early). WebKit does not put HE-AAC where the `<video>` element does.
 * The owner's TikTok lesson of 2026-11-12 (HE-AACv2, an edit list skipping 7106
 * samples of encoder delay), each decode against ffmpeg's (= the video timeline):
 *
 *   Chromium decodeAudioData                0.0 ms
 *   WebKit 27.2 decodeAudioData (macOS)  -117.6 ms: the music 118 ms EARLY, so the
 *                                        click and the counts sound late against it
 *   the same audio as AAC-LC, WebKit        0.0 ms
 *
 * -117.6 ms is 5186 samples, the amount Apple's decoder trims by itself: WebKit
 * skips the edit list's delay and then its own. (afconvert trims only its own and
 * comes out +43.5 ms, which was first taken for Safari's answer; on the owner's
 * iPhone `?audioShift=44` made it worse.) Not measured on iOS itself.
 *
 * The fix is the lesson's own AAC-LC audio file (decode's first URL). This knob
 * is for checking a lesson that has none: `?audioShift=-118` on that one.
 */
function audioShiftS(): number {
  const v = Number(new URLSearchParams(window.location.search).get("audioShift"));
  return Number.isFinite(v) ? v / 1000 : 0;
}

/** Fired on `clockEvents` whenever the time mapping changes (start, stop, seek, rate). */
export const clockEvents = typeof window === "undefined" ? null : new EventTarget();
/** The current lesson's clock, or null. One lesson plays at a time. */
export const clockRef: { current: AudioClock | null } = { current: null };

let shared: AudioContext | null = null;
/** The page's one AudioContext, made on first use; suspended until a tap resumes it. */
export function audioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!shared) {
    const Ctx = window.AudioContext ?? (window as any).webkitAudioContext;
    if (!Ctx) return null;
    shared = new Ctx() as AudioContext;
    // iOS: Web Audio is silenced by the ring/silent switch unless the page says it is
    // media playback, which a <video>'s sound always was (Safari 16.4+).
    const session = (navigator as any).audioSession;
    if (session) {
      try { session.type = "playback"; } catch { /* older Safari: no session API */ }
    }
  }
  return shared;
}

/**
 * Decoded once per lesson: a layout switch remounts the <video>, not the song.
 * `urls` are tried in order: the lesson's own audio file (plain AAC-LC, a tenth of
 * the video, and decoded to the same place by every browser), then the video itself
 * for a lesson that has none (a second download of the whole video, 3-9 MB, and
 * WebKit decodes HE-AAC audio 118 ms early: see audioShiftS).
 */
export function forgetAudio(url: string) {
  for (const key of decoded.keys()) if (key.split(" ").includes(url)) decoded.delete(key);
}

/** A single local decode feeds both the tempo worker and audio transport.
 * A replacement track must never fall through to the source audio. */
export async function localChannels(source: string, song: string | null, duration: number, offset: number) {
  const ctx = audioContext();
  if (!ctx) throw new Error("Web Audio unavailable");
  const channels = await decode(ctx, [song ?? source]);
  if (song) {
    const aligned = channels.map((channel) => alignSong(channel, ctx.sampleRate, duration, offset));
    decoded.set(song, Promise.resolve(aligned));
    return { samples: aligned[0], sampleRate: ctx.sampleRate };
  }
  return { samples: channels[0], sampleRate: ctx.sampleRate };
}

const decoded = new Map<string, Promise<Float32Array[]>>();
function decode(ctx: AudioContext, urls: readonly string[]): Promise<Float32Array[]> {
  const url = urls.join(" ");
  let p = decoded.get(url);
  if (!p) {
    p = (async () => {
      for (const [i, u] of urls.entries()) {
        const r = await fetch(u).catch(() => null);
        if (r?.ok) {
          syncStats.source = i < urls.length - 1 ? "own file" : "video";
          return r.arrayBuffer();
        }
      }
      throw new Error("audio fetch failed");
    })()
      .then(async (bytes) => {
        // Only local media can have this mismatch. Read the timing before
        // Web Audio takes ownership of the input. Cloud lessons have AAC-LC.
        const timing = urls.length === 1 && urls[0].startsWith("blob:") ? localAacTiming(bytes) : null;
        // Using callbacks and ignoring the returned promise reports a second,
        // unhandled rejection in Firefox when we fall back to native sound.
        const decodeBuffer = (data: ArrayBuffer) => ctx.decodeAudioData(data);
        const size = bytes.byteLength;
        let buf = await decodeBuffer(bytes);
        const correction = timing?.(buf.length, buf.sampleRate);
        const recovery = correction?.recovery;
        let delay = correction?.delay ?? 0;
        // Recover the attack on a clip that starts right on the beat. Bound
        // the additional allocation like the local file path in /practice.
        if (recovery && size + buf.length * buf.numberOfChannels * 4 <= 64*1024*1024) {
          try {
            const copy = await (await fetch(urls[0])).arrayBuffer();
            if (recovery.prepare(copy)) {
              const retry = await decodeBuffer(copy);
              if (retry.numberOfChannels === buf.numberOfChannels && retry.sampleRate === buf.sampleRate &&
                  sameAacTimeline(buf.getChannelData(0), retry.getChannelData(0), recovery, buf.sampleRate)) {
                buf = retry;
                delay = recovery.delay;
              }
            }
          } catch { /* Keep the first decode and pad any missing beginning. */ }
        }
        const channel = (i: number) => {
          const samples = buf.getChannelData(i);
          if (delay <= 0) return samples.subarray(-delay);
          const aligned = new Float32Array(samples.length + delay);
          aligned.set(samples, delay);
          return aligned;
        };
        const left = channel(0);
        return [left, buf.numberOfChannels > 1 ? channel(1) : left];
      });
    p.catch(() => { if (decoded.get(url) === p) decoded.delete(url); });
    // Keep strict-mode remounts cheap without retaining the uncompressed
    // samples of every three-minute lesson visited in this tab.
    decoded.clear();
    decoded.set(url, p);
  }
  return p;
}

/**
 * Context time of the sample reaching the speaker at `perfMs` (performance.now()
 * clock), where the browser says. This is what keeps the picture and the mesh on a
 * Bluetooth headset with nothing for the learner to set, wherever the browser knows
 * the headset's delay (Chrome on Android and desktop, Firefox; Safari when it reports
 * one). Music and click share the path, so they need none of this.
 *
 * Chromium and Firefox put the output latency into getOutputTimestamp (it trails
 * currentTime by baseLatency + outputLatency: 32.6 ms against 5.3 + 24 in Playwright
 * Chromium, 22 against 0 + 22 in Firefox, 2026-11-28). WebKit leaves it out: its
 * timestamp trails by baseLatency alone (2.7 ms) while it reports a 15.6 ms
 * outputLatency, so there it is added (`leavesOutLatency`). Where nothing is reported,
 * the context's own time: still one clock for music and click, and the learner's
 * Sound timing (tap-along check) covers the rest.
 */
const offsets: number[] = [];
let leavesOutLatency: boolean | null = null;
function ctxTimeAt(ctx: AudioContext, perfMs: number): number {
  const ts = ctx.getOutputTimestamp?.();
  const reported = !!(ts && ts.contextTime && ts.performanceTime);
  syncStats.outputTimestamp = reported;
  const out = ctx.outputLatency || 0;
  const base = ctx.baseLatency || 0;
  syncStats.outputLatencyMs = Math.round(out * 1000);
  syncStats.baseLatencyMs = Math.round(base * 1000);
  // Judged once per page, on the first reading with a latency to judge by.
  if (reported && leavesOutLatency === null && out > 0.002) leavesOutLatency = ctx.currentTime - ts!.contextTime! < base + out / 2;
  const added = reported ? (leavesOutLatency ? out : 0) : out;
  syncStats.addedMs = Math.round(added * 1000);
  // Either reading only moves once per audio callback: `steadyOffset` reads it steady,
  // so a mesh drawn from it every frame does not judder.
  const sample = reported
    ? ts!.contextTime! - added - ts!.performanceTime! / 1000
    : ctx.currentTime - added - performance.now() / 1000;
  return steadyOffset(offsets, sample) + perfMs / 1000;
}

/** performance.now() ms at which a sound booked at context time `when` reaches the
 * learner, as far as the browser knows (their Sound timing not included). */
export function heardPerfMs(ctx: AudioContext, when: number): number {
  return (when - ctxTimeAt(ctx, 0)) * 1000;
}

const STRETCH_SRC = "/vendor/signalsmith-stretch-1.3.2.mjs";

/**
 * Picture vs music, kept two ways. Chromium: measured (displayed frame vs the music
 * at that moment, -10..-5 ms in practice) and eased with a muted playbackRate nudge,
 * seeking only past SEEK_S. WebKit: the same measurement reads a steady -90..-150 ms
 * that seeks do not move (iOS 26.5 Simulator), and Safari ignores small rate nudges
 * (eased to 0.525x it played 0.4955x), so correcting on it only stuttered (15 seeks
 * in 20 s). There the music is aligned to the video at every play, seek and loop
 * wrap (`start`), and a seek happens only past WEBKIT_SEEK_S, i.e. after a stall.
 * The muted video runs a touch slow there (0.4937x at 0.5x): ~6 ms/s, reset at the
 * next loop wrap, up to ~0.2 s by the end of a long unlooped 0.5x play.
 * ponytail: WebKit gets no fine correction; revisit with an on-device measurement.
 */
const SEEK_S = 0.06;
const WEBKIT_SEEK_S = 0.4;
/** After a seek, before judging again: it takes a few frames to land. */
const SETTLE_MS = 1500;
/** Easing: at most ±5% speed, closing a gap over ~1 s. Invisible on a muted video. */
const EASE_MAX = 0.05;
const EASE_GAIN = 0.8;
/** Inside this the video simply runs at the learner's speed: below a frame at 60 Hz. */
const DEADBAND_S = 0.015;
/** Changes are booked this far ahead, so the stretcher can land them exactly. */
const AHEAD_S = 0.03;

/**
 * Attach the lesson's music to `video`. `speed` is the learner's speed (the video's
 * own playbackRate is not read: the drift correction must not feed back into it).
 * `loopKey` changes whenever `loopRef` does, so a loop edge dragged mid-play reaches
 * the music without a seek. `onWrapRef` fires once per pass of the loop.
 */
export function useAudioClock(
  video: HTMLVideoElement | null,
  url: string,
  speed: number,
  volume: number,
  loopRef: React.RefObject<Loop | null>,
  onWrapRef: React.RefObject<(() => void) | null>,
  loopKey: string,
  offsetMs: number,
  audioUrl: string | null = null,
  replacement = false,
  onUnavailable?: (text: string) => void,
) {
  const speedRef = useRef(speed);
  const offsetRef = useRef(offsetMs);
  const gainRef = useRef<GainNode | null>(null);
  const restart = useRef<(() => void) | null>(null);
  const realign = useRef<(() => void) | null>(null);

  useEffect(() => {
    const ctx = audioContext();
    if (!video || !ctx || !url) return;
    let cancelled = false;
    let stretch: any = null;
    let blockMs = 120;
    let requested: number | undefined;
    let easeUntil = 0;
    let stopWaiting: (() => void) | undefined;
    if (replacement) video.muted = true;
    let map: TimeMap = { output: 0, input: 0, rate: 1, loop: null };
    let wrapsSeen = 0;
    /** The picture has been sent to the loop's start for the wrap that is coming. */
    let preSeeked = false;
    /** A seek of ours still to land: when it was sent, and where to. */
    let sent: { at: number; to: number } | null = null;
    let seekLatency = SEEK_LATENCY_START_S;
    let selfSeek = false;
    let lastFix = 0;
    let raf = 0;
    const gain = ctx.createGain();
    const gate = ctx.createGain();
    gain.gain.value = volume; // linear, as video.volume was
    gain.connect(ctx.destination);
    gainRef.current = gain;
    const shift = audioShiftS();
    syncStats.shiftMs = Math.round(shift * 1000);
    const stage = (s: string) => {
      syncStats.stage = s;
      syncStats.ctx = ctx.state;
    };
    stage("loading");
    // Any tap, not only Play: on a phone the context is then running, and the
    // stretcher ready, before the first play, so that play starts on the audio clock
    // instead of handing over from the video's sound a moment in.
    const unlock = () => {
      if (ctx.state !== "running") void ctx.resume().catch(() => {});
    };
    const GESTURES = ["click", "touchend", "keydown"] as const;
    GESTURES.forEach((e) => document.addEventListener(e, unlock, true));

    /** Context time of the sound the learner hears at `perfMs`, their nudge included. */
    const heard = (perfMs: number) => ctxTimeAt(ctx, perfMs) - offsetRef.current / 1000;
    const clock: AudioClock = {
      ctx,
      preparePlay: (v) => {
        // The tiny poster fragment in frameSource belongs to frame zero.
        if (v === video) requested = v.currentTime <= .0011 ? 0 : v.currentTime;
      },
      get starting() { return requested != null; },
      engaged: false,
      audibleFrom: 0,
      rate: speedRef.current,
      mediaAt: (at) => mediaAt(map, at),
      heardAt: (perfMs) => mediaAt(map, Math.max(clock.audibleFrom, heard(perfMs))),
      get loop() {
        return map.loop;
      },
    };
    const changed = () => {
      syncStats.engaged = clock.engaged;
      syncStats.rate = clock.rate;
      clockEvents?.dispatchEvent(new Event("change"));
    };

    // The worklet compensates its own analysis latency in steady state.
    // Schedule early enough to render the very first attack on a new play.
    const book = (input: number, ahead = AHEAD_S, freshPlay = false) => {
      const now = ctx.currentTime;
      const output = now + ahead;
      const rate = speedRef.current;
      const { blockMs: desired, preRollS } = playStart(rate, 0);
      if (desired !== blockMs) {
        blockMs = desired;
        stretch.configure({ blockMs: desired, intervalMs: desired / 4 });
      }
      map = { output, input, rate, loop: loopFor(loopRef.current, input) };
      wrapsSeen = 0;
      preSeeked = false;
      // The worklet zero-pads negative samples at the start of a file.
      // In the middle of a song, keep the previous beat out of the
      // speakers too. A live speed or loop edit should stay continuous.
      const warmup = freshPlay ? Math.min(ahead, preRollS) : 0;
      if (freshPlay || !clock.engaged) {
        clock.audibleFrom = freshPlay ? output : now;
        gate.gain.cancelScheduledValues(now);
        gate.gain.setValueAtTime(0, now);
        gate.gain.setValueAtTime(0, clock.audibleFrom);
        gate.gain.linearRampToValueAtTime(1, clock.audibleFrom + .001);
      }
      // Always both loop edges: a new segment inherits the last one's.
      // `shift`: where media time sits in the decoded buffer (audioShiftS).
      stretch.schedule({
        active: true, output: output - warmup,
        input: Math.max(0, input + shift) - warmup * rate, rate,
        loopStart: map.loop ? map.loop[0] + shift : 0, loopEnd: map.loop ? map.loop[1] + shift : 0,
      });
      clock.engaged = true;
      clock.rate = rate;
      changed();
    };
    const seekPicture = (to: number, now: number) => {
      selfSeek = true;
      lastFix = now;
      sent = { at: now, to };
      video.currentTime = to;
    };

    const finishEase = () => {
      if (!easeUntil) return;
      easeUntil = 0;
      video.playbackRate = speedRef.current;
    };
    const start = (target?: number) => {
      if (!stretch || cancelled) return;
      finishEase();
      if (ctx.state !== "running") {
        // Not unlocked by a tap yet: the video's own sound carries this play.
        clock.engaged = false;
        video.muted = replacement;
        void ctx.resume().then(() => { if (!video.paused && !cancelled) start(target); }).catch(() => {});
        changed();
        return;
      }
      const now = performance.now();
      const lp = loopRef.current;
      let from = target ?? video.currentTime;
      // Playing on past the loop's end goes back to its start, as it always has.
      if (lp && from >= lp[1]) seekPicture((from = lp[0]), now);
      video.muted = true;
      if (target != null) {
        const { ahead, easeS } = playStart(speedRef.current, offsetRef.current);
        book(from, ahead, true);
        if (easeS > 0 && !video.seeking) {
          easeUntil = ctx.currentTime + easeS;
          video.playbackRate = .25;
        }
      } else {
        // Already playing during the handoff from the video's own audio.
        const lead = AHEAD_S + offsetRef.current / 1000;
        book(Math.max(0, mediaAt({ output: 0, input: from, rate: speedRef.current, loop: loopFor(lp, from) }, lead)));
      }
      lastFix = now;
    };
    const stop = () => {
      finishEase();
      requested = undefined;
      if (!stretch) return;
      gate.gain.cancelScheduledValues(ctx.currentTime);
      gate.gain.setValueAtTime(0, ctx.currentTime);
      stretch.schedule({ active: false, output: ctx.currentTime });
      clock.engaged = false;
      changed();
    };
    // A new speed or loop: the music carries on from where it is.
    restart.current = () => {
      if (!clock.engaged) return;
      if (ctx.currentTime < map.output) {
        book(map.input, map.output - ctx.currentTime, clock.audibleFrom === map.output);
        return;
      }
      finishEase();
      const next = clock.mediaAt(ctx.currentTime + AHEAD_S);
      const lp = loopRef.current;
      // A newly chosen range may exclude the old clock position. Don't
      // schedule an unlooped segment while waiting for the seek event.
      if (lp && (next >= lp[1] || next < lp[0])) {
        start();
      } else {
        book(next);
      }
    };
    // A new nudge: the music moves against the picture, so line them up afresh.
    realign.current = () => {
      if (clock.engaged) start();
    };

    const onPlay = () => {
      start(requested);
      requested = undefined;
    };
    const onPause = () => stop();
    const onEnded = () => {
      // The video ran out before the wrap reached it (a loop up to the last frame).
      if (!clock.engaged || !map.loop) return stop();
      seekPicture(clock.heardAt(performance.now()), performance.now());
      void video.play().catch(() => {});
    };
    const onSeeking = () => {
      if (selfSeek || video.paused || requested != null) return;
      // WebKit can deliver this after "play" for the same target.
      if (clock.engaged && ctx.currentTime < map.output && Math.abs(video.currentTime - map.input) < .003) return;
      start(video.currentTime);
    };
    const landed = (resumedMs: number, shownMs: number, media: number) => {
      if (!sent) return;
      seekLatency = nextSeekLatency(seekLatency, (resumedMs - sent.at) / 1000);
      syncStats.seekMs = Math.round(seekLatency * 1000);
      if (clock.engaged) syncStats.landedMs = Math.round(aroundLoop(media - clock.heardAt(shownMs), map.loop) * 1000);
      sent = null;
    };
    const onSeeked = () => {
      selfSeek = false;
      if (!hasVfc) landed(performance.now(), performance.now(), video.currentTime);
    };

    // Keep the picture on the music: the counts and the mesh over the video read the
    // video's frames. The frame on screen and when, from requestVideoFrameCallback:
    // Safari's `currentTime` trails the picture (~66 ms at 0.5x on iOS 26.5), so it is
    // only the fallback where rVFC is missing.
    let frame: { media: number; shown: number } | null = null;
    let vfc = 0;
    const onFrame = (_now: number, meta: { mediaTime: number; expectedDisplayTime: number }) => {
      frame = { media: meta.mediaTime, shown: meta.expectedDisplayTime };
      // A seek of ours, playing again: when it would have shown the frame it was sent
      // to, had it been playing all along. That is the seek's whole cost (the frame
      // itself appears sooner, then sits while the decoder restarts), on the video's
      // own timing alone, so no audio reading can bias it.
      if (sent && frame.shown > sent.at && frame.media > sent.to + 0.02 && frame.media < sent.to + 0.5) {
        landed(frame.shown - ((frame.media - sent.to) / (video.playbackRate || 1)) * 1000, frame.shown, frame.media);
      }
      vfc = (video as any).requestVideoFrameCallback(onFrame);
    };
    const hasVfc = typeof (video as any).requestVideoFrameCallback === "function";
    const webkit = /AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium|Edg/.test(navigator.userAgent);
    syncStats.webkit = webkit;
    const follow = () => {
      raf = requestAnimationFrame(follow);
      if (!clock.engaged || video.paused) return;
      if (easeUntil && ctx.currentTime >= easeUntil) finishEase();
      const now = performance.now();
      const lp = map.loop;
      if (lp) {
        const at = heard(now);
        const wraps = wrapsAt(map, at);
        if (wraps > wrapsSeen) {
          // The music is back at the loop's start. The picture is on its way there,
          // unless the frame loop was held up (a hidden tab): then straight to the music.
          wrapsSeen = wraps;
          syncStats.wraps++;
          if (!preSeeked) seekPicture(clock.heardAt(now) + seekLatency * map.rate, now);
          preSeeked = false;
          onWrapRef.current?.();
        } else if (!preSeeked && untilWrap(map, at) <= Math.min(seekLatency, (0.4 * (lp[1] - lp[0])) / map.rate)) {
          preSeeked = true;
          seekPicture(lp[0], now);
        } else if (!preSeeked && !video.seeking && video.currentTime >= lp[1]) {
          // The picture ran off the end of the loop (it was started within a breath of it).
          seekPicture(clock.heardAt(now) + seekLatency * map.rate, now);
        }
      }
      if (video.seeking) return;
      const fresh = frame && now - frame.shown < 250 ? frame : null;
      const d = aroundLoop(fresh ? fresh.media - clock.heardAt(fresh.shown) : video.currentTime - clock.heardAt(now), lp);
      syncStats.pictureMs = Math.round(d * 1000);
      if (now - lastFix < SETTLE_MS) return;
      if (Math.abs(d) > (webkit ? WEBKIT_SEEK_S : SEEK_S)) {
        // At the music itself, never `currentTime - d`: Safari's currentTime trails
        // the picture, so that landed every seek short by the same ~90 ms. A seek
        // ahead: playback resumes once the seek lands.
        seekPicture(clock.heardAt(now) + seekLatency * map.rate, now);
        return;
      }
      const ease = webkit || Math.abs(d) < DEADBAND_S ? 0 : Math.min(Math.max(d * EASE_GAIN, -EASE_MAX), EASE_MAX);
      const want = map.rate * (1 - ease);
      if (Math.abs(video.playbackRate - want) > 0.004) video.playbackRate = want;
    };

    void (async () => {
      try {
        const [channels, { default: SignalsmithStretch }] = await Promise.all([
          decode(ctx, audioUrl ? (replacement ? [audioUrl] : [audioUrl, url]) : [url]),
          // Served as-is from public/, never bundled: it builds its AudioWorklet from
          // its own source text (`${Module}`), which a bundler's rewrite breaks (the
          // worklet then never answers). MIT, see NOTICE.
          import(/* webpackIgnore: true */ /* turbopackIgnore: true */ window.location.origin + STRETCH_SRC),
        ]);
        if (cancelled) return;
        // The stretcher's worklet only answers once the context runs, which needs a
        // tap: until the first play the video's own sound carries the lesson.
        if (ctx.state !== "running") {
          stage("waiting for a tap");
          await new Promise<void>((ok) => {
            const on = () => {
              if (ctx.state !== "running") return;
              ctx.removeEventListener("statechange", on);
              ok();
            };
            ctx.addEventListener("statechange", on);
            stopWaiting = () => { ctx.removeEventListener("statechange", on); ok(); };
          });
          if (cancelled) return;
        }
        stage("starting");
        stretch = await SignalsmithStretch(ctx);
        if (cancelled) return stretch.disconnect();
        await stretch.addBuffers(channels.map((c) => c.slice()));
        if (cancelled) return stretch.disconnect();
        stretch.connect(gate);
        gate.connect(gain);
        clockRef.current = clock;
        video.addEventListener("play", onPlay);
        video.addEventListener("pause", onPause);
        video.addEventListener("ended", onEnded);
        video.addEventListener("seeking", onSeeking);
        video.addEventListener("seeked", onSeeked);
        raf = requestAnimationFrame(follow);
        if (hasVfc) vfc = (video as any).requestVideoFrameCallback(onFrame);
        stage("ready");
        if (!video.paused) start();
      } catch (e) {
        if (cancelled) return;
        if (replacement) onUnavailable?.("The selected song couldn’t play here. Try another file or use cloud processing.");
        // For normal lessons the video always retains its native audio fallback.
        stage(`failed: ${String((e as Error)?.message ?? e).slice(0, 80)}`);
        console.warn("[audioClock] music stays on the video:", e);
      }
    })();

    return () => {
      cancelled = true;
      stopWaiting?.();
      stage("off");
      GESTURES.forEach((e) => document.removeEventListener(e, unlock, true));
      cancelAnimationFrame(raf);
      if (hasVfc && vfc) (video as any).cancelVideoFrameCallback(vfc);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("ended", onEnded);
      video.removeEventListener("seeking", onSeeking);
      video.removeEventListener("seeked", onSeeked);
      if (stretch) {
        stretch.schedule({ active: false, output: ctx.currentTime });
        stretch.disconnect();
      }
      gate.disconnect();
      gain.disconnect();
      video.muted = false;
      video.playbackRate = speedRef.current;
      if (clockRef.current === clock) clockRef.current = null;
      clock.engaged = false;
      restart.current = null;
      realign.current = null;
      changed();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- speed, loop, nudge and volume are applied below without a reload
  }, [video, url, audioUrl, replacement, onUnavailable]);

  useEffect(() => {
    speedRef.current = speed;
    restart.current?.();
  }, [speed, loopKey]);

  useEffect(() => {
    offsetRef.current = offsetMs;
    syncStats.offsetMs = offsetMs;
    realign.current?.();
  }, [offsetMs]);

  useEffect(() => {
    if (gainRef.current) gainRef.current.gain.value = volume;
  }, [volume]);
}
