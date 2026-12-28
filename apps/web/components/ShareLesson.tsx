"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy, Share, X } from "lucide-react";
import { track } from "../lib/analytics";
import { lessonKind, sharedLessonUrl, SAMPLE_ID } from "../lib/lessons";
import styles from "./ShareLesson.module.css";

type Surface = "player" | "library" | "options";

export async function copyLessonLink(id: string, surface: Surface, url: string) {
  try {
    await navigator.clipboard.writeText(url);
  } catch {
    return false;
  }
  track("link_copied", { surface, kind: lessonKind(id) }, id);
  return true;
}

function LinkDialog({ id, url, surface, close }: {
  id: string; url: string; surface: Surface; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [result, setResult] = useState<"idle" | "copied" | "manual">("idle");

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  async function copy() {
    if (await copyLessonLink(id, surface, url)) {
      setResult("copied");
    } else {
      input.current?.focus();
      input.current?.select();
      setResult("manual");
    }
  }

  return <dialog ref={dialog} className={styles.dialog} aria-label="Share lesson"
    onCancel={e => { e.preventDefault(); close(); }}
    onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div className={styles.body}>
      <header><h2>Share lesson</h2>
        <button type="button" className={styles.close} aria-label="Close" onClick={close}><X size={21}/></button>
      </header>
      <p>{id === SAMPLE_ID ? "Send this sample to a friend. They can practice right away." :
        "Anyone with this link can watch the video or request its removal. Your edits and progress stay on this device."}</p>
      <input ref={input} readOnly aria-label="Lesson link" value={url}
        onFocus={e => e.currentTarget.select()} onClick={e => e.currentTarget.select()}/>
      <button type="button" className={styles.copy} onClick={copy}>
        {result === "copied" ? <Check size={18}/> : <Copy size={18}/>}Copy link
      </button>
      <p role="status">{result === "copied" ? "Link copied. Paste it into a message." :
        result === "manual" ? "The link is selected. Hold it or use your keyboard to copy." : ""}</p>
    </div>
  </dialog>;
}

/** Native share must run during the tap. The system may hand off a URL
 * without confirming a message was sent, so count handoffs, never deliveries. */
export default function ShareLesson({ id, beforeShare, libraryTitle }: {
  id: string; beforeShare?: () => void; libraryTitle?: string;
}) {
  const [manual, setManual] = useState("");
  const busy = useRef(false);
  const library = libraryTitle !== undefined;
  const surface = library ? "library" : "player";

  async function share() {
    if (busy.current) return;
    beforeShare?.();
    const props = { surface, kind: lessonKind(id) };
    track("share_started", props, id);
    const url = sharedLessonUrl(id, location.origin);
    const data = { title: id === SAMPLE_ID ? "Side to side on Stepwise" : "Learn this dance on Stepwise", url };
    busy.current = true;
    try {
      if (navigator.share && (!navigator.canShare || navigator.canShare(data))) {
        await navigator.share(data);
        track("share_handoff", props, id);
        return;
      }
    } catch (error) {
      // Closing the system sheet should leave the clipboard untouched.
      if ((error as { name?: string } | null)?.name === "AbortError") return;
    } finally {
      busy.current = false;
    }
    setManual(url);
  }

  return <>
    <button type="button" className={library ? styles.library : "st-control st-share"}
      aria-label={library ? "Share lesson, " + libraryTitle : "Share lesson"} title="Share lesson" onClick={share}>
      <Share size={19}/>{!library && <span>Share</span>}
    </button>
    {manual && <LinkDialog id={id} url={manual} surface={surface} close={() => setManual("")}/>}
  </>;
}
