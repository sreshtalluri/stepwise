import { test } from "node:test";
import assert from "node:assert/strict";
import { estimatePulse } from "./quickPulse";
import { alignSong } from "./localLesson";
import { localKey } from "./video";

test("the private pulse estimator finds a steady beat at several rates and abstains on the eight", () => {
  for (const bpm of [78,102,121,155]) {
    const sr = 16000;
    const samples = new Float32Array(18*sr);
    const period = 60/bpm;
    for (let beat=0; beat*period<18; beat++) {
      const t = Math.round((.14+beat*period)*sr);
      for (let k=0; k<sr*.19; k++) {
        samples[t+k] = Math.sin(k*2*Math.PI*87/sr)*Math.exp(-45*k/sr)*(beat%4===0 ? 1 : .38);
      }
    }
    const p = estimatePulse(samples,sr);
    assert.ok(p);
    assert.ok(Math.abs(p.bpm - bpm)<.4, String(p.bpm));
    const distance = (p.count_one_s-.14)/period;
    assert.ok(Math.abs(distance-Math.round(distance))<.08);
    assert.equal(p.count_one_confidence,0);
    assert.equal(p.phrase_contrast,0);
  }
});

test("no false estimate for silence or clips shorter than a bar", () => {
  assert.equal(estimatePulse(new Float32Array(16000*10),16000),undefined);
  assert.equal(estimatePulse(new Float32Array(16000*2),16000),undefined);
});

test("song offset matches the cloud convention and has the video duration", () => {
  const t = Float32Array.of(1,2,3,4);
  assert.deepEqual([...alignSong(t,2,3,1)], [0,0,1,2,3,4]);
  assert.deepEqual([...alignSong(t,2,2,-1)], [3,4,0,0]);
  assert.deepEqual([...alignSong(t,2,1,0)], [1,2]);
  assert.throws(()=>alignSong(t,2,3,3));
  assert.throws(()=>alignSong(t,2,3,-2));
});

test("local edits are keyed by media content, never the filename", async () => {
  const k = await localKey(new File(["123"], "sensitive.mov"));
  assert.equal(k, await localKey(new File(["123"], "copy.mp4")));
  assert.ok(!k.includes("sensitive"));
  assert.notEqual(k, await localKey(new File(["124"], "copy.mp4")));
});
