// From apps/web: node --import tsx scripts/measure-device-counts.mjs [--cuts] [--excerpts]
// Only aggregate scores are printed. The labelled audio stays local and in memory.
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";
import * as ort from "onnxruntime-web/wasm";

const require = createRequire(import.meta.url);
const { deviceMel } = require("../lib/deviceMel.ts");
const { detectCounts } = require("../lib/devicePulse.ts");
const { detector } = require("../lib/deviceModel.ts");
const { estimatePulse } = require("../lib/quickPulse.ts");

const sampleRate = 44100;
const clips = path.join(homedir(), ".stepwise-clips");
const extensions = new Set([".mp4", ".mov", ".wav", ".mp3", ".m4a", ".webm", ".flac"]);

function decode(file) {
  const { status, stdout } = spawnSync("ffmpeg", [
    "-nostdin", "-v", "error", "-i", file, "-vn", "-af", "pan=mono|c0=c0",
    "-ar", String(sampleRate), "-f", "f32le", "pipe:1",
  ], { maxBuffer: 128 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
  if (status !== 0 || !stdout?.length || stdout.length % 4) {
    throw new Error("Audio decoding failed");
  }
  return new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.length));
}

function recordScore(totals, result, label, start) {
  totals.n++;
  if (!result) return;
  const error = result.count_one_s + start / sampleRate - label.count_one_s;
  const beatsOff = Math.round(error / label.spc);
  const tempo = Math.abs(result.bpm * label.spc / 60 - 1) <= .04;
  const aligned = tempo && Math.abs(error - beatsOff * label.spc) <= .07;
  totals.tempo += Number(tempo);
  totals.bar += Number(aligned && beatsOff % 4 === 0);
  totals.eight += Number(aligned && beatsOff % 8 === 0);
}

function totals() {
  return { n: 0, tempo: 0, bar: 0, eight: 0 };
}

async function main() {
  const files = new Map();
  for (const file of readdirSync(clips, { withFileTypes: true })) {
    const extension = path.extname(file.name);
    if (file.isFile() && extensions.has(extension.toLowerCase())) {
      files.set(path.basename(file.name, extension), path.join(clips, file.name));
    }
  }
  const { labels } = JSON.parse(readFileSync(
    new URL("../../../evaluation/labels/count_one.json", import.meta.url), "utf8"));
  const available = labels.filter(label => label.source === "owner" && label.job_id === null &&
    label.method !== "copied" && files.has(label.clip));
  if (!available.length) throw new Error("No eligible labelled recordings");

  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = path.dirname(require.resolve("onnxruntime-web/wasm")) + path.sep;
  const session = await ort.InferenceSession.create(new Uint8Array(readFileSync(
    new URL("../public/device-counts/small0-v2.onnx", import.meta.url))),
  { executionProviders: ["wasm"], enableCpuMemArena: false });
  try {
    const model = detector(session);
    const full = { quick: totals(), model: totals() };
    const cut = { quick: totals(), model: totals() };
    const excerpts = { quick: totals(), model: totals() };
    async function measure(summary, audio, label, start) {
      recordScore(summary.quick, estimatePulse(audio, sampleRate), label, start);
      const result = await detectCounts(deviceMel(audio, sampleRate), model);
      recordScore(summary.model, result, label, start);
    }

    for (const label of available) {
      const audio = decode(files.get(label.clip));
      await measure(full, audio, label, 0);
      if (process.argv.includes("--cuts")) {
        for (let count = 0; count < 8; count++) {
          const start = Math.round((label.count_one_s + (count - .27) * label.spc) * sampleRate);
          if (audio.length - start < sampleRate * label.spc * 8) continue;
          const recut = start >= 0 ? audio.subarray(start) : new Float32Array(audio.length - start);
          if (start < 0) recut.set(audio, -start);
          await measure(cut, recut, label, start);
        }
      }
      if (process.argv.includes("--excerpts")) {
        // The same wall-clock cuts for every recording, independent of the labels.
        for (const seconds of [.33, 2.755, 5.42, 6.97, 8.18, 9.614]) {
          const start = Math.round(seconds * sampleRate);
          const excerpt = audio.subarray(start, start + sampleRate * 16);
          if (excerpt.length >= sampleRate * label.spc * 8) await measure(excerpts, excerpt, label, start);
        }
      }
    }
    console.log("Full recordings", JSON.stringify(full));
    if (process.argv.includes("--cuts")) console.log("Recuts (related samples)", JSON.stringify(cut));
    if (process.argv.includes("--excerpts")) console.log("Excerpts (related samples)", JSON.stringify(excerpts));
  } finally {
    await session.release();
  }
}

try {
  await main();
} catch {
  console.error("Measurement failed. Check local labelled audio, ffmpeg and device model assets.");
  process.exitCode = 1;
}
