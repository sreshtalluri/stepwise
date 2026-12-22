"use client";

import { useEffect, useState } from "react";
import { useDeviceCounts } from "./useDeviceCounts";
import dynamic from "next/dynamic";
import LessonLoading from "../../components/LessonLoading";
import StateScreen from "../../components/StateScreen";
import { loadDeviceTiming, saveDeviceTiming } from "../../lib/deviceTiming";
import { localInput, setLocalInput } from "../../lib/localLesson";
import { MAX_SECONDS } from "../../lib/submit";
import { localKey, probeVideo, type VideoInfo } from "../../lib/video";
import { forgetAudio, localChannels } from "../../components/lesson/audioClock";
import type { MotionResult } from "../../lib/motion";

const LessonViewer = dynamic(() => import("../../components/LessonViewer"), { loading: () => <LessonLoading/> });
type Session = {
  id: string; url: string; song: string | null; title: string; metadata: VideoInfo; native: boolean;
};

export default function PracticePage() {
  const [lesson, setLesson] = useState<Session | null>(null);
  const [failure, fail] = useState("");
  const [counts, setCounts] = useState<MotionResult["proposed_counts"]>();
  const [listening, setListening] = useState(false);
  const [audio, setAudio] = useState<Awaited<ReturnType<typeof localChannels>> | null>(null);
  const refine = useDeviceCounts(audio, (result) => {
    if (lesson) saveDeviceTiming(lesson.id, result);
    setCounts(result);
    setAudio(null);
  });
  useEffect(() => {
    const input = localInput();
    if (!input) {
      fail("Choose your video again to practice. This browser keeps your timing and step edits, but never keeps a copy of the file.");
      return;
    }
    const ctrl = new AbortController();
    const url = URL.createObjectURL(input.video);
    const song = input.song ? URL.createObjectURL(input.song) : null;
    let worker: Worker | undefined;
    let timeout = 0;
    async function prepare() {
      const metadata = await probeVideo(url,ctrl.signal);
      if (ctrl.signal.aborted || !input) return;
      if (!metadata) return fail("This browser can’t play the video. Try an MP4 with H.264 video or make a cloud lesson to convert it.");
      if (metadata.durationS > MAX_SECONDS+.05) return fail("Choose a section up to three minutes long.");
      const id = await localKey(input.video) + (input.song ? "-" + await localKey(input.song) + "-" + input.offset : "");
      if (ctrl.signal.aborted) return;
      const native = !song && input.video.size > 64*1024*1024;
      const session = { id, url, song, title: input.video.name, metadata, native };
      // Large clips stream through the native player. A separate soundtrack
      // is already small, and is prepared before any playback can start.
      if (!song) setLesson(session);
      if (native) return;
      setListening(true);
      let channel;
      try {
        channel = await localChannels(url, song, metadata.durationS, input.offset);
      } catch {
        if (ctrl.signal.aborted) return;
        setListening(false);
        if (song) fail("The song couldn’t be read at that start time. Check the music file and its offset.");
        else setLesson({ ...session, native: true });
        return;
      }
      if (ctrl.signal.aborted) return;
      if (song) setLesson(session);
      if (process.env.NEXT_PUBLIC_DEVICE_COUNTS === "1" && metadata.durationS >= 3.5) {
        const saved = loadDeviceTiming(id, metadata.durationS);
        if (saved) {
          setCounts(saved);
          setListening(false);
          return;
        }
        setAudio(channel);
      }
      const finish = () => { clearTimeout(timeout); setListening(false); worker?.terminate(); };
      try {
        worker = new Worker(new URL("../../lib/quickPulse.worker.ts", import.meta.url), { type: "module" });
        worker.onmessage = (message) => {
          if (!ctrl.signal.aborted && message.data) setCounts(message.data);
          finish();
        };
        worker.onerror = finish;
        const samples = channel.samples.slice();
        worker.postMessage({ samples, sampleRate: channel.sampleRate }, [samples.buffer]);
        timeout = window.setTimeout(finish, 15000);
      } catch { finish(); }
    }
    void prepare().catch(() => {
      if (!ctrl.signal.aborted) fail("The video couldn’t open here. Try another file or make a cloud lesson.");
    });
    return () => {
      ctrl.abort();
      worker?.terminate();
      clearTimeout(timeout);
      for (const src of [url, song]) if (src) { URL.revokeObjectURL(src); forgetAudio(src); }
      // StrictMode can mount twice while opening. Release the file only
      // after a real navigation out of this player.
      if (location.pathname !== "/practice" && localInput() === input) setLocalInput(null);
    };
  }, []);

  if (failure) return <StateScreen pose="ready" title="Open a video" body={failure}
    action={{ label: "Choose a video", href: "/upload" }}/>;
  if (!lesson) return <LessonLoading/>;
  const status = listening ? <span className="st-job">Listening on this device…</span> :
    counts?.count_one_source === "detector" ? <span className="st-job" role="status">On device · Counts refined</span> :
    refine ?? <span className="st-job">{counts ? "On this device · Check count 1" : "On this device · Set the beat"}</span>;
  return <LessonViewer lessonId={lesson.id} title={lesson.title} videoUrl={lesson.url}
    audioUrl={lesson.song} local nativeAudio={lesson.native} doc={null} glbUrls={[]}
    meta={{ ...lesson.metadata, counts }} status={status}/>;
}
