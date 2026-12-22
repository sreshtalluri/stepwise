import type { MotionResult } from "./motion";

// The inference adapter consumes time-major mel frames. Fitting a musical
// grid and deciding which of two bars is count 1 are model-independent.
export type PulseFrames = { beat: Float32Array; downbeat: Float32Array };
export type PulseDetector = (mel: Float32Array) => Promise<PulseFrames>;
type Counts = MotionResult["proposed_counts"];
const fps = 50;
const bands = 128;
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
function median(a: number[]) {
  const sorted = [...a].sort((x, y) => x-y);
  return (sorted[Math.floor((a.length-1)/2)] + sorted[Math.floor(a.length/2)])/2;
}

/** Bound attention memory on phones. Overlap chunk boundaries and keep
 * the predictions with the most context on both sides of the frame. */
async function infer(mel: Float32Array, model: PulseDetector, progress: (p: number) => void) {
  const n = mel.length / bands;
  const beat = new Float32Array(n), downbeat = new Float32Array(n);
  const window = Math.min(n, 600), stride = 500;
  const chunks = 1 + Math.ceil((n-window)/stride);
  const start = (i: number) => Math.round(i*(n-window)/Math.max(1, chunks-1));
  let first = 0;
  for (let i = 0; i < chunks; i++) {
    const a = start(i);
    const end = i+1 === chunks ? n : Math.round((a+window+start(i+1))/2);
    const input = new Float32Array((window+12)*bands);
    input.set(mel.subarray(a*bands, (a+window)*bands), 6*bands);
    const out = await model(input);
    if (out.beat.length !== window+12 || out.downbeat.length !== window+12)
      throw new Error("Inconsistent beat frame count");
    if (!out.beat.every(Number.isFinite) || !out.downbeat.every(Number.isFinite))
      throw new Error("Invalid beat predictions");
    beat.set(out.beat.subarray(first-a+6, end-a+6), first);
    downbeat.set(out.downbeat.subarray(first-a+6, end-a+6), first);
    first = end;
    progress((i+1)/chunks);
  }
  return { beat, downbeat };
}

function peaks(logits: Float32Array) {
  const beats: number[] = [];
  for (let i = 0; i < logits.length; i++) {
    if (!(logits[i] > 0)) continue;
    let peak = true;
    for (let j = Math.max(0, i-3); j <= Math.min(i+3, logits.length-1); j++) {
      if (logits[j] > logits[i] || (j < i && logits[j] === logits[i])) peak = false;
    }
    if (peak) beats.push(i/fps);
  }
  return beats;
}

function probability(scores: Float32Array, frame: number, radius: number) {
  let peak = -Infinity;
  const mid = Math.round(frame);
  for (let i = Math.max(0, mid-radius); i <= Math.min(mid+radius, scores.length-1); i++)
    peak = Math.max(peak, scores[i]);
  return 1 / (1 + Math.exp(-peak));
}

/** Fit skipped beats as gaps in a grid. Permit local timing only for
 * sustained drift, as in the cloud fitter. Never follow an isolated glitch. */
function fit(beats: number[], unit: number) {
  if (!(unit >= .2 && unit <= 1.5)) return;
  let times = beats;
  for (let attempt = 0; attempt < 4; attempt++) {
    const index = [0];
    let coherent = true;
    for (let i = 1; i < times.length; i++) {
      const gap = times[i]-times[i-1], step = Math.max(1, Math.round(gap/unit));
      if (step > 5 || Math.abs(gap / step / unit - 1) > .25) coherent = false;
      index.push(index[i-1]+step);
    }
    const x = mean(index), y = mean(times);
    const period = index.reduce((sum, n, i) => sum + (n-x)*(times[i]-y), 0) /
      index.reduce((sum, n) => sum + (n-x)**2, 0);
    if (!(period >= .2 && period <= 1.5)) return;
    const phase = y-x*period;
    const errors = times.map((t, i) => t - (phase+index[i]*period));
    const drift = coherent && times.length >= 12 &&
      errors.some((_, i) => i >= 3 && Math.abs(mean(errors.slice(i-3, i+1))) > .045);
    const onGrid = times.filter((_, i) => Math.abs(errors[i]) < period*.25);
    if (!drift && onGrid.length !== times.length) {
      if (onGrid.length < Math.max(6, .65*beats.length)) return;
      times = onGrid;
      continue;
    }
    if (times.length < .55 * (index[index.length-1]+1)) return;
    const grid = [times[0]];
    if (drift) {
      for (let i = 1; i < times.length; i++) {
        const span = index[i]-index[i-1];
        for (let k = 1; k <= span; k++)
          grid.push(times[i-1]+(times[i]-times[i-1])*k/span);
      }
    }
    const local = drift ? grid.map((t, i) => i && i+1 < grid.length ?
      .25*(grid[i-1]+2*t+grid[i+1]) : t) : undefined;
    return { times, index, period, phase, local };
  }
}

