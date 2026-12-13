"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { CircleAlert, LoaderCircle, X } from "lucide-react";
import { LoadFailed, SiteNav } from "./StateScreen";
import { processing as copy } from "../lib/copy";
import { failedBody } from "../lib/flow";
import { timeRemaining, useJobStatus, type JobStatus } from "../lib/jobStatus";
import { inviteForTab, preview } from "../lib/preview";
import { forgetLesson } from "../lib/myLessons";
import LessonLoader from "./LessonLoader";

type Milestones = NonNullable<JobStatus["milestones"]>;

type Retry = { kind: "idle" | "sending" } | { kind: "error"; message: string; final: boolean };

export default function ProcessingScreen({ jobId }: { jobId: string }) {
  // Bumped after a retry is accepted, so the poll starts again.
  const [epoch, setEpoch] = useState(0);
  const feed = useJobStatus(jobId, 2000, epoch);
  const status = feed.kind === "ok" ? feed.status : null;
  const done = status?.state === "succeeded";
  const [retry, setRetry] = useState<Retry>({ kind: "idle" });

  const [invite, setInvite] = useState("");
  useEffect(() => { if (preview) setInvite(inviteForTab()); }, []);

  // Milestones only ride on live documents, so keep the latest of each.
  const [milestones, setMilestones] = useState<Milestones>({});
  const incoming = status?.milestones;
  useEffect(() => {
    if (incoming) setMilestones((prev) => ({ ...prev, ...incoming }));
  }, [incoming]);

  /**
   * POST /jobs/{id}/retry. The API allows two retries, then answers 409
   * retries_exhausted with its own sentence, shown as-is. Any other 409 means
   * the job is no longer failed (a retry from another tab), so just watch it.
   */
  async function sendRetry() {
    setRetry({ kind: "sending" });
    try {
      const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/retry`, {
        method: "POST", headers: preview ? { "X-Invite-Code": invite.trim() } : {},
      });
      const body = (await res.json().catch(() => null)) as { detail?: { error?: { code?: string; message?: string } } } | null;
      const error = typeof body?.detail === "object" ? body.detail.error : undefined;
      if (res.ok || (res.status === 409 && !error)) {
        if (preview) inviteForTab(invite.trim());
        setRetry({ kind: "idle" });
        setEpoch((e) => e + 1);
      } else if (error?.message) {
        setRetry({ kind: "error", message: error.message, final: error.code === "retries_exhausted" || error.code === "preview_ended" });
      } else {
        setRetry({ kind: "error", message: copy.retryFailed, final: false });
      }
    } catch {
      setRetry({ kind: "error", message: copy.retryFailed, final: false });
    }
  }


  const panel = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (feed.kind === "gone" && feed.status === 410) forgetLesson(jobId);
  }, [feed, jobId]);
  if (feed.kind === "gone") return <LoadFailed status={feed.status} lessonId={jobId}/>;
  const error = status?.state === "failed" ? status.error : null;
  const failure = retry.kind === "error" ? retry.message : error ? failedBody(error) : "";
  const retryable = !!error?.retryable && !(retry.kind === "error" && retry.final);
  const message = failure ? "Analysis stopped" : done ? "Opening 3D" :
    feed.kind === "unreachable" ? "Reconnecting…" : status?.state === "queued" ? "In the queue" :
    milestones.dancers != null ? "Building 3D" : milestones.counts ? "Finding dancers" : "Listening for beats";
  const percent = Math.min(100, Math.round(100 * (status?.progress ?? 0)));
  const remaining = feed.kind === "ok" ? timeRemaining(feed.status, feed.elapsedMs, feed.fromProgress) : null;
  const details = <div className="st-fields">
    <h2>{message}</h2>
    {failure ? <p role="alert">{failure}</p> : <>
      <progress aria-label="Analysis progress" value={percent} max={100}/>
      {remaining && <p>{remaining}</p>}
      <p>You can keep practicing while we work. We’ll add the counts and dancer views here as they’re ready.</p>
      <p>Save this page’s link to come back. Anyone with the link can see the video.</p>
    </>}
    {retryable && preview && <label>Invite code
      <input type="password" autoComplete="off" value={invite} onChange={e => setInvite(e.target.value)}/>
    </label>}
    {retryable && <button className="st-action" disabled={retry.kind === "sending" || (preview && !invite.trim())} onClick={sendRetry}>
      {retry.kind === "sending" ? copy.retrying : copy.retry}
    </button>}
    {failure && <Link href="/upload" className="st-link">Try another video</Link>}
  </div>;
  const progress = {
    done, milestones,
    message: <button className="st-job" onClick={() => panel.current?.showModal()}>
      {failure ? <CircleAlert size={14}/> : <LoaderCircle size={14}/>}
      {message} {percent > 0 && !failure && percent + "%"}
    </button>,
    fallback: <main className="fd st-wait-page">
      <SiteNav/>
      <div>{details}</div>
    </main>,
  };

  return <>
    <LessonLoader lessonId={jobId} progress={progress}/>
    <dialog className="st-dialog st-job-dialog" ref={panel} aria-label="Lesson progress">
      <div className="st-dialog-body">
        <header>
          <h3>Lesson progress</h3>
          <button className="st-icon" aria-label="Close" onClick={() => panel.current?.close()}><X size={18}/></button>
        </header>
        {done ? <p>Your lesson is ready.</p> : details}
        <button className="st-soft" onClick={() => panel.current?.close()}>Return to practice</button>
      </div>
    </dialog>
  </>;
}
