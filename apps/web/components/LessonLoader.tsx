"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { sourceTag } from "../lib/analytics";
import LessonViewer from "./LessonViewer";
import RemoveLessonDialog from "./RemoveLessonDialog";
import LessonLoading from "./LessonLoading";
import { LoadFailed } from "./StateScreen";
import { LESSONS, lessonSource, parseCredit, type Credit } from "../lib/lessons";
import { captureThumb, forgetLesson, hasThumb, recordOpened } from "../lib/myLessons";
import { lesson as lessonCopy } from "../lib/copy";
import { earlyProposal, isDetections, type Detections } from "../lib/flow";
import { fetchLessonDoc, forgetLessonDoc, loadLessonDoc, type DocLoad } from "../lib/lessonDoc";
import { localClipUrl, releaseClip, type JobStatus } from "../lib/jobStatus";
import { probeVideo, type VideoInfo } from "../lib/video";

type Progress = {
  done: boolean;
  milestones: NonNullable<JobStatus["milestones"]>;
  message: React.ReactNode;
  fallback: React.ReactNode;
};
type EarlyVideo = VideoInfo & { url: string };

/** A link or a reload uses the prepared video. A local object URL can be
 * faster on the original upload but expires on reload. Probe before use.
 * Keep that URL stable once playback has begun, even after processing. */
function useEarlyVideo(id: string, url: string, enabled: boolean) {
  const [video, setVideo] = useState<EarlyVideo | null>(null);
  useEffect(() => {
    if (!enabled || video) return;
    const ctrl = new AbortController();
    let timer = 0;
    const read = async (attempt: number) => {
      const local = attempt === 0 && localClipUrl(id);
      const src = local || url;
      const meta = await probeVideo(src, ctrl.signal, local ? 2300 : 12000);
      if (ctrl.signal.aborted) return;
      if (meta) setVideo({ url: src, ...meta });
      else if (local) { releaseClip(id); void read(1); }
      else if (attempt < 6) timer = window.setTimeout(() => void read(attempt + 1), attempt * 1200 + 1000);
    };
    void read(0);
    return () => { ctrl.abort(); clearTimeout(timer); };
  }, [id, url, enabled, video]);
  useEffect(() => () => {
    // A deferred release lets StrictMode mount, clean up and immediately
    // remount before a probe has finished. Active pages retain their file.
    if (video?.url.startsWith("blob:")) releaseClip(id);
  }, [id, video]);
  return video;
}

function useDetections(url: string | null, processing: boolean) {
  const [data, setData] = useState<Detections | null>(null);
  useEffect(() => {
    if (!url || data) return;
    const ctrl = new AbortController();
    let timer = 0;
    async function read(attempt: number) {
      try {
        const response = await fetch(url!, { cache: "no-store", signal: ctrl.signal });
        if (response.status === 410 || (!processing && response.status === 404)) return;
        if (!response.ok) throw new Error("Detection data unavailable");
        const body: unknown = await response.json();
        if (!ctrl.signal.aborted && isDetections(body)) setData(body);
      } catch {
        // The first Volume read can race the milestone. Older lessons still
        // work by projecting the observed joints of the selected model.
        if (!ctrl.signal.aborted && attempt < 3) timer = window.setTimeout(() => void read(attempt + 1), (attempt + 1) * 1500);
      }
    }
    void read(0);
    return () => { ctrl.abort(); clearTimeout(timer); };
  }, [url, processing, data]);
  return [data, setData] as const;
}

