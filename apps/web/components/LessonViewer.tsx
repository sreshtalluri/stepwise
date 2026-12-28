"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { castOf, readDancer } from "../lib/performers";
import { seekFrame } from "../lib/video";
import { edges, fromSeconds, shiftedLoop, strideTo } from "../lib/transport";
import { type Detections } from "../lib/flow";
import { defaultPersonIndex, sourceAspect, type MotionResult } from "../lib/motion";
import { load, openingStructure, save } from "../lib/structure";
import { parseHandoff } from "../lib/flow";
import type { Credit } from "../lib/lessons";
import {
  buildUpSpeed,
  clampSpeed,
  DEFAULT_LOOP_LENGTH,
  eightOf,
  eightsOf,
  loadDone,
  loadLoopLength,
  loadShowAnds,
  saveShowAnds,
  markDone,
  nextLoop,
  sameSpan,
  loopAt,
  saveDone,
  saveLoopLength,
  spanDone,
  stepLoop as stepLoopBy,
  loopLength,
  nextPreset,
  presetCounts,
  SPEED_GRID,
  stepSpeed,
  ONE_SURE,
  type Eight,
} from "../lib/lessonEngine";
import {
  loadClickVolume, loadMusicVolume, loadSyncOffsetMs, saveClickVolume, saveMusicVolume, saveSyncOffsetMs, type ClickMode,
} from "../lib/metronome";
import {
  countAtTime,
  currentCount,
  eightStartCount,
  timeOfCount,
  nudgeCountOne,
  setCountOne,
  tapOnOne,
  timelineEndS,
} from "../../../packages/navigation/src/core";
import type { LessonStructure, LoopSpan } from "../../../packages/navigation/src/core";
import { PHONE_QUERY, unlockAudio, useMedia, useMetronome, useVideoClock } from "./lesson/hooks";
import { clockRef, useAudioClock } from "./lesson/audioClock";
import SyncReadout from "./lesson/SyncReadout";
import Studio from "./lesson/Studio";
import { addPlay, entryProps, referrerHost, track } from "../lib/analytics";
import { lessonKind } from "../lib/lessons";
import "./lesson/studio.css";

/** Where a loop came from, for `loop_created` (lib/analytics.ts). */
export type LoopVia = "drag" | "count" | "marker" | "preset" | "step" | "handoff" | "other";

/** Calls `fn(value)` when `value` changes after mount; never for the first value. */
function useOnChange<T>(value: T, fn: (v: T) => void) {
  // Compared with the last value rather than "skip the first run": React's
  // strict mode runs a mount effect twice, and that must not look like a change.
  const prev = useRef(value);
  useEffect(() => {
    if (Object.is(prev.current, value)) return;
    prev.current = value;
    fn(value);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fires on value only
  }, [value]);
}

/** A single player stays mounted across rotation, count and mesh delivery. */
export interface LessonViewerProps {
  doc: MotionResult | null;
  meta?: { width: number; height: number; durationS: number; counts?: MotionResult["proposed_counts"] };
  detections?: Detections | null;
  refreshDancer?: (id: number) => Promise<boolean>;
  status?: React.ReactNode;
  local?: boolean;
  /** Avoid decoding a full-size video when no separate song is ready. */
  nativeAudio?: boolean;
  title: string;
  videoUrl: string;
  /** The song on its own (lib/lessons.ts `audioUrl`); the video's audio when absent. */
  audioUrl?: string | null;
  /** Who made the original video, for a link lesson; null for an upload. */
  credit?: Credit | null;
  /** One GLB URL per entry in `doc.persons`. */
  glbUrls: string[];
  /** Scope for the learner's counts, parts, full-speed ticks and dancer. */
  lessonId: string;
  /** Host actions for credited, saved and removable lessons. */
  onRemoveFromMyLessons?: () => void;
  onReportOrRemove?: () => void;
}

/**
 * The views the top bar toggles, in tiling order. "overlay" (the mesh on the video)
 * and "video" are the one camera panel, with or without the mesh, so they exclude
 * each other; the rest are 3D angles and the close-ups.
 */
