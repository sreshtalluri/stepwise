import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { blankBook, bookKey, editCut, editedSteps, noteStep, readBook, stepKey, writeBook, type Notebook } from "../../lib/notebook";
import { wasForgotten } from "../../lib/myLessons";
import { SAMPLE_ID } from "../../lib/lessons";
import { sampleSteps } from "../../lib/sample";
import { projectedTrack } from "../../lib/performers";
import { measureMotion, stepAt, suggestSteps, type Detail } from "../../lib/practicePlan";
import { fromSeconds } from "../../lib/transport";
import type { Lesson } from "../LessonViewer";

export type Practice = ReturnType<typeof useSteps>;

const empty = blankBook();
type BookEntry = { book: Notebook; saveError: boolean };

/** Track changes, motion arriving and beat edits can all alter the suggested
 * list. A time, unlike a step number, survives all three. The old beat-only
 * notebook belongs to the first lead if the job delivered dancers later. */
export function useSteps(l: Lesson) {
  const { doc, detections, trackId, selected, lessonId, endS, structure: { grid } } = l;
  const key = bookKey(lessonId, trackId);
  const earlierKey = bookKey(lessonId, null);
  const [books, setBooks] = useState<Record<string, BookEntry>>({});
  const latest = useRef(books);
  const lead = l.cast.routines[0]?.lead;
  const stored = useMemo(() => readBook(key), [key]);
  const storedEarly = useMemo(() => key === earlierKey ? null : readBook(earlierKey), [key, earlierKey]);
  const early = books[earlierKey]?.book ?? storedEarly;
  const inherited = early && trackId === (early.firstLead ?? lead) ? early : null;
  const initial = stored ?? inherited ?? empty;
  const book = books[key]?.book ?? initial;
  const saveError = books[key]?.saveError ?? (!!inherited && !!books[earlierKey]?.saveError);

  const save = useCallback((id: string, initial: Notebook, patch: (current: Notebook) => Partial<Notebook>) => {
    if (wasForgotten(lessonId)) return;
    const current = latest.current[id]?.book ?? initial;
    const book = { ...current, ...patch(current) };
    latest.current = { ...latest.current, [id]: { book, saveError: !writeBook(id, book) } };
    setBooks(latest.current);
  }, [lessonId]);

  useEffect(() => {
    if (early && lead != null && early.firstLead == null) save(earlierKey, early, () => ({ firstLead: lead }));
  }, [early, lead, earlierKey, save]);

  function update(patch: (current: Notebook) => Partial<Notebook>) {
    save(key, initial, patch);
  }

  const track = useMemo(() => {
    if (trackId == null) return null;
    return detections?.dancers.some((d) => d.id === trackId) ? detections :
      doc ? projectedTrack(doc, selected) : null;
  }, [doc, detections, trackId, selected]);
  const frames = useMemo(() => measureMotion(track, trackId), [track, trackId]);
  const sample = lessonId === SAMPLE_ID;
  const plan = useMemo(() => sample ? {
    steps: sampleSteps(book.detail, endS), motion: true, trimmed: false,
  } : suggestSteps(grid, endS, frames, book.detail, book.intro),
    [grid, endS, frames, book.detail, book.intro, sample]);
  const steps = useMemo(() => editedSteps(book, plan.steps, frames, endS), [book, plan, frames, endS]);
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
  const resume = book.resume != null && steps.length ? stepAt(steps, book.resume) : null;

  // Save the latest point when the tab is hidden, avoiding storage writes per frame.
  const { video, timeRef } = l;
  const seconds = video?.currentTime ?? timeRef.current;
  const recent = useRef({ key, initial, active, endS, video, entryTime: null as number | null });
  // Switching dancers leaves the video on the same frame. Keep the new dancer's
  // resume point until playback or seeking moves that shared playhead.
  const entryTime = recent.current.key !== key || recent.current.entryTime === seconds ? seconds : null;
  recent.current = { key, initial, active, endS, video, entryTime };
  useEffect(() => {
    const saveResume = () => {
      const item = recent.current;
      if (item.video !== video) return;
      const time = video?.currentTime ?? timeRef.current;
      const state = latest.current[item.key];
      if (item.active >= 0 || time === item.entryTime || !(time > 0.4 && time < item.endS - 0.4)) return;
      if (time === (state?.book ?? item.initial).resume && !state?.saveError) return;
      save(item.key, item.initial, () => ({ resume: time }));
    };
    const onHide = () => { if (document.hidden) saveResume(); };
    document.addEventListener("visibilitychange", onHide);
    video?.addEventListener("pause", saveResume);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      video?.removeEventListener("pause", saveResume);
      saveResume();
    };
  }, [video, timeRef, save]);

  function practice(i = index, play = true, join = false) {
    const step = steps[i];
    if (!step) return;
    update(() => ({ resume: step.start }));
    const a = join && i > 0 ? steps[i - 1].start : step.start;
    l.setLoop(fromSeconds(grid, a, step.end), { play, via: "step" });
  }

  function mark(i: number, next = false, displayed = steps) {
    const step = displayed[i];
    if (!step) return;
    const k = stepKey(step);
    const target = displayed[i + 1];
    update((current) => ({
      ...noteStep(current, step, { learned: next || !current.learned.includes(k) }, !sample),
      ...(next ? { resume: target?.start ?? 0 } : {}),
    }));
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
    update(() => ({ detail, cuts: undefined }));
    if (active >= 0) l.setLoop(null);
  }
  function edit(i: number, op: Parameters<typeof editCut>[2], at: number, displayed = steps) {
    const cuts = editCut(displayed, i, op, at, endS);
    if (!cuts) return false;
    update(() => ({ cuts, resume: cuts[i] }));
    l.setLoop(fromSeconds(grid, cuts[i], cuts[i + 1]), { via: "step" });
    return true;
  }
  function rename(step: typeof steps[number], title: string) {
    update((current) => noteStep(current, step, { title }, !sample));
  }

  return { book, steps, track, index, current, progress, learned, resume, active, joined: joined >= 0,
    sample, motion: plan.motion, trimmed: plan.trimmed, saveError, practice, edit, mark, changeDetail, rename,
    includeAll: (intro: boolean) => update(() => ({ intro })), reset: () => changeDetail(book.detail) };
}
