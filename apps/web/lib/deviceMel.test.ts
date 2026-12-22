import { test } from "node:test";
import assert from "node:assert/strict";
import { deviceMel } from "./deviceMel";

test("silence produces 50 log-mel frames per second plus the centered endpoint", () => {
  for (const sampleRate of [16000, 22050, 44100, 48000]) {
    const mel = deviceMel(new Float32Array(sampleRate * 4), sampleRate);
    assert.equal(mel.length, 201 * 128);
    assert.ok(mel.every(value => value === 0));
  }
});

test("mono log-mel features agree with reference Beat This! on a two-tone signal", () => {
  for (const sampleRate of [22050, 44100, 48000]) {
    const samples = Float32Array.from({ length: sampleRate * 4 }, (_, i) =>
      .25 * Math.sin(2 * Math.PI * 440 * i / sampleRate) +
      .08 * Math.sin(2 * Math.PI * 7500 * i / sampleRate));
    const mel = deviceMel(samples, sampleRate);
    // Beat This! 1.1.0 LogMelSpect and HQ soxr, generated from these tones.
    // Includes the centered reflection at the first and last frames.
    for (const [frame, band, expected] of [
      [0, 0, 5.0050],
      [0, 14, 7.1746],
      [100, 16, 6.9356],
      [100, 17, 4.9176],
      [100, 20, 1.5501],
      [100, 114, 6.4189],
      [100, 115, .6535],
      [200, 15, 6.9221],
    ]) {
      const actual = mel[frame * 128 + band];
      assert.ok(Math.abs(actual - expected) < .01, `${sampleRate} Hz, frame ${frame}, band ${band}: ${actual}`);
    }
  }
});

test("downsampling suppresses frequencies above the new Nyquist limit", () => {
  for (const sampleRate of [44100, 48000]) {
    const samples = Float32Array.from({ length: sampleRate * 4 }, (_, i) =>
      Math.sin(2 * Math.PI * 18550 * i / sampleRate));
    const mel = deviceMel(samples, sampleRate);
    const middle = mel.subarray(100 * 128, 101 * 128);
    assert.ok(Math.max(...middle) < .05);
  }
});
