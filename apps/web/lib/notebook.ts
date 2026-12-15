import { sections, type Detail, type MotionFrame, type PracticeStep } from "./practicePlan";

type Span = [start: number, end: number];
type NotebookStep = PracticeStep & { savedKey?: string };
const details: Detail[] = ["phrase", "move", "detail"];

export interface Notebook {
  detail: Detail;
  intro: boolean;
  /** Author edits are stored in seconds so refitting count 1 never moves them. */
  cuts?: number[];
  names: Record<string, string>;
  learned: string[];
  resume?: number;
  anchors?: Partial<Record<Detail, Span[]>>;
  firstLead?: number;
}

export const blankBook = (): Notebook => ({ detail: "move", intro: false, names: {}, learned: [] });
const spanKey = (start: number, end: number) => Math.round(start * 1000) + "-" + Math.round(end * 1000);
export const stepKey = (s: NotebookStep) => s.savedKey ?? spanKey(s.start, s.end);
export const bookKey = (lessonId: string, track: number | null) => "stepwise.practice.v1." + lessonId + "." + (track ?? "beat");

const validTime = (t: unknown): t is number => typeof t === "number" && Number.isFinite(t) && t >= 0;
const validStepKey = (k: unknown): k is string => typeof k === "string" && /^\d+-\d+$/.test(k);

export function readBook(key: string): Notebook | null {
  try {
    const stored = JSON.parse(localStorage.getItem(key) || "null") as Partial<Notebook> | null;
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) return null;
    const book = blankBook();
    if (stored.detail === "phrase" || stored.detail === "detail") book.detail = stored.detail;
    book.intro = stored.intro === true;
    if (validTime(stored.resume)) book.resume = stored.resume;
    if (validTime(stored.firstLead) && Number.isInteger(stored.firstLead)) book.firstLead = stored.firstLead;
    const c = stored.cuts;
    if (Array.isArray(c) && c.length >= 2 && c.length < 4096 &&
        c.every((t, i) => validTime(t) && (!i || t - c[i - 1] >= 0.09))) book.cuts = c;
    if (Array.isArray(stored.learned)) book.learned = stored.learned.filter(validStepKey).slice(0, 4096);
    for (const [k, v] of Object.entries(stored.names ?? {})) {
      if (validStepKey(k) && typeof v === "string" && v.trim()) book.names[k] = v.trim().slice(0, 60);
    }
    const noted = new Set([...Object.keys(book.names), ...book.learned]);
    for (const detail of details) {
      const saved = stored.anchors?.[detail];
      if (!Array.isArray(saved)) continue;
      const spans = saved.slice(0, 4096).filter((v): v is Span => Array.isArray(v) && v.length === 2 &&
        validTime(v[0]) && validTime(v[1]) && v[1] > v[0] && noted.has(spanKey(...v)));
      if (spans.length) {
        book.anchors ??= {};
        book.anchors[detail] = spans;
      }
    }
    return book;
  } catch {
    return null;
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

export function noteStep(book: Notebook, step: NotebookStep, change: { title?: string; learned?: boolean },
                         pin: boolean): Partial<Notebook> {
  const key = stepKey(step);
  const names = { ...book.names };
  const learned = new Set(book.learned);
  if (change.title !== undefined) {
    const title = change.title.trim().slice(0, 60);
    if (title) names[key] = title;
    else delete names[key];
  }
  if (change.learned === true) learned.add(key);
  if (change.learned === false) learned.delete(key);
  if (!pin || book.cuts) return { names, learned: [...learned] };
  const anchors = book.anchors?.[book.detail] ?? [];
  const spans = anchors.filter((span) => spanKey(...span) !== key);
  if (names[key] || learned.has(key)) {
    spans.push(anchors.find((span) => spanKey(...span) === key) ?? [step.start, step.end]);
  }
  return { names, learned: [...learned], anchors: { ...book.anchors, [book.detail]: spans } };
}

// Keep the original notebook key when the decoder reports a shorter duration.
function fitStep(step: NotebookStep, duration: number): NotebookStep {
  return step.end <= duration ? step : { ...step, end: duration, savedKey: stepKey(step) };
}

function anchoredSteps(anchors: Span[], suggested: PracticeStep[], frames: MotionFrame[], duration: number) {
  const spans = anchors.filter(([start]) => start < duration).map(([start, end]) => ({
    start, end: Math.min(end, duration), savedKey: spanKey(start, end),
  })).sort((a, b) => a.start - b.start);
  if (!spans.length || !suggested.length) return suggested;
  const starts = new Map(spans.map((s) => [s.start, s]));
  const byKey = new Map(suggested.map((s) => [stepKey(s), s]));
  const start = Math.min(suggested[0].start, spans[0].start);
  const end = Math.max(suggested.at(-1)!.end, spans.at(-1)!.end);
  const cuts = new Set([start, end, ...spans.flatMap((s) => [s.start, s.end])]);
  let i = 0;
  for (const { start } of suggested) {
    // Keep the untouched suggestions, with room if one borders an authored step.
    while (i < spans.length && start > spans[i].end + 0.12) i++;
    if (i === spans.length || start < spans[i].start - 0.12) cuts.add(start);
  }
  return sections([...cuts].sort((a, b) => a - b), frames).map((s): NotebookStep => {
    const anchor = starts.get(s.start);
    const match = byKey.get(stepKey(s));
    const exact = match?.start === s.start && match.end === s.end ? match : s;
    return anchor?.end === s.end ? { ...exact, savedKey: anchor.savedKey } : exact;
  });
}

export function editedSteps(book: Notebook, suggested: PracticeStep[], frames: MotionFrame[],
                            duration = Infinity): NotebookStep[] {
  const learned = new Set(book.learned);
  const anchors = book.anchors?.[book.detail]?.filter((span) => {
    const key = spanKey(...span);
    return book.names[key] || learned.has(key);
  }) ?? [];
  const edited = book.cuts && sections(book.cuts, frames).filter((s) => s.start < duration);
  const steps = edited?.length ? edited.map((s) => fitStep(s, duration)) :
    anchoredSteps(anchors, suggested, frames, duration);
  return steps.map((s) => book.names[stepKey(s)] ? { ...s, title: book.names[stepKey(s)] } : s);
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