/** Hear two 4/4 bars as one by compressing the spectrogram in time. */
function pairBars(mel: Float32Array, speed: number) {
  const frames = Math.floor(mel.length / bands / speed);
  const out = new Float32Array(frames * bands);
  for (let i = 0; i < frames; i++) {
    const pos = (i+.5)*speed-.5;
    const a = Math.floor(pos), mix = pos-a;
    for (let j = 0; j < bands; j++)
      out[i*bands+j] = mel[a*bands+j]*(1-mix) + mel[(a+1)*bands+j]*mix;
  }
  return out;
}

/** Compare the high-frequency attack (e.g. a crash cymbal) at the two bar
 * starts. Require repeated, large contrasts before using this as a tiebreak.
 * The input is log(1 + 1000 * magnitude). Ignore truncated attacks. */
function accent(mel: Float32Array, time: number) {
  const frame = Math.round(time * fps);
  const start = Math.max(0, frame - 3), end = frame + 9;
  if (end * bands > mel.length || end <= start) return;
  let total = 0;
  for (let i = start; i < end; i++) {
    let energy = 0;
    for (let j = 96; j < bands; j++) energy += Math.expm1(mel[i*bands+j]) ** 2;
    total += Math.sqrt(energy);
  }
  return total / (end - start);
}

function phraseVote(mel: Float32Array, starts: number[], score: (time: number) => number) {
  const pairs: number[] = [];
  const accents: number[] = [];
  for (let i = 0; i + 1 < starts.length; i += 2) {
    const a = starts[i], b = starts[i+1];
    pairs.push(score(b) - score(a));
    const x = accent(mel, a), y = accent(mel, b);
    if (x != null && y != null) accents.push(Math.log2((1 + y) / (1 + x)));
  }
  if (pairs.length < 2) return { shift: 0, contrast: 0 };
  const margin = mean(pairs);
  const agrees = (difference: number) => difference * Math.sign(margin);
  const supported = pairs.filter(v => agrees(v) > .15).length >= 2;
  if (Math.abs(margin) >= .5 && supported)
    return { shift: margin > 0 ? 4 : 0, contrast: Math.abs(margin) };

  // A much brighter attack at the same point in most pairs can break a
  // weak model tie. Keep "Check 1" visible for all such provisional picks.
  for (const direction of [-1, 1]) {
    if (accents.filter(v => direction * v >= 1).length >= Math.max(2, .75 * accents.length))
      return { shift: direction > 0 ? 4 : 0, contrast: 0 };
  }
  if (Math.abs(margin) >= .25 && supported)
    return { shift: margin > 0 ? 4 : 0, contrast: Math.abs(margin) };
  // Repeated mild preferences are more useful than always guessing that the
  // first audible downbeat is 1. A single strong drop must not decide this.
  const leans = supported && pairs.filter(v => agrees(v) > 0).length >= .75 * pairs.length;
  return { shift: leans && margin > 0 ? 4 : 0, contrast: 0 };
}

export async function detectCounts(mel: Float32Array, model: PulseDetector,
  progress: (p: number) => void = () => {}): Promise<Counts> {
  const duration = (mel.length/bands-1)/fps;
  if (duration < 3.5 || duration > 181 || mel.length % bands) return;
  const frames = await infer(mel, model, p => progress(.7*p));
  const beats = peaks(frames.beat);
  if (beats.length < 6) return;
  const unit = median(beats.slice(1).map((t, i) => t-beats[i]));
  const pulse = fit(beats, unit);
  if (!pulse) return;
  const { times, index, period, phase, local } = pulse;
  const votes = [0,0,0,0], n = [0,0,0,0];
  for (let i = 0; i < times.length; i++) {
    const slot = index[i]%4;
    votes[slot] += probability(frames.downbeat, times[i]*fps, 2);
    n[slot]++;
  }
  const scores = votes.map((v, i) => v/Math.max(n[i],1));
  const bar = scores.indexOf(Math.max(...scores));
  const barContrast = scores[bar] - Math.max(...scores.filter((_, i) => i !== bar));
  if (scores[bar] < .2 || n[bar] < 2 || barContrast <= 0) return;
  const at = (k: number) => local?.[k] ?? phase+k*period;
  let shift = 0, contrast = 0;
  if (times.length >= 16 && period >= .3 && period <= .9) {
    const speed = 4*period;
    const head = await infer(pairBars(mel, speed), model, p => progress(.7+.3*p));
    const score = (time: number) => probability(head.downbeat, time*fps/speed, Math.round(.1*fps/speed));
    const starts = [];
    for (let k = bar; k <= index[index.length-1]; k += 4) starts.push(at(k));
    ({ shift, contrast } = phraseVote(mel, starts, score));
  }
  // A fitted beat at the opening can land a few milliseconds before zero.
  const one = Math.max(0, at(bar+shift));
  if (!(one < duration)) return;
  return {
    count_one_s: one, seconds_per_count: period, bpm: 60/period,
    count_total: Math.max(1, Math.ceil((duration-one)/period)),
    confidence: Math.min(.9, times.length/(index[index.length-1]+1)),
    count_one_confidence: barContrast,
    phrase_contrast: contrast, count_one_source: "detector",
    ...(local ? { beat_times_s: local as [number,number,...number[]] } : {}),
    warnings: ["On-device model. Check count 1."], alternates: [],
  };
}
