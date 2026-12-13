import { useEffect, useMemo, useRef, useState } from "react";
import { bookKey, editCut, editedSteps, readBook, stepKey, writeBook, type Notebook } from "../../lib/notebook";
import { wasForgotten } from "../../lib/myLessons";
import { SAMPLE_ID } from "../../lib/lessons";
import { sampleSteps } from "../../lib/sample";
import { projectedTrack } from "../../lib/performers";
import { measureMotion, stepAt, suggestSteps, type Detail } from "../../lib/practicePlan";
import { fromSeconds } from "../../lib/transport";
import type { Lesson } from "../LessonViewer";

export type Practice = ReturnType<typeof useSteps>;

/** Track changes, motion arriving and beat edits can all alter the suggested
 * list. A time, unlike a step number, survives all three. The old beat-only
 * notebook belongs to the first lead if the job delivered dancers later. */
export function useSteps(l: Lesson) {
  const { doc, detections, trackId, selected, lessonId, endS, structure: { grid } } = l;
  const key = bookKey(lessonId, trackId);
  const [books, setBooks] = useState<Record<string, Notebook>>({});
  const [saveError, setSaveError] = useState(false);
  const earlierKey = bookKey(lessonId, null);
  const lead = l.cast.routines[0]?.lead;
  const stored = useMemo(() => {
    const saved = readBook(key, endS);
    if (lead === trackId && !saved.cuts && saved.resume == null && !saved.learned.length && !Object.keys(saved.names).length) {
      const early = readBook(earlierKey, endS);
      if (early.cuts || early.resume != null || early.learned.length || Object.keys(early.names).length) return early;
    }
    return saved;
  }, [key, endS, lead, trackId, earlierKey]);
  const book = books[key] ?? stored;
  function update(patch: Partial<Notebook>) {
    const next = { ...book, ...patch };
    setBooks((all) => ({ ...all, [key]: next }));
    setSaveError(!writeBook(key, next));
  }

  const frames = useMemo(() => {
    if (trackId == null) return [];
    const track = detections?.dancers.some((d) => d.id === trackId) ? detections :
      doc ? projectedTrack(doc, selected) : null;
    return measureMotion(track, trackId);
  }, [doc, detections, trackId, selected]);
  const sample = lessonId === SAMPLE_ID;
  const plan = useMemo(() => sample ? {
    steps: sampleSteps(book.detail, endS), motion: true, trimmed: false,
  } : suggestSteps(grid, endS, frames, book.detail, book.intro),
    [grid, endS, frames, book.detail, book.intro, sample]);
  const steps = useMemo(() => editedSteps(book, plan.steps, frames), [book, plan, frames]);
  const learned = useMemo(() => new Set(book.learned), [book.learned]);
  const progress = useMemo(() => steps.reduce((a, s) => a + Number(learned.has(stepKey(s))), 0), [steps, learned]);
  const [start, end] = l.loopTimes ?? [-1, -1];
  const single = useMemo(() => steps.findIndex((s) => Math.abs(s.start - start) < 0.002 &&
    Math.abs(s.end - end) < 0.002), [steps, start, end]);
  const joined = useMemo(() => steps.findIndex((s, i) => i > 0 && Math.abs(steps[i - 1].start - start) < 0.002 &&
    Math.abs(s.end - end) < 0.002), [steps, start, end]);
  const active = Math.max(single, joined);
  const index = active >= 0 ? active : stepAt(steps, l.displayTime);
  const current = steps[index];
  const resume = book.resume != null ? stepAt(steps, book.resume) : null;

  // Save the latest point when the tab is hidden, avoiding storage writes per frame.
  const recent = useRef({ key, book, active });
  recent.current = { key, book, active };
  const { video, timeRef } = l;
  useEffect(() => {
    const save = () => {
      const item = recent.current;
      if (wasForgotten(lessonId)) return;
      if (item.active < 0 && timeRef.current > 0.4 && timeRef.current < endS - 0.4) {
        writeBook(item.key, { ...item.book, resume: timeRef.current });
      }
    };
    const onHide = () => { if (document.hidden) save(); };
    document.addEventListener("visibilitychange", onHide);
    video?.addEventListener("pause", save);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      video?.removeEventListener("pause", save);
      save();
    };
  }, [video, timeRef, endS, lessonId]);

  function practice(i = index, play = true, join = false) {
    const step = steps[i];
    if (!step) return;
    update({ resume: step.start });
    const a = join && i > 0 ? steps[i - 1].start : step.start;
    l.setLoop(fromSeconds(grid, a, step.end), { play, via: "step" });
  }

  function mark(i: number, next = false) {
    const step = steps[i];
    if (!step) return;
    const done = new Set(learned);
    const k = stepKey(step);
    if (!next && done.has(k)) done.delete(k);
    else done.add(k);
    const target = steps[i + 1];
    update({ learned: Array.from(done), ...(next ? { resume: target?.start ?? 0 } : {}) });
    if (!next) return;
    if (!target) {
      l.pause();
      l.setLoop(null);
      l.seek(0);
    } else {
      l.setLoop(fromSeconds(grid, target.start, target.end), { play: true, via: "step" });
    }
  }

  function changeDetail(detail: Detail) {
    update({ detail, cuts: undefined });
    if (active >= 0) l.setLoop(null);
  }
  function edit(i: number, op: Parameters<typeof editCut>[2], at: number) {
    const cuts = editCut(steps, i, op, at, endS);
    if (!cuts) return false;
    update({ cuts, resume: cuts[i] });
    l.setLoop(fromSeconds(grid, cuts[i], cuts[i + 1]), { via: "step" });
    return true;
  }
  function rename(i: number, title: string) {
    update({ names: { ...book.names, [stepKey(steps[i])]: title.trim().slice(0, 60) } });
  }

  return { book, steps, index, current, progress, learned, resume, active, joined: joined >= 0,
    sample, motion: plan.motion, trimmed: plan.trimmed, saveError, practice, edit, mark, changeDetail, rename,
    includeAll: (intro: boolean) => update({ intro }), reset: () => changeDetail(book.detail) };
}
