"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Clapperboard, Clock3, Play, X } from "lucide-react";
import { LESSONS, SAMPLE_ID } from "../../lib/lessons";
import { myLessons as copy } from "../../lib/copy";
import { forgetLesson, listMyLessons, type SavedLesson } from "../../lib/myLessons";
import { SiteNav } from "../../components/StateScreen";
import ShareLesson from "../../components/ShareLesson";
import s from "./lessons.module.css";

export default function MyLessonsPage() {
  const [list, setList] = useState<SavedLesson[] | null>(null);
  const [remove, setRemove] = useState("");
  useEffect(() => {
    const read = () => setList(listMyLessons());
    read();
    window.addEventListener("storage", read);
    window.addEventListener("pageshow", read);
    return () => {
      window.removeEventListener("storage", read);
      window.removeEventListener("pageshow", read);
    };
  }, []);
  const fmtDate = (ms: number) =>
    new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  return <>
    <div className="fd"><SiteNav to="add"/></div>
    <main className={"wrap app-screen " + s.page}>
      <h1>{copy.title}</h1>
      <p>{copy.subtitle}</p>
      {list === null && <p role="status">Opening your lessons…</p>}
      {list?.length === 0 && <div className={s.empty}>
        <Clapperboard size={30}/>
        <div>
          <h2>No saved lessons yet</h2>
          <p>Open a lesson link or <Link href="/upload">add a video</Link>. For on-device practice, choose the same file again to resume.</p>
        </div>
      </div>}
      {!!list?.length && <>
        <ul className={s.list}>
          {list.map((l) => <li key={l.id}>
            <div className={s.item}>
              <Link href={"/" + (l.pending ? "job" : "lesson") + "/" + encodeURIComponent(l.id)}
                className={s.open} prefetch={false}>
                {l.thumb ? <img src={l.thumb} alt="" className={s.thumb}/> :
                  <span className={s.thumb} aria-hidden>{l.pending ? <Clock3/> : <Play/>}</span>}
                <span>
                  <b>{l.title}</b>
                  <span className="meta">
                    {l.durationS > 0 && copy.duration(l.durationS) + " · "}
                    {l.pending ? "Open progress" : l.dancers ? copy.dancers(l.dancers) : "Video practice"}
                  </span>
                  <span className="meta">{copy.opened} {fmtDate(l.lastOpened)}</span>
                </span>
              </Link>
              <div className={s.actions}>
                {!l.pending && !l.id.startsWith("local-") &&
                  <ShareLesson id={l.id} libraryTitle={l.title + ", " + fmtDate(l.lastOpened)}/>}
                <button className={s.remove} aria-expanded={remove === l.id} title={copy.remove}
                  aria-label={copy.remove + ", " + l.title + ", " + fmtDate(l.lastOpened)}
                  onClick={() => setRemove(remove === l.id ? "" : l.id)}><X size={18}/></button>
              </div>
            </div>
            {remove === l.id && <div className={s.confirm}>
              <p>{copy.removeNote}</p>
              <button onClick={() => { forgetLesson(l.id); setRemove(""); setList(listMyLessons()); }}>Forget lesson</button>
              <button onClick={() => setRemove("")}>Cancel</button>
            </div>}
          </li>)}
        </ul>
      </>}
      <section className={s.sample}>
        <h2>Practice a sample</h2>
        <Link href={"/lesson/"+SAMPLE_ID} className={s.open} prefetch={false}>
          <img src="/sample/side-to-side.webp" alt="" className={s.thumb}/>
          <span><b>{LESSONS[SAMPLE_ID].title}</b>
            <span className="meta">24 counts · 100 bpm</span>
            <span className="meta">Original animation · 3D views</span>
          </span>
          <ArrowUpRight size={21}/>
        </Link>
      </section>
    </main>
  </>;
}
