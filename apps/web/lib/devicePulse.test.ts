import { test } from "node:test";
import assert from "node:assert/strict";
import { detectCounts, type PulseDetector } from "./devicePulse";

const BANDS = 128;
const FPS = 50;

// Band zero stores frame + 1, making the fake model able to identify source
// frames even when inference is split into overlapping windows.
function melFrames(count: number) {
  const mel = new Float32Array(count * BANDS);
  for (let frame = 0; frame < count; frame++) mel[frame * BANDS] = frame + 1;
  return mel;
}

type Fixture = {
  frames: number;
  period: number;
  phase?: number;
  missed?: Set<number>;
  downbeatSlot?: number;
  secondDownbeatSlot?: number;
  secondStrength?: number;
  timing?: (index: number) => number;
};

function detectorFor(f: Fixture, calls?: number[]): PulseDetector {
  const phase = f.phase ?? 8;
  const period = f.period;
  const missed = f.missed ?? new Set<number>();
  const times = new Map<number, number>();
  for (let n = 0; n * period < f.frames; n++) {
    if (!missed.has(n)) times.set(f.timing?.(n) ?? phase + n * period, n);
  }
  return async input => {
    calls?.push(input.length / BANDS);
    const secondPass = input[7 * BANDS] - input[6 * BANDS] > 1.1;
    const beat = new Float32Array(input.length / BANDS);
    const downbeat = new Float32Array(beat.length).fill(-8);
    for (let i = 0; i < beat.length; i++) {
      const marker = input[i * BANDS];
      if (!(marker > 0)) continue;
      const sourceFrame = marker - 1;
      // Compression can place a beat between two sampled frames.
      for (let frame = Math.ceil(sourceFrame - 1.5); frame <= sourceFrame + 1.5; frame++) {
        const n = times.get(frame);
        if (n == null) continue;
        if (frame === sourceFrame) beat[i] = 5;
        const slot = (secondPass ? f.secondDownbeatSlot : undefined) ?? f.downbeatSlot ?? 0;
        if (n % (secondPass ? 8 : 4) === slot) downbeat[i] = secondPass ? f.secondStrength ?? 5 : 5;
      }
    }
    return { beat, downbeat };
  };
}

function assertEstimate(result: Awaited<ReturnType<typeof detectCounts>>) {
  assert.ok(result, "expected a count estimate");
  return result;
}

test("overlapping windows preserve global frame identity and report monotone progress", async () => {
  const mel = melFrames(1201);
  const calls: number[] = [];
  const progress: number[] = [];
  const result = assertEstimate(await detectCounts(mel, detectorFor({ frames: 1201, period: 50 }, calls), p => progress.push(p)));
  assert.equal(calls.length, 3);
  assert.deepEqual(calls, [612, 612, 612]);
  assert.ok(Math.abs(result.count_one_s - 8 / FPS) < .03, String(result.count_one_s));
  assert.ok(progress.length >= 3);
  assert.ok(progress[0] > 0 && progress.at(-1)! <= 1);
  assert.ok(progress.every((p, i) => i === 0 || p >= progress[i - 1]));
});

test("fits missing beats as skipped grid positions", async () => {
  const missed = new Set([3, 10, 19]);
  const result = assertEstimate(await detectCounts(melFrames(1601), detectorFor({ frames: 1601, period: 30, missed, downbeatSlot: 2 })));
  assert.ok(Math.abs(result.bpm - 100) < 1.5, String(result.bpm));
  assert.ok(Math.abs(result.count_one_s - 68 / FPS) < .05, String(result.count_one_s));
});

test("uses bar phase as count 1 and finds the alternate bar on the compressed second pass", async () => {
  const firstBar = assertEstimate(await detectCounts(melFrames(1601), detectorFor({ frames: 1601, period: 25, downbeatSlot: 0 })));
  assert.ok(Math.abs(firstBar.count_one_s - 8 / FPS) < .04);

  const calls: number[] = [];
  const fifthBar = assertEstimate(await detectCounts(melFrames(1601), detectorFor({
    frames: 1601, period: 25, downbeatSlot: 0, secondDownbeatSlot: 4,
  }, calls)));
  assert.equal(calls.length, 6, "four source windows followed by two compressed windows");
  assert.ok(Math.abs(fifthBar.count_one_s - (8 + 4 * 25) / FPS) < .06, String(fifthBar.count_one_s));
});

test("abstains on silence, short or weak material, and inconsistent model output", async () => {
  const silent = await detectCounts(new Float32Array(400 * BANDS), async input => ({
    beat: new Float32Array(input.length / BANDS), downbeat: new Float32Array(input.length / BANDS),
  }));
  assert.equal(silent, undefined);
  assert.equal(await detectCounts(melFrames(175), detectorFor({ frames: 175, period: 25 })), undefined);

  const weak: PulseDetector = async input => ({
    beat: new Float32Array(input.length / BANDS).fill(-2),
    downbeat: new Float32Array(input.length / BANDS).fill(-2),
  });
  assert.equal(await detectCounts(melFrames(801), weak), undefined);
  await assert.rejects(() => detectCounts(melFrames(801), async () => ({
    beat: new Float32Array(1), downbeat: new Float32Array(1),
  })), /Inconsistent beat frame count/);
  const regular = detectorFor({ frames: 801, period: 25 });
  const flat = (value: number): PulseDetector => async input => {
    const result = await regular(input);
    result.downbeat.fill(value);
    return result;
  };
  assert.equal(await detectCounts(melFrames(801), flat(0)), undefined);
  await assert.rejects(() => detectCounts(melFrames(801), flat(NaN)), /Invalid beat/);
});

test("tracks sustained tempo drift while rejecting an isolated off-grid beat", async () => {
  const drifted = assertEstimate(await detectCounts(melFrames(1601), detectorFor({
    frames: 1601, period: 25, timing: n => 8 + n * 25 + 2 * Math.max(0, n - 25),
  })));
  const grid = drifted.beat_times_s;
  assert.ok(grid);
  assert.ok(Math.abs(grid[8] - grid[7] - .5) < .001);
  assert.ok(Math.abs(grid[40] - grid[39] - .54) < .001);

  const glitch = assertEstimate(await detectCounts(melFrames(1601), detectorFor({
    frames: 1601, period: 25, timing: n => 8 + n * 25 + (n === 12 ? 9 : 0),
  })));
  assert.ok(Math.abs(glitch.bpm - 120) < 1, String(glitch.bpm));
  assert.equal(glitch.beat_times_s, undefined);
});

test("only a recurring bright accent can break a weak bar tie and it still asks to check 1", async () => {
  const mel = melFrames(1201);
  const weak = detectorFor({ frames: 1201, period: 25, secondStrength: -2 });
  const strike = (beat: number) => {
    const at = (8 + beat * 25) * BANDS;
    mel.fill(5, at + 96, at + 128);
  };
  strike(4);
  const oneOff = assertEstimate(await detectCounts(mel, weak));
  assert.ok(Math.abs(oneOff.count_one_s - .16) < .01);
  for (const beat of [12, 20, 28, 36, 44]) strike(beat);
  const repeated = assertEstimate(await detectCounts(mel, weak));
  assert.ok(Math.abs(repeated.count_one_s - 2.16) < .01);
  assert.equal(repeated.phrase_contrast, 0);
  const strong = assertEstimate(await detectCounts(mel, detectorFor({ frames: 1201, period: 25 })));
  assert.ok(Math.abs(strong.count_one_s - .16) < .01);
});