export const PANELS = ["overlay", "video", "front", "side", "back", "top", "hands", "feet"] as const;
export type PanelId = (typeof PANELS)[number];
const isCamera = (p: PanelId) => p === "overlay" || p === "video";
/** A phone shows a main panel and one inset; a desktop tiles up to four. */
const MAX_PANELS = { phone: 2, desk: 4 };

/**
 * Toggle a panel in the picks, which are kept in the order they were picked: camera
 * views swap, the oldest pick drops when full, never zero panels. (They are drawn in
 * PANELS order; this order only says which goes first.)
 */
export function togglePanel(picks: readonly PanelId[], id: PanelId, max: number): PanelId[] {
  if (picks.includes(id)) return picks.length > 1 ? picks.filter((p) => p !== id) : [...picks];
  return [...picks.filter((p) => !(isCamera(id) && isCamera(p))), id].slice(-max);
}

const DANCER_KEY = (id: string) => `stepwise.lesson-dancer.v1.${id}`;
const EVERYONE_KEY = (id: string) => `stepwise.lesson-everyone.v1.${id}`;

export default function LessonViewer(props: LessonViewerProps) {
  const phone = useMedia(PHONE_QUERY);
  const l = useLesson(props, phone);
  return (
    <>
      <Studio l={l} />
      <SyncReadout />
    </>
  );
}

export type Lesson = ReturnType<typeof useLesson>;