export default function LessonLoader({ lessonId, progress }: { lessonId: string; progress?: Progress }) {
  const source = useMemo(() => lessonSource(lessonId), [lessonId]);
  const [load, setLoad] = useState<DocLoad | null>(null);
  const [reporting, setReporting] = useState(false);
  const [credit, setCredit] = useState<Credit | null | undefined>(source.creditUrl ? undefined : null);
  const router = useRouter();
  const isExample = Object.hasOwn(LESSONS, lessonId);
  const done = !progress || progress.done;
  const preview = useEarlyVideo(lessonId, source.videoUrl, !done);
  const doc = load?.kind === "ok" ? load.doc : null;
  const status = load?.kind === "error" ? load.status : null;
  const detectUrl = !isExample && (done || progress.milestones.dancers != null) ?
    "/api/jobs/" + encodeURIComponent(lessonId) + "/detections" : null;
  const [detections, setDetections] = useDetections(detectUrl, !done);
  const refreshDancer = useCallback(async (id: number) => {
    // Keep the player and its audio clock mounted. Only swap in a complete
    // document that actually contains the requested model.
    const [next, points] = await Promise.all([
      fetchLessonDoc(source.docUrl),
      detectUrl && fetch(detectUrl, { cache: "no-store" })
        .then((res) => res.ok ? res.json() : null).catch(() => null),
    ]);
    if (next.kind === "error") {
      if (next.status === 410) setLoad(next);
      return false;
    }
    if (!next.doc.persons.some((p) => p.track_id === id)) return false;
    if (points && isDetections(points)) setDetections(points);
    setLoad(next);
    return true;
  }, [source.docUrl, detectUrl, setDetections]);
  const meta = useMemo(() => preview ? {
    ...preview, counts: earlyProposal(progress?.milestones.counts, preview.durationS),
  } : undefined, [preview, progress?.milestones.counts]);

  useEffect(() => {
    if (!done) return;
    let cancelled = false;
    loadLessonDoc(source.docUrl).then((next) => {
      if (cancelled) return;
      forgetLessonDoc(source.docUrl);
      setLoad(next);
    });
    return () => { cancelled = true; };
  }, [source.docUrl, done]);

  useEffect(() => {
    if (!source.creditUrl) return;
    const ctrl = new AbortController();
    fetch(source.creditUrl, { signal: ctrl.signal })
      .then((res) => res.ok ? res.json() : null)
      .catch(() => null)
      .then((c) => { if (!ctrl.signal.aborted) setCredit(parseCredit(c)); });
    return () => ctrl.abort();
  }, [source.creditUrl]);

  const title = source.title ?? (credit ? lessonCopy.creditTitle(credit) : lessonCopy.load.jobTitle);
  const dancers = Math.max(detections?.dancers.length ?? 0, doc?.persons.length ?? 0, progress?.milestones.dancers ?? 0);
  const durationS = preview?.durationS ?? doc?.source_video.duration_s ?? 0;
  useEffect(() => {
    if (isExample) return;
    if (status === 410) { forgetLesson(lessonId); return; }
    if (status === 409 && !progress) {
      const via = sourceTag(location.search);
      router.replace("/job/" + encodeURIComponent(lessonId) + (via ? "?via=" + via : ""));
      return;
    }
    if (credit === undefined || !durationS) return;
    recordOpened({ id: lessonId, title, durationS, dancers, ...(!doc ? { pending: true } : {}) });
    if (doc && !hasThumb(lessonId)) captureThumb(lessonId, source.videoUrl);
    // Progress text is allowed to update without moving the item in history.
  }, [isExample, lessonId, title, credit, source.videoUrl, doc, dancers, durationS, status, router, !!progress]);

  if (status != null && (status === 410 || status === 404 || !preview)) {
    if (status === 409 && !progress) return <LessonLoading/>;
    return <LoadFailed status={status} lessonId={lessonId}/>;
  }
  if (!preview && !doc) return progress?.fallback ?? <LessonLoading/>;
  return <>
    <LessonViewer key={lessonId} doc={doc} meta={meta} lessonId={lessonId} title={title}
      videoUrl={preview?.url ?? source.videoUrl} audioUrl={doc ? source.audioUrl : null}
      nativeAudio={!doc && !preview?.url.startsWith("blob:")} detections={detections}
      refreshDancer={doc && !isExample ? refreshDancer : undefined}
      credit={credit ?? null} glbUrls={doc ? source.glbUrls(doc) : []}
      status={status != null ? <button className="st-job" onClick={() => location.reload()}>Couldn’t load 3D. Retry</button> :
        doc ? undefined : progress?.message}
      onRemoveFromMyLessons={isExample ? undefined : () => {
        forgetLesson(lessonId);
        router.push("/lessons");
      }}
      onReportOrRemove={isExample ? undefined : () => setReporting(true)}
    />
    {!isExample && <RemoveLessonDialog jobId={lessonId} open={reporting} onClose={() => setReporting(false)}/>}
  </>;
}
