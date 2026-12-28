"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowRight, Check, ChevronRight, Clapperboard, FileVideo, Link2, LoaderCircle, Music2, Pause, Play, Upload, X } from "lucide-react";
import { inviteForTab, preview } from "../../lib/preview";
import { entryProps, track } from "../../lib/analytics";
import { recordOpened } from "../../lib/myLessons";
import { clipLink, tikTokPost } from "../../lib/clipLink";
import { marketing, upload as copy } from "../../lib/copy";
import { setLocalInput } from "../../lib/localLesson";
import { MAX_AUDIO_BYTES, MAX_DIRECT_BYTES, MAX_SECONDS, submitFile, submitLink } from "../../lib/submit";
import { clock } from "../../lib/transport";
import { frameSource, probeVideo, seekFrame, type VideoInfo } from "../../lib/video";
import { useHydrated } from "./useHydrated";
import "./import.css";

function TikTokOption({ url, id }: { url: string; id?: string }) {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => { request.current?.abort(); request.current = null; }, []);
  async function resolve() {
    if (request.current) return;
    setState("loading");
    const controller = request.current = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 10000);
    const post = await tikTokPost(url, controller.signal).catch(() => null);
    clearTimeout(timeout);
    if (request.current !== controller) return;
    request.current = null;
    if (post) router.push("/watch/tiktok/" + post);
    else setState("error");
  }
  const label = <><Play size={17}/> Practice with TikTok<ChevronRight size={18}/></>;
  return <div className="im-basic">
    {id ? <Link href={"/watch/tiktok/" + id} prefetch={false}>{label}</Link> :
      <button type="button" disabled={state === "loading"} onClick={resolve}>
        {state === "loading" ? "Opening TikTok…" : label}
      </button>}
    {state === "error" ? <p role="alert">TikTok couldn’t open this short link. Paste the full video URL or choose a file.</p> :
      <p>Use TikTok’s player with manual counts and approximate loops. Connects to TikTok. No invite needed.</p>}
  </div>;
}

function useUrl(file: File | null) {
  const [src,setSrc] = useState("");
  useEffect(() => {
    if (!file) { setSrc(""); return; }
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  },[file]);
  return src;
}

/** Let the learner hear a replacement beside the original picture before
 * starting a job. A positive offset means silence before the song starts. */
function Preview({ src, song, offset, duration }: { src: string; song: string; offset: number; duration: number }) {
  const clip = useRef<HTMLVideoElement>(null);
  const track = useRef<HTMLAudioElement>(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [issue, setIssue] = useState(false);
  // Release both players before the parent revokes the preview URLs. A
  // detached song can otherwise carry on playing over the new lesson.
  useLayoutEffect(() => {
    const video = clip.current, audio = track.current;
    if (video) video.src = frameSource(src);
    if (audio) audio.src = song;
    return () => {
      for (const media of [video, audio]) {
        if (!media) continue;
        media.pause();
        media.removeAttribute("src");
        media.load();
      }
    };
  }, [src, song]);
  useEffect(() => {
    const video = clip.current, audio = track.current;
    if (!video || !audio || !song) return;
    let raf = 0;
    function align() {
      if (!video || !audio) return;
      const t = video.currentTime - offset;
      if (t < 0) {
        // Prime in the user's play gesture, stay silent until the offset.
        audio.volume = 0;
        audio.muted = true;
        if (video.paused) audio.pause();
        return;
      }
      if (t >= audio.duration) { audio.pause(); return; }
      if (audio.readyState >= 1 && Math.abs(audio.currentTime-t) > .065) audio.currentTime = t;
      audio.volume = 1;
      audio.muted = false;
      if (video.paused) audio.pause();
      else if (audio.paused) void audio.play().catch((e) => { if (e.name !== "AbortError") setIssue(true); });
    }
    const frame = () => { align(); if (!video.paused) raf = requestAnimationFrame(frame); };
    const start = () => { cancelAnimationFrame(raf); frame(); };
    video.addEventListener("play",start);
    video.addEventListener("pause",align);
    video.addEventListener("seeked",align);
    frame();
    return () => {
      cancelAnimationFrame(raf);
      video.removeEventListener("play",start);
      video.removeEventListener("pause",align);
      video.removeEventListener("seeked",align);
    };
  },[song,offset]);
  function toggle() {
    const video = clip.current;
    const audio = track.current;
    if (!video) return;
    if (!video.paused) { video.pause(); audio?.pause(); return; }
    setIssue(false);
    if (video.ended) video.currentTime = 0;
    if (song && audio) {
      audio.muted = video.currentTime < offset;
      audio.currentTime = Math.max(0, video.currentTime - offset);
      void audio.play().catch((e) => { if (e.name !== "AbortError") setIssue(true); });
    }
    void video.play().catch(() => setIssue(true));
  }
  return <div className="im-preview">
    <video muted={!!song} ref={clip} playsInline preload="metadata" aria-label="Selected clip"
      onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
      onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}/>
    {song && <audio ref={track} preload="metadata"/>}
    <div>
      <button type="button" aria-label={playing ? "Pause preview" : "Play preview"} onClick={toggle}>
        {playing ? <Pause size={17} fill="currentColor"/> : <Play size={17} fill="currentColor"/>}
      </button>
      <input type="range" aria-label="Preview position" min={0} max={duration} value={time} step={.01}
        onInput={(e) => { if (clip.current) seekFrame(clip.current, e.currentTarget.valueAsNumber); setTime(e.currentTarget.valueAsNumber); }}/>
      <span>{clock(time)} / {clock(duration)}</span>
    </div>
    {issue && <p role="alert">This browser couldn’t preview the soundtrack.</p>}
  </div>;
}