function useLesson(
  { doc, meta, detections = null, status, local = false, nativeAudio = false, title, videoUrl, audioUrl = null, credit = null, glbUrls, lessonId, refreshDancer, onRemoveFromMyLessons, onReportOrRemove }: LessonViewerProps,
  phone: boolean,
) {
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const endS = meta?.durationS || (doc ? timelineEndS(doc.sample_times_s) : 0);
  const proposal = doc?.proposed_counts ?? meta?.counts;
  const [error, setError] = useState("");
  const attemptPlay = useCallback(() => {
    if (!video) return;
    unlockAudio();
    if (video.paused) clockRef.current?.preparePlay(video);
    setError("");
    void video.play().catch((e) => {
      if (e.name !== "AbortError") setError(e.name === "NotAllowedError" ?
        "Press play to start the video." : "Couldn’t play this video. Check the file format or reload the lesson.");
    });
  }, [video]);
  useEffect(() => {
    if (local) return;
    track("lesson_opened", {
      ...entryProps(), kind: lessonKind(lessonId), ref: referrerHost(document.referrer, location.hostname),
    }, lessonId);
  }, [lessonId, local]);
  // A real first frame, once per lesson opening. Seeking, resuming and
  // switching between camera angles can all fire 'playing' again.
  const startedLesson = useRef<string | null>(null);
  useEffect(() => {
    if (!video || local || startedLesson.current === lessonId) return;
    function started() {
      startedLesson.current = lessonId;
      track("practice_started", { kind: lessonKind(lessonId), source: entryProps().source }, lessonId);
    }
    if (!video.paused && video.readyState >= 3) started();
    else video.addEventListener("playing", started, { once: true });
    return () => video.removeEventListener("playing", started);
  }, [lessonId, local, video]);

  // ---- counts and parts: the proposal until the learner edits; manual always wins.
  const opening = useMemo(() => openingStructure({ proposed_counts: proposal }, endS), [proposal, endS]);
  const [structure, setStructure] = useState<LessonStructure>(opening.structure);
  const [authored, setAuthored] = useState(false);
  const [restored, setRestored] = useState(false);
  // The same proposal can arrive repeatedly as job status is polled.
  const signature = JSON.stringify(opening.structure.grid);
  const applied = useRef(signature);
  useEffect(() => {
    const saved = load(lessonId, endS);
    if (saved) {
      setStructure(saved.structure);
      setAuthored(saved.authored);
    }
    setRestored(true);
  }, [lessonId, endS]);
  useEffect(() => {
    // Persist edits only; see load(). The proposal is re-read from the lesson
    // every time, so a better grid from the pipeline reaches returning learners.
    if (restored && authored) save(lessonId, { structure, authored });
  }, [restored, lessonId, structure, authored]);
  const editStructure = useCallback((next: LessonStructure) => {
    setStructure(next);
    setAuthored(true);
  }, []);
  /** Back to the counts the lesson opened on: drops the learner's edits, here and saved. */
  const resetCounts = useCallback(() => {
    setStructure(opening.structure);
    setAuthored(false);
    save(lessonId, { structure: opening.structure, authored: false });
  }, [opening, lessonId]);
  /** "music" = proposed and untouched, so still a guess; "weak" = a poor guess; "none" = placeholder. */
  const countsFrom: "hand" | "music" | "weak" | "none" = authored
    ? "hand"
    : !proposal
      ? "none"
      : proposal.confidence < 0.5
        ? "weak"
        : "music";
  /** The tracker does not know which beat is 1 (a guess, not just a proposal). Lessons
   * from before `count_one_confidence` existed carry none and read as before. */
  const oneUnsure = !authored && proposal?.count_one_source !== "owner" &&
    ((proposal?.count_one_confidence ?? 1) < ONE_SURE || proposal?.phrase_contrast === 0);
  /** A person (the owner, via /owner) checked which beat is 1 on this lesson, so
   * "count 1 is a guess" would no longer be true. */
  const oneChecked = !authored && proposal?.count_one_source === "owner";

  // ---- the loop: any run of counts, or null for the whole dance
  const eights = useMemo(() => eightsOf(structure), [structure]);
  const total = structure.grid.countTotal;
  // Seconds are stable across model updates. Derive the count label against
  // the current grid synchronously, never book a frame on stale count edges.
  const [range, setRange] = useState<[number, number] | null>(null);
  const loop = useMemo(() => range ? fromSeconds(structure.grid, ...range) : null, [range, structure]);
  const [loopLen, setLoopLenState] = useState(DEFAULT_LOOP_LENGTH);
  useEffect(() => setLoopLenState(loadLoopLength(lessonId)), [lessonId]);
  const [speedPick, setSpeed] = useState(1);
  const [buildUp, setBuildUpState] = useState(false);
  const [passes, setPasses] = useState(0);
  const [holdSlow, setHoldSlow] = useState(false);
  const rate = buildUp && loop ? buildUpSpeed(passes) : speedPick;
  const speed = holdSlow ? Math.min(rate, 0.5) : rate;
  const [done, setDone] = useState<Set<number>>(new Set());
  useEffect(() => setDone(loadDone(lessonId)), [lessonId]);

  // Track IDs survive the change from 2D detections to a subset of 3D models.
  const cast = useMemo(() => castOf(doc, detections), [doc, detections]);
  const multi = cast.ids.length > 1;
  const [choice, setChoice] = useState<number | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const offered = useRef(false);
  const fallback = useMemo(() => doc?.persons.length ? doc.persons[defaultPersonIndex(doc)]?.track_id : undefined, [doc]);
  const trackId = choice !== null && cast.ids.includes(choice) ? choice :
    (cast.routines.find((r) => fallback !== undefined && r.members.includes(fallback))?.lead ?? cast.ids[0] ?? null);
  const selected = doc?.persons.findIndex((p) => p.track_id === trackId) ?? -1;
  const canMesh = selected >= 0 && !!glbUrls[selected];
  useEffect(() => {
    if (!multi || offered.current) return;
    const stored = readDancer(lessonId);
    // The result can arrive before detections. It lists only 3D leads,
    // so a saved video-only dancer may not be present yet.
    if (stored !== null && !cast.ids.includes(stored) && !detections) return;
    offered.current = true;
    if (stored !== null && cast.ids.includes(stored)) setChoice(stored);
    else if (cast.routines.length > 1 && (!video || video.paused)) setPickerOpen(true);
  }, [multi, cast, lessonId, video, detections]);
  const selectDancer = useCallback((id: number) => {
    offered.current = true;
    setChoice(id);
    setPickerOpen(false);
    try { localStorage.setItem(DANCER_KEY(lessonId), "person_" + id); } catch { /* session only */ }
  }, [lessonId]);
  const chooseDancer = useCallback((id: number) => {
    if (!cast.ids.includes(id)) return;
    selectDancer(id);
    track("dancer_picked", { persons: cast.ids.length, index: cast.ids.indexOf(id) }, lessonId);
  }, [selectDancer, cast, lessonId]);
  const recoverDancer = refreshDancer && (async (id: number) => {
    if (!await refreshDancer(id)) return false;
    selectDancer(id);
    return true;
  });
  // The other dancers' meshes, faint. Off by default so the 3D is one body to copy.
  const [showEveryone, setShowEveryoneState] = useState(false);
  useEffect(() => {
    try {
      setShowEveryoneState(multi && window.localStorage.getItem(EVERYONE_KEY(lessonId)) === "1");
    } catch {
      setShowEveryoneState(false);
    }
  }, [multi, lessonId]);
  const setShowEveryone = useCallback(
    (on: boolean) => {
      setShowEveryoneState(on);
      try {
        window.localStorage.setItem(EVERYONE_KEY(lessonId), on ? "1" : "0");
      } catch {
        /* private mode: this visit only */
      }
    },
    [lessonId],
  );

  // ---- the source frame's shape: a 9:16 short and a 16:9 YouTube clip lay out differently.
  const aspect = doc ? sourceAspect(doc) : meta ? meta.width / meta.height : 1;
  /** Square or wider: on a phone the video goes full-width on top with the 3D under it. */
  const wide = aspect >= 1;

  const maxPanels = phone ? MAX_PANELS.phone : MAX_PANELS.desk;
  const [panelPicks, setPanels] = useState<PanelId[]>(["video"]);
  useEffect(() => {
    if (!canMesh) setPanels(["video"]);
  }, [canMesh]);
  // Rotating a desktop-sized pick onto a phone keeps the picks, just draws the first two.
  const picks: PanelId[] = canMesh ? panelPicks.slice(0, maxPanels) : ["video"];
  const panels = PANELS.filter((p) => picks.includes(p));
  // The view a full grid just turned off to make room, said for a moment under the bar.
  const [bumped, setBumped] = useState<PanelId | null>(null);
  useEffect(() => {
    if (!bumped) return;
    const t = setTimeout(() => setBumped(null), 2600);
    return () => clearTimeout(t);
  }, [bumped]);
  const toggleView = useCallback(
    (id: PanelId) => {
      track("view_toggled", { view: id, on: !picks.includes(id) }, lessonId);
      const next = togglePanel(picks, id, maxPanels);
      setPanels(next);
      setBumped(picks.find((p) => !next.includes(p) && p !== id && !(isCamera(id) && isCamera(p))) ?? null);
    },
    [maxPanels, picks, lessonId],
  );
  const recoverVideo = useCallback(() => setPanels(["video"]), []);
  const [mirrored, setMirrored] = useState(false);
  const [trace, setTrace] = useState(false);
  const [follow, setFollow] = useState(true);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) setFollow(false);
  }, []);
  const [absent, setAbsent] = useState<string[]>([]);

  const loopTimes = (span: LoopSpan | null) => edges(structure.grid, span, endS);
  const loopRef = useRef<[number, number] | null>(null);
  loopRef.current = range;
  const onWrapRef = useRef<(() => void) | null>(null);
  const { timeRef, meshTimeRef, smoothTimeRef, displayTime, setDisplayTime } = useVideoClock(video, loopRef, onWrapRef);
  const [playing, setPlayingState] = useState(false);
  const playingRef = useRef(false);
  const setPlaying = useCallback((p: boolean) => {
    // A pause fired by the old <video> being unmounted must not count as the learner's.
    if (!p && video && !video.isConnected) return;
    playingRef.current = p;
    setPlayingState(p);
  }, [video]);

  // Playing time, wall-clock, for `play_seconds` (30 s buckets, lib/analytics.ts).
  useEffect(() => {
    if (!playing) return;
    let last = Date.now();
    const tick = () => {
      const now = Date.now();
      addPlay((now - last) / 1000, lessonId);
      last = now;
    };
    const id = window.setInterval(tick, 5000);
    return () => (window.clearInterval(id), tick());
  }, [playing, lessonId]);

  // Preserve the exact seconds of a learner's loop when detector results arrive.
  // User tempo edits share the same path so a tap on 1 never moves their video.
  useEffect(() => {
    if (!restored || applied.current === signature) return;
    applied.current = signature;
    if (!authored) setStructure(opening.structure);
  }, [restored, authored, signature, opening]);
  // One pass of the loop: build-up steps up, and counts played through at full
  // speed get their tick.
  const speedRef = useRef(speed);
  speedRef.current = speed;
  onWrapRef.current = () => {
    setPasses((p) => p + 1);
    // 1.25× is full speed and then some: it counts.
    if (loop && Number.isInteger(loop.startCount) && Number.isInteger(loop.endCount) && speedRef.current >= 1 && !spanDone(done, loop)) {
      const next = markDone(done, loop);
      setDone(next);
      saveDone(lessonId, next);
    }
  };

  // A native player without a working audio worklet can hit "ended" before
  // the final frame callback, especially on WebKit or a backgrounded tab.
  useEffect(() => {
    if (!video) return;
    const ended = () => {
      if (!loopRef.current || clockRef.current?.engaged || !video.ended) return;
      video.currentTime = loopRef.current[0];
      onWrapRef.current?.();
      attemptPlay();
    };
    video.addEventListener("ended", ended);
    return () => video.removeEventListener("ended", ended);
  }, [video, attemptPlay]);

  useEffect(() => {
    if (!video) return;
    // Slower, not lower: the song keeps its key at 0.25× (the default, set anyway
    // because some engines have shipped it off; Safari before 17 reads the prefixed one).
    video.preservesPitch = true;
    (video as { webkitPreservesPitch?: boolean }).webkitPreservesPitch = true;
    video.playbackRate = speed;
  }, [video, speed]);

  const play = useCallback(() => {
    if (!video) return;
    const lp = loopRef.current;
    // Play starts inside the loop, not wherever the playhead drifted.
    if (lp && (video.currentTime < lp[0] - 0.05 || video.currentTime >= lp[1])) video.currentTime = lp[0];
    if (!lp && video.currentTime >= endS - 0.05) video.currentTime = 0;
    attemptPlay();
  }, [video, endS, attemptPlay]);
  const pause = useCallback(() => video?.pause(), [video]);
  const togglePlay = useCallback(() => (video?.paused ? play() : pause()), [video, play, pause]);
  const seek = useCallback(
    (t: number) => {
      if (!video || !Number.isFinite(t)) return;
      const value = Math.min(Math.max(t, 0), endS);
      seekFrame(video, value);
      timeRef.current = value;
      // Keep every controlled range on the requested frame while the
      // decoder is still fetching and hasn't sent its seeked event yet.
      setDisplayTime(value);
    },
    [video, endS, setDisplayTime, timeRef],
  );

  /**
   * Change the loop: build-up starts over, and the playhead jumps into the new loop —
   * or, with `keep` (a handle dragged), stays put if it is already inside it.
   */
  const loopVia = useRef<LoopVia>("other");
  const setLoop = useCallback(
    (next: LoopSpan | null, opts: { play?: boolean; keep?: boolean; via?: LoopVia } = {}) => {
      if (next && !loopTimes(next)) return;
      if (!next) setBuildUpState(false);
      loopVia.current = opts.via ?? "other";
      setRange(loopTimes(next));
      setPasses(0);
      // Sync before seeking: the seek's own clock tick must not wrap back into the old loop.
      loopRef.current = loopTimes(next);
      const lp = loopRef.current;
      const inside = !!video && !!lp && video.currentTime >= lp[0] && video.currentTime < lp[1];
      if (lp && !(opts.keep && inside)) seek(lp[0]);
      if (opts.play) attemptPlay();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loopTimes is pure over structure/endS
    [video, structure, endS, seek, attemptPlay],
  );
  const jump = useCallback((t: number) => {
    const lp = loopRef.current;
    if (lp && (t < lp[0] - 0.001 || t >= lp[1] - 0.001)) setLoop(null);
    seek(t);
  }, [setLoop, seek]);
  const stepBeat = useCallback((n: number) => {
    pause();
    jump(strideTo(structure.grid, video?.currentTime ?? timeRef.current, n, endS));
  }, [pause, jump, structure, video, timeRef, endS]);

  // `loop_created` once a loop has settled for a second, so a drag across the
  // counts is one loop, not one per count it crossed.
  useEffect(() => {
    if (!loop) return;
    const half = (c: number) => Number.isInteger(c * 2);
    const id = window.setTimeout(() => track("loop_created", {
      counts: loopLength(loop), start: loop.startCount,
      snapped: half(loop.startCount) && half(loop.endCount), via: loopVia.current,
    }, lessonId), 1000);
    return () => window.clearTimeout(id);
  }, [loop, lessonId]);

  const setBuildUp = useCallback((on: boolean) => {
    setBuildUpState(on);
    setPasses(0);
  }, []);

  /** The chip under the playhead, and the count (for swipes from the whole dance). */
  const hereCount = currentCount(structure.grid, displayTime);
  const here: Eight | null = eights.find((e) => hereCount >= e.startCount && hereCount <= e.endCount) ?? null;
  const loopEight = eightOf(eights, loop);
  /**
   * Next or previous: the loop moves by its own length (a dragged 3& – 6 steps on by
   * 3½). With no loop, the playhead moves by an eight and nothing starts looping.
   * 0 = loop the preset length from here.
   */
  const preset = presetCounts(loopLen, total);
  const stepLoop = useCallback(
    (delta: number, opts: { play?: boolean } = {}) => {
      if (!loop && delta !== 0) {
        const c = Math.min(Math.max(1, eightStartCount(hereCount) + delta * 8), total);
        seek(timeOfCount(structure.grid, c));
        if (opts.play) attemptPlay();
        return;
      }
      setLoop(loop && delta ? shiftedLoop(structure.grid, loop, delta, endS) : stepLoopBy(loop, hereCount, preset, 0, total), {
        ...opts, via: delta === 0 ? "preset" : "step",
      });
    },
    [loop, hereCount, preset, total, setLoop, seek, structure, endS, attemptPlay],
  );
  /** A preset re-cuts the current loop from its first count, or loops that many from here. */
  const setLoopLen = useCallback(
    (len: number, start: number) => {
      setLoopLenState(len);
      saveLoopLength(lessonId, len);
      const anchor = Math.round(countAtTime(structure.grid, start));
      setLoop(loopAt(anchor, len, total), { play: playingRef.current, via: "preset" });
    },
    [lessonId, total, setLoop, structure.grid],
  );
  const next = passes >= 1 && loop ? nextLoop(loop, loopLength(loop), total) : null;

  // ---- first open: the whole dance, unless the hand-off brought a loop
  const opened = useRef(false);
  useEffect(() => {
    if (!restored || opened.current || !video) return;
    opened.current = true;
    // The processing screen's hand-off (lib/flow.ts handoffHref): the learner was
    // already practising a speed and some counts, so the lesson opens on the same ones.
    const q = parseHandoff(window.location.search, SPEED_GRID, total);
    if (q.speed !== null) setSpeed(q.speed);
    if (q.loop) setLoop(q.loop, { via: "handoff" });
  }, [restored, video, total, setLoop]);

  // ---- the click: on our count grid, locked to the video clock (useMetronome)
  const [clickOn, setClickOnState] = useState(false);
  const [clickMode, setClickMode] = useState<ClickMode>("counts");
  const [clickVol, setClickVolState] = useState(0.3);
  const [musicVol, setMusicVolState] = useState(1);
  useEffect(() => {
    setClickVolState(loadClickVolume());
    setMusicVolState(loadMusicVolume());
  }, []);
  /** Must run inside the tap that turns it on: iOS only starts audio from a gesture. */
  const setClickOn = useCallback((on: boolean) => {
    if (on) unlockAudio();
    setClickOnState(on);
  }, []);
  const setClickVol = useCallback((v: number) => (setClickVolState(v), saveClickVolume(v)), []);
  const setMusicVol = useCallback((v: number) => (setMusicVolState(v), saveMusicVolume(v)), []);
  useEffect(() => {
    if (video) video.volume = musicVol;
  }, [video, musicVol]);
  // Sound timing: the learner's nudge for sound that reaches them late (wireless).
  const [syncOffsetMs, setSyncOffsetState] = useState(0);
  useEffect(() => setSyncOffsetState(loadSyncOffsetMs()), []);
  const setSyncOffset = useCallback((ms: number) => (setSyncOffsetState(ms), saveSyncOffsetMs(ms)), []);
  useAudioClock(nativeAudio ? null : video, videoUrl, speed, musicVol, loopRef, onWrapRef, loopRef.current?.join("-") ?? "", syncOffsetMs, audioUrl, local && !!audioUrl, setError);
  useMetronome(video, loopRef, structure.grid, clickOn, clickMode, clickVol);

  // ---- the "&" between the counts on screen: per device, and apart from the click's own "and"s
  const [showAnds, setShowAndsState] = useState(true);
  useEffect(() => setShowAndsState(loadShowAnds()), []);
  const setShowAnds = useCallback((on: boolean) => (setShowAndsState(on), saveShowAnds(on)), []);

  // ---- count 1: one tap, a nudge, or one of the tracker's other candidates
  // Each is also a `count_one_*` event: how often count 1 needs correcting.
  const alternates = proposal?.count_one_alternates ?? [];
  const tapOne = useCallback(() => {
    track("tap_on_one", undefined, lessonId);
    editStructure(tapOnOne(structure, timeRef.current, endS));
  }, [structure, timeRef, endS, editStructure, lessonId]);
  const nudgeOne = useCallback((d: number) => {
    track("count_one_nudged", { by: d }, lessonId);
    editStructure(nudgeCountOne(structure, d, endS));
  }, [structure, endS, editStructure, lessonId]);
  const tryOne = useCallback((s: number) => {
    const shift = alternates.find((a) => a.count_one_s === s)?.shift_counts;
    track("count_one_alternate", shift === undefined ? undefined : { shift }, lessonId);
    editStructure(setCountOne(structure, s, endS));
  }, [structure, endS, editStructure, lessonId, alternates]);

  // Picking a speed, a preset or a fine step, is the learner taking over from Build up.
  const pickSpeed = useCallback((s: number) => {
    setBuildUp(false);
    setSpeed(clampSpeed(s));
  }, [setBuildUp]);
  /** S: the next preset up. */
  const cycleSpeed = useCallback(() => pickSpeed(nextPreset(speedPick)), [pickSpeed, speedPick]);
  /** − / + (and < / >): 0.05× slower or faster. */
  const nudgeSpeed = useCallback((dir: number) => pickSpeed(stepSpeed(speedPick, dir)), [pickSpeed, speedPick]);

  // `speed_changed` once the speed has settled for a second: five taps on + are one change.
  const firstSpeed = useRef(speedPick);
  useEffect(() => {
    if (speedPick === firstSpeed.current) return;
    firstSpeed.current = NaN; // from here on, every settled change counts (back to 1× too)
    const id = window.setTimeout(() => track("speed_changed", { speed: speedPick }, lessonId), 1000);
    return () => window.clearTimeout(id);
  }, [speedPick, lessonId]);
  useOnChange(buildUp, (on) => track("build_up_toggled", { on }, lessonId));
  useOnChange(`${clickOn}|${clickMode}`, () => track("click_toggled", { on: clickOn, mode: clickMode }, lessonId));

  return {
    doc, meta, proposal, status, local, replacement: local && !!audioUrl, title, videoUrl, credit, glbUrls, lessonId, endS, aspect, wide,
    error, setError, cast, trackId, canMesh, detections, setPanels, recoverVideo, phone, jump, stepBeat, loopTimes: loopRef.current,
    video, setVideo, timeRef, meshTimeRef, smoothTimeRef, displayTime, playing, setPlaying, play, pause, togglePlay, seek,
    structure, suggestion: proposal ? opening.structure.grid : null, editStructure, resetCounts, authored, countsFrom, oneUnsure, oneChecked, tapOne, nudgeOne, tryOne, alternates,
    eights, loop, setLoop, loopEight, here, hereCount, stepLoop, loopLen, setLoopLen, next, done, sameSpan,
    speed, speedPick, pickSpeed, cycleSpeed, nudgeSpeed, buildUp, setBuildUp, passes, setHoldSlow,
    clickOn, setClickOn, clickMode, setClickMode, clickVol, setClickVol, musicVol, setMusicVol, syncOffsetMs, setSyncOffset, showAnds, setShowAnds,
    multi, selected, chooseDancer, recoverDancer, pickerOpen, setPickerOpen, showEveryone, setShowEveryone,
    panels, maxPanels, bumped, toggleView, mirrored, setMirrored, trace, setTrace, follow, setFollow,
    absent, setAbsent,
    onRemoveFromMyLessons, onReportOrRemove,
  };
}

export type { LoopSpan };
