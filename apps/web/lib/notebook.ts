import { sections, type Detail, type MotionFrame, type PracticeStep } from "./practicePlan";

export interface Notebook {
  detail: Detail;
  intro: boolean;
  /** Author edits are stored in seconds so refitting count 1 never moves them. */
  cuts?: number[];
  names: Record<string, string>;
  learned: string[];
  resume?: number;
}

export const blankBook = (): Notebook => ({ detail: "move", intro: false, names: {}, learned: [] });
export const stepKey = (s: PracticeStep) => Math.round(s.start * 1000) + "-" + Math.round(s.end * 1000);
export const bookKey = (lessonId: string, track: number | null) => "stepwise.practice.v1." + lessonId + "." + (track ?? "beat");

export function readBook(key: string, duration: number): Notebook {
  try {
    const stored = JSON.parse(localStorage.getItem(key) || "{}") as Partial<Notebook>;
    const book = blankBook();
    if (stored.detail === "phrase" || stored.detail === "detail") book.detail = stored.detail;
    book.intro = stored.intro === true;
    const validTime = (t: unknown): t is number => typeof t === "number" && Number.isFinite(t) && t >= 0 && t <= duration + 0.05;
    if (validTime(stored.resume)) book.resume = stored.resume;
    const c = stored.cuts;
    if (Array.isArray(c) && c.length >= 2 && c.length < 4096 &&
        c.every((t, i) => validTime(t) && (!i || t - c[i - 1] >= 0.09))) book.cuts = c;
    if (Array.isArray(stored.learned)) book.learned = stored.learned.filter((v) => typeof v === "string").slice(0, 4096);
    for (const [k, v] of Object.entries(stored.names ?? {})) {
      if (/^\d+-\d+$/.test(k) && typeof v === "string" && v.trim()) book.names[k] = v.trim().slice(0, 60);
    }
    return book;
  } catch {
    return blankBook();
  }
}

export function writeBook(key: string, book: Notebook): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(book));
    return true;
  } catch {
    return false;
  }
}

export function editedSteps(book: Notebook, suggested: PracticeStep[], frames: MotionFrame[]) {
  return (book.cuts ? sections(book.cuts, frames) : suggested).map((s) =>
    book.names[stepKey(s)] ? { ...s, title: book.names[stepKey(s)] } : s);
}

export function editCut(steps: PracticeStep[], i: number, op: "split" | "merge" | "start" | "end", at: number,
                        duration: number): number[] | undefined {
  const step = steps[i];
  if (!step) return;
  const cuts = [steps[0].start, ...steps.map((s) => s.end)];
  if (op === "merge") {
    if (i + 1 >= steps.length) return;
    cuts.splice(i + 1, 1);
  } else {
    if (!Number.isFinite(at) || at < 0 || at > duration) return;
    if (op === "split") cuts.splice(i + 1, 0, at);
    else cuts[i + (op === "end" ? 1 : 0)] = at;
  }
  if (cuts.some((t, j) => j > 0 && t - cuts[j - 1] < 0.12 - 1e-6)) return;
  return cuts;
}
