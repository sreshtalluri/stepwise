/** The recovery shelf is separate from the detected cast. A thumbnail
 * reference is enough to inspect a missed dancer on the original video. */
export interface Candidate {
  id: number;
  thumb: { time: number; box: [number, number, number, number] };
  status: "available" | "queued" | "processing" | "added" | "failed";
  seconds_on_screen?: number | null;
  retryable?: boolean;
  message?: string;
}

export function candidates(value: unknown): Candidate[] {
  if (!value || typeof value !== "object" || !("extras" in value) || !Array.isArray(value.extras)) {
    throw new Error("Missing recovery list");
  }
  const result: Candidate[] = [];
  const seen = new Set<number>();
  for (const row of value.extras) {
    if (!row || !Number.isSafeInteger(row.id) || seen.has(row.id) ||
        !["available","queued","processing","added","failed"].includes(row.status)) continue;
    const time = row.thumb?.time;
    const box = row.thumb?.box;
    if (!Number.isFinite(time) || time < 0 || !Array.isArray(box) ||
        box.length !== 4 || !box.every(Number.isFinite)) continue;
    const [x, y, right, bottom] = box.map((v: number) => Math.min(1, Math.max(0, v)));
    if (!(right > x && bottom > y)) continue;
    seen.add(row.id);
    result.push({
      id: row.id, status: row.status, thumb: { time, box: [x,y,right,bottom] },
      seconds_on_screen: Number.isFinite(row.seconds_on_screen) ? row.seconds_on_screen : null,
      message: typeof row.message === "string" ? row.message : undefined, retryable: row.retryable !== false,
    });
  }
  return result;
}

export function candidateFrame({ thumb }: Candidate) {
  const [x, y, right, bottom] = thumb.box;
  return { t: thumb.time, box: { x, y, width: right-x, height: bottom-y } };
}

export function inProgress(row: Candidate) {
  return row.status === "queued" || row.status === "processing";
}
