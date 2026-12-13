/**
 * A deliberately small, steady-tempo estimator for on-device practice.
 * Measure positive changes in three frequency bands, then search for a
 * repeating pulse. A strong periodic peak says little about bar phase.
 * Never give this clock the same certainty as an annotated count 1.
 */
import type { MotionResult } from "./motion";

type Proposal = MotionResult["proposed_counts"];
const RATE = 200;
const MIN_BPM = 66;
const MAX_BPM = 184;

function transients(samples: Float32Array, sr: number) {
  const n = Math.floor(RATE * samples.length / sr);
  const kick = new Float32Array(n);
  const events = new Float32Array(n);
  const low = 1 - Math.exp(-2 * Math.PI * 145 / sr);
  const mid = 1 - Math.exp(-2 * Math.PI * 1700 / sr);
  let bass = 0, music = 0, b = 0, m = 0, h = 0;
  for (let i = 0, k = 0; i < n; i++) {
    const end = Math.floor((i+1)*sr/RATE);
    let bassPower = 0, midPower = 0, highPower = 0;
    while (k < end) {
      const x = samples[k++];
      bass += (x-bass)*low;
      music += (x-music)*mid;
      bassPower += bass*bass;
      midPower += (music-bass)**2;
      highPower += (x-music)**2;
    }
    const a = Math.log1p(4*Math.sqrt(bassPower));
    const c = Math.log1p(6*Math.sqrt(midPower));
    const d = Math.log1p(9*Math.sqrt(highPower));
    kick[i] = Math.max(0, a-b);
    events[i] = kick[i] + Math.max(0,c-m) + .8*Math.max(0,d-h);
    b += .42*(a-b); m += .42*(c-m); h += .42*(d-h);
  }
  // A little timing tolerance for human playing, then remove the static
  // floor so a long sustained note cannot create a periodic match.
  const smooth = (v: Float32Array) => {
    const w = new Float32Array(n);
    let u = 0, total = 0;
    for (let i=0; i<n; i++) w[i] = u = .75*u + .25*v[i];
    u = 0;
    for (let i=n-1; i>=0; i--) total += w[i] = u = .75*u + .25*w[i];
    for (let i=0; i<n; i++) w[i] -= total/n;
    return w;
  };
  return [smooth(events), smooth(kick)];
}

export function estimatePulse(samples: Float32Array, sampleRate: number): Proposal {
  if (sampleRate < 8000 || samples.length < sampleRate * 3.5 || samples.length > sampleRate*181) return;
  const [events, kick] = transients(samples,sampleRate);
  const n = events.length;
  let power = 0;
  for (let i=0; i<n; i++) power += events[i]**2;
  if (!(power > n * .00001)) return;
  const ac = new Float32Array(Math.ceil(3*60*RATE/MIN_BPM)+2);
  for (let lag=Math.floor(60*RATE/MAX_BPM); lag<ac.length; lag++) {
    let total = 0;
    for (let i=lag; i<n; i++) total += events[i]*events[i-lag];
    ac[lag] = total/power;
  }
  const interp = (a: Float32Array, i: number) => {
    const k = Math.floor(i);
    return (a[k] ?? 0)*(1-i+k)+(a[k+1] ?? 0)*(i-k);
  };
  const scores: { period: number; score: number }[] = [];
  for (let period=60*RATE/MAX_BPM; period<=60*RATE/MIN_BPM; period+=.25) {
    const bias = Math.exp(-.42*Math.log2(period*120/(60*RATE))**2);
    const score = bias*(interp(ac,period)+.52*interp(ac,period*2)+.24*interp(ac,period*3));
    scores.push({period,score});
  }
  const peak = scores.sort((a,b) => b.score-a.score)[0];
  if (peak.score < .12) return;
  // Refine within the strongest metrical region. Fold over *all* the
  // pulses so a locally good period can’t accumulate seconds of drift.
  let best = -Infinity;
  let spacing = peak.period, phase = 0;
  const step = Math.min(.08, peak.period/n);
  for (let period=Math.max(1, peak.period-2.5); period<=peak.period+2.5; period+=step) {
    for (let offset=0; offset<period; offset++) {
      let energy = 0, count = 0;
      for (let i=offset; i<n; i+=period) {
        energy += interp(events,i) + .5*interp(kick,i);
        count++;
      }
      const score = energy / count;
      if (score > best) { best = score; spacing = period; phase = offset; }
    }
  }
  if (best < .58*Math.sqrt(power/n)) return;
  const accents = [0,0,0,0];
  const counts = [0,0,0,0];
  for (let t=phase, i=0; t<n; t+=spacing,i++) {
    accents[i%4] += interp(kick,t)*1.6 + interp(events,t);
    counts[i%4]++;
  }
  const means = accents.map((x,i)=>x/Math.max(1,counts[i]));
  const bar = means.indexOf(Math.max(...means));
  const count_one_s = (phase + bar*spacing) / RATE;
  const seconds_per_count = spacing/RATE;
  return {
    count_one_s, seconds_per_count, bpm: 60/seconds_per_count,
    count_total: Math.max(1,Math.ceil((n/RATE-count_one_s)/seconds_per_count)),
    confidence: Math.min(.72,peak.score*.8), count_one_confidence: 0, phrase_contrast: 0,
    warnings: ["On-device tempo estimate. Check count 1."], alternates: [],
  };
}