export default function ImportDesk({ compact = false }: { compact?: boolean }) {
  const hydrated = useHydrated();
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const music = useRef<HTMLInputElement>(null);
  const modal = useRef<HTMLDialogElement>(null);
  const linkInput = useRef<HTMLInputElement>(null);
  const [file,setFile] = useState<File | null>(null);
  const [song,setSong] = useState<File | null>(null);
  const [offset,setOffset] = useState("0");
  const [link,setLink] = useState("");
  const [mode,setMode] = useState<"file"|"link"|null>(null);
  const [invite, setInvite] = useState("");
  const [info, setInfo] = useState<VideoInfo | null | undefined>();
  const [error, setError] = useState("");
  const [progress,setProgress] = useState<number | null>(null);
  const [drag,setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const [cloudEnd,setCloudEnd] = useState(false);
  const cancel = useRef<AbortController | null>(null);
  const videoUrl = useUrl(file);
  const songUrl = useUrl(song);
  const source = clipLink(link);
  const code = preview || mode === "link";
  const id = compact ? "intro" : "add";
  const invalidSong = !!song && (song.size > MAX_AUDIO_BYTES || !Number.isFinite(Number(offset)) ||
    Number(offset)<-3600 || (info && Number(offset)>=info.durationS));
  const invalidFile = file && (!file.type.startsWith("video/") && !/\.(mp4|m4v|mov|3gp|webm|mkv|avi)$/i.test(file.name) ?
    copy.errors.wrongType : info && info.durationS > MAX_SECONDS+.05 ? copy.errors.tooLong : "");
  const sizeIssue = file && file.size > MAX_DIRECT_BYTES ? copy.errors.tooLargeDirect : "";
  const issue = invalidFile || (invalidSong ? song!.size > MAX_AUDIO_BYTES ? copy.errors.audioTooLarge : "Choose a music start time inside the video." : "");
  useEffect(() => {
    track("landing_viewed", { page: compact ? "home" : "upload", ...entryProps() });
  }, [compact]);
  useEffect(() => {
    setInvite(inviteForTab());
    // A paste into the server-rendered input may precede React's listeners.
    // Adopt the visible value so the submit button and the field agree.
    const pasted = linkInput.current?.value;
    if (pasted) setLink(pasted);
    return () => cancel.current?.abort();
  },[]);
  useEffect(() => {
    if (!mode) return;
    if (compact) {
      document.dispatchEvent(new Event("cancel-demo"));
      modal.current?.showModal();
    }
    if (!preview) return;
    const ctrl = new AbortController();
    void fetch("/api/health", { cache:"no-store", signal:ctrl.signal })
      .then((r) => r.ok ? r.json() : null)
      .then((h) => { if (h?.preview_until) setCloudEnd(h.preview_until*1000 < Date.now()); })
      .catch(() => {});
    return () => ctrl.abort();
  },[mode, compact]);
  useEffect(() => {
    if (!videoUrl) return;
    const ctrl = new AbortController();
    void probeVideo(videoUrl,ctrl.signal).then((m) => { if (!ctrl.signal.aborted) setInfo(m); });
    return () => ctrl.abort();
  },[videoUrl]);

  const reset = () => {
    cancel.current?.abort();
    setBusy(false); setError(""); setProgress(null);
  };
  const close = () => {
    reset();
    modal.current?.close();
    setMode(null); setFile(null); setInfo(undefined); setSong(null); setOffset("0");
  };
  function choose(next?: File) {
    if (!next) return;
    reset(); setMode("file"); setFile(next); setInfo(undefined); setSong(null); setOffset("0");
  }
  function openLink() {
    if (!source) {
      setError("Paste a link to one TikTok, YouTube video, Short or Instagram Reel.");
      linkInput.current?.focus();
      return;
    }
    reset();setMode("link");
  }
  async function create() {
    if (busy || issue || (mode === "file" && sizeIssue)) return;
    if (code && !invite.trim()) { setError("Enter the invite code to process a video in the cloud."); return; }
    reset();
    setBusy(true);
    const c = new AbortController();
    cancel.current = c;
    if (mode==="file") setProgress(0);
    const result = mode==="file" && file ? await submitFile(file,{
      audio:song ?? undefined,audioOffsetS:Number(offset),invite:invite.trim(),signal:c.signal,
      onProgress:n => {if (!c.signal.aborted) setProgress(n);},
    }) : source ? await submitLink(source.url,invite.trim(),c.signal) : null;
    if (c.signal.aborted) return;
    if (result && "jobId" in result) {
      if (code) inviteForTab(invite.trim());
      recordOpened({ id: result.jobId, title: "Preparing lesson", durationS: info?.durationS ?? 0, dancers: 0, pending: true });
      modal.current?.close();
      router.push("/job/"+encodeURIComponent(result.jobId));
      return;
    }
    setBusy(false);
    setProgress(null);
    setError(result?.error ?? "Check the video link and try again.");
  }
  function local() {
    if (!file || busy || issue) return;
    setLocalInput({video:file, song:song ?? undefined, offset:Number(offset)});
    modal.current?.close();
    router.push("/practice");
  }
  const upload = () => input.current?.click();
  const chooseSong = () => music.current?.click();
  const fileButton = <button className="im-upload" type="button" onClick={upload} disabled={!hydrated || busy}
    data-drop={drag} onDragOver={(e) => { e.preventDefault();setDrag(true); }} onDragLeave={() => setDrag(false)}
    onDrop={(e) => { e.preventDefault();setDrag(false);choose(e.dataTransfer.files?.[0]); }}>
    <Upload size={21}/><span>{drag ? "Drop your video" : "Choose a video"}</span><ChevronRight size={19}/>
  </button>;
  const linkForm = <form className="im-link" onSubmit={(e) => {e.preventDefault();openLink();}}>
    <Link2 size={20}/>
    <input type="text" inputMode="url" ref={linkInput} aria-label={copy.link.label} placeholder="Paste a video link"
      autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={8192} autoComplete="off"
      value={link} onChange={(e) => { setLink(e.target.value); setError(""); }}/>
    <button type="submit" disabled={!hydrated || !link.trim()} aria-label="Use video link"><ArrowRight size={21}/></button>
  </form>;
  const entry = <div className="im-entry" aria-busy={!hydrated}>
    {!hydrated && <span className="sr-only" role="status">Loading video controls</span>}
    {fileButton}
    <div className="im-or"><span/>or<span/></div>
    {linkForm}
    <p>TikTok, YouTube, Shorts and Instagram Reels</p>
    <p className="im-gate">{preview ? "Cloud lessons by invite. Try a file on your device for free." : "Link imports by invite. Video files are open to everyone."}</p>
    {error && !mode && <p className="im-error" role="alert">{error}</p>}
  </div>;
  const setup = <div className="im-setup">
    <header>
      <h2 id={id + "-label"}>{mode === "link" ? "From " + (source?.platform ?? "a video link") : "Your video"}</h2>
      <button type="button" className="im-exit" aria-label="Close setup" onClick={close}><X size={20}/></button>
    </header>
    {mode === "file" && file ? <>
      <div className="im-file">
        <FileVideo size={19}/><span>{file.name}</span>
        <button disabled={busy} onClick={upload}>Change</button>
      </div>
      {info && !invalidFile && !busy && <Preview key={videoUrl + songUrl} src={videoUrl} song={songUrl}
        duration={info.durationS} offset={Number(offset) || 0}/>}
      {info === null && !invalidFile && <p>
        This browser can’t play the file. Tap <b>Change</b> and try an H.264 MP4 for on-device practice.
        {!cloudEnd && !sizeIssue && " A cloud lesson can try converting this video."}
      </p>}
      {!invalidFile && !busy && <div className="im-song">
        <div>
          <Music2 size={17}/><span>{song ? song.name : "Video sound"}</span>
          <button onClick={song ? () => setSong(null) : chooseSong}>{song ? "Use video sound" : "Add a song"}</button>
        </div>
        {song && <>
          <label htmlFor={id+"-offset"}>Song offset in seconds <input value={offset} type="number" step=".01" max="180" min="-3600"
            id={id+"-offset"} onChange={(e) => setOffset(e.target.value)}/></label>
          <p>Use a positive number to delay the music, or a negative number to skip the start of the song. Play to check the match.</p>
        </>}
      </div>}
    </> : mode === "link" && <>
      <div className="im-url"><Link2 size={17}/><span>{source?.url}</span><button disabled={busy} onClick={close}>Edit</button></div>
      <p>{copy.link.rights}</p>
      <p>Imports depend on the platform. For a private or unavailable post, choose a file you have permission to use.</p>
    </>}
    {issue && <p className="im-error" role="alert">{issue}</p>}
    {busy ? <div className="im-sending" role="status">
      <b><LoaderCircle size={17}/>{progress == null ? "Fetching the video…" : progress >= 100 ? "Preparing your clip…" : "Uploading · " + progress + "%"}</b>
      <progress max={100} value={progress != null && progress < 100 ? progress : undefined}/>
      <button onClick={reset}>Cancel</button>
    </div> : !issue && <>
      {mode==="file" && <p>{copy.rights} Use music you can share.</p>}
      {sizeIssue || cloudEnd ? <p>{sizeIssue || "Cloud testing has ended. On-device practice is still available."}</p> :
        <form className="im-cloud" onSubmit={(e) => {e.preventDefault();void create();}}>
          <b>Full lesson</b>
          <p>{code ? "With an invite, " : ""}{code ? "get" : "Get"} beat detection, a practice plan for each routine and estimated 3D angles. Anyone with the lesson link can view it.</p>
          {code && <label>Invite code<input type="password" required autoComplete="off" maxLength={160} spellCheck={false} value={invite}
            onChange={(e) => {setInvite(e.target.value);setError("");}}/></label>}
          <button className="im-main" type="submit">Create cloud lesson<ArrowRight size={18}/></button>
        </form>}
      {error && <p role="alert" className="im-error">{error}</p>}
      {mode==="file" && info && <div className="im-basic">
        <button onClick={local}><Clapperboard size={17}/> Practice on this device<ChevronRight size={18}/></button>
        <p>Keep your file here. {file && file.size > 64*1024*1024 && !song ? "Tap the beat" : "Check the estimated tempo"}, loop counts and change speed. No invite or upload.</p>
      </div>}
      {mode==="link" && <>
        {source?.platform === "TikTok" && <TikTokOption key={source.url} url={source.url} id={source.tiktok}/>}
        {source?.youtube && <div className="im-basic">
          <Link href={"/watch/"+source.youtube} prefetch={false}><Play size={17}/> Practice with YouTube<ChevronRight size={18}/></Link>
          <p>Use the YouTube player with manual counts and loops. Opens YouTube’s embed. No invite needed.</p>
        </div>}
        <button className="im-file-instead" onClick={upload}>Choose a video file instead</button>
      </>}
    </>}
  </div>;

  return <div className="import-desk">
    <input ref={input} type="file" accept="video/*,.mkv,.mov,.mp4,.webm,.m4v" hidden aria-label="Choose video file"
      onChange={(e) => {choose(e.target.files?.[0]);e.target.value="";}}/>
    <input ref={music} type="file" accept="audio/*,.m4a,.wav,.mp3,.aac,.flac" hidden aria-label="Choose music file"
      onChange={(e) => {setSong(e.target.files?.[0] ?? null);setOffset("0");e.target.value="";}}/>
    {(compact || !mode) && entry}
    {compact ? <dialog ref={modal} className="im-modal" aria-labelledby={id+"-label"} onCancel={(e) => {e.preventDefault(); close();}}
      onClick={(e) => { if (e.target === e.currentTarget && !busy) close(); }}>{mode && setup}</dialog> : mode && setup}
    {!mode && <div className="im-facts">{marketing.hero.facts.map(fact => <span key={fact}><Check size={15}/>{fact}</span>)}</div>}
  </div>;
}
