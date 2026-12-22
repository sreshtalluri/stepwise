/**
 * Measure a generated song and the actual metronome in the browser's audio
 * graph. Observe the output of each GainNode independently before they mix.
 * No microphone, device input, external media, jobs or stored recordings.
 * This cannot measure a phone's speaker latency or the physical display.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { chromium, webkit } from "playwright";
import { installSilentAudio } from "./silentAudio.mjs";

const origin = process.env.STUDIO_URL ?? "http://127.0.0.1:3036";
const lesson = readFileSync(new URL("../public/sample/side-to-side.json", import.meta.url));
const interval = .6; // Like the sample's grid, including the downbeat at zero.
const laps = Number(process.env.STUDIO_AUDIO_LAPS ?? 2);
assert.ok(Number.isInteger(laps) && laps >= 1 && laps <= 20, "Use 1 to 20 full laps");

// A distinct transient every count. Output is a 16-bit mono PCM WAV.
function pulses(beforeEight = false) {
  const sr = 44100, n = sr * interval * 24;
  const wav = Buffer.alloc(44 + n * 2);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sr, 24);
  wav.writeUInt32LE(2 * sr, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(2 * n, 40);
  for (let i = 0; i < n; ++i) {
    const t = (i % (sr * interval)) / sr;
    // A distinct sound immediately before the selected eight would leak
    // through if the stretcher's pre-roll went straight to the speakers.
    const before = 8 * interval - i / sr;
    const sample = beforeEight && before > .015 && before < .08
      ? Math.sin(2 * Math.PI * 440 * before)
      : Math.sin(2 * Math.PI * 570 * t) * Math.min(1, t / .001) * Math.exp(-52 * t);
    wav.writeInt16LE(Math.round(26000 * sample), 44 + i * 2);
  }
  return wav;
}

function instrument() {
  const connect = AudioNode.prototype.connect;
  window.gains = [];
  window.__metronomeLog = [];
  AudioNode.prototype.connect = function (dest, ...rest) {
    if (this instanceof GainNode && dest === this.context.destination) window.gains.push(this);
    // Follow the worklet through its start gate to the final volume control.
    if ((this instanceof AudioWorkletNode || this === window.music) && dest instanceof GainNode) window.music = dest;
    return connect.call(this, dest, ...rest);
  };
}

// Make an otherwise rare event order deterministic. The 25 ms metronome
// timer is allowed to fire after play() clears paused but before the next
// task delivers the native play event. Do not disturb the actual timers.
function earlyTimer() {
  const start = window.setInterval.bind(window);
  const clear = window.clearInterval.bind(window);
  const timers = new Map();
  window.setInterval = (func, ms, ...args) => {
    const id = start(func, ms, ...args);
    if (ms === 25 && typeof func === "function") timers.set(id, () => func(...args));
    return id;
  };
  window.clearInterval = (id) => { timers.delete(id); clear(id); };
  const media = HTMLMediaElement.prototype;
  const play = media.play;
  media.play = function () {
    const result = play.call(this);
    if (this.matches(".ls-video") && !this.paused && !this.seeking) {
      window.raced = timers.size;
      for (const tick of timers.values()) tick();
    }
    return result;
  };
}

async function observe() {
  const ctx = window.music.context;
  const code = [
    "class Peak extends AudioWorkletProcessor {",
    "  blocks = [];",
    "  process(inputs) {",
    "    const samples = inputs[0]?.[0];",
    "    if (!samples?.length) return true;",
    "    let peak = 0;",
    "    for (const value of samples) peak = Math.max(peak, Math.abs(value));",
    "    this.blocks.push([currentFrame / sampleRate, peak]);",
    "    if (this.blocks.length >= 16) { this.port.postMessage(this.blocks); this.blocks = []; }",
    "    return true;",
    "  }",
    "}",
    "registerProcessor('peak', Peak);",
  ].join("\n");
  const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  await ctx.audioWorklet.addModule(url);
  URL.revokeObjectURL(url);
  window.levels = { click: [], song: [] };
  window.probes = window.gains.map((node) => {
    const tap = new AudioWorkletNode(ctx, "peak");
    const blocks = node === window.music ? window.levels.song : window.levels.click;
    tap.port.onmessage = (e) => blocks.push(...e.data);
    node.connect(tap);
    tap.connect(ctx.destination); // silent
    return tap;
  });
}

function attack(blocks, when, rate, source) {
  const local = blocks.filter(([time]) => Math.abs(time - when) < .27 / Math.max(1, rate));
  const peak = Math.max(...local.map(([, level]) => level));
  assert.ok(peak > .01, "Missing " + source + " at " + when);
  const thresholdMs = (share) => 1000 * (local.find(([, level]) => level >= share * peak)[0] - when);
  return { half: thresholdMs(.5), faint: thresholdMs(.1), peak };
}

async function measure(browser, rate, touch, race = false, length = 2) {
  const attacks = race ? 3 : length * (length === 8 ? 2 : laps) + 1;
  const context = await browser.newContext({
    baseURL: origin,
    ...(touch ? { viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true } : {}),
  });
  try {
    await installSilentAudio(context, instrument);
    const page = await context.newPage();
    await page.route(new URL("/api/**", origin).href, (route) => {
      const req = route.request();
      assert.equal(req.method(), "GET");
      switch (new URL(req.url()).pathname.split("/").pop()) {
        case "result": return route.fulfill({ contentType: "application/json", body: lesson });
        case "video": return route.continue({ url: new URL("/sample/side-to-side.mp4", origin).href });
        case "audio": return route.fulfill({ contentType: "audio/wav", body: pulses(length === 8) });
        default: return route.fulfill({ status: 404 });
      }
    });
    const press = (name) => page.getByRole("button", { name, exact: typeof name === "string" }).first()[touch ? "tap" : "click"]();
    await page.goto("/lesson/job_audio_qa");
    await page.waitForFunction(() => document.querySelector(".ls-video")?.readyState >= 2);
    if (race) await page.evaluate(earlyTimer);
    await press("Sound");
    await press("Counts");
    await press("Close");
    await press(/^Playback speed/);
    await press(rate + "×");
    await page.waitForFunction(() => window.music && window.gains.length >= 2);
    await page.evaluate(observe);
    await press(/^Loop a section/);
    // The full eight deliberately begins away from time zero.
    await press(length === 8 ? "Next eight" : "2");
    if (race) {
      await press("Close");
      await page.waitForFunction(() => !document.querySelector(".ls-video").seeking);
      await press("Play");
      assert.ok(await page.evaluate(() => window.raced), "No timer ran before the play event");
    } else await press("Play loop");
    await page.waitForFunction((n) => {
      const log = window.__metronomeLog;
      return log.length >= n && window.music.context.currentTime > log[n-1].when + .25;
    }, attacks, { timeout: 15000 + 1000 * attacks * interval / rate });
    await press("Pause");
    const { clicks, levels } = await page.evaluate((n) => ({
      clicks: window.__metronomeLog.slice(0, n), levels: window.levels,
    }), attacks);
    const offsets = [];
    const errors = [];
    // One 128-sample block straddles the boundary at 44.1/48 kHz.
    for (const blocks of [levels.song, levels.click]) {
      assert.ok(blocks.every(([time, peak]) => time >= clicks[0].when - .004 || peak < .001),
        "Sound escaped before the requested first count");
    }
    for (const [i, click] of clicks.entries()) {
      assert.equal(click.label, 1 + i % length, "Expected one click per count, including across the loop boundary");
      if (i) assert.ok(Math.abs(click.when - clicks[i-1].when - interval / rate) < .008, "Uneven clicks");
      const song = attack(levels.song, click.when, rate, "song");
      const tick = attack(levels.click, click.when, rate, "metronome");
      const minPeak = i === 0 && rate >= 1 ? .25 : .12;
      assert.ok(song.peak > minPeak, "Quiet attack at count " + (i + 1) + ": " + song.peak);
      const delta = Math.abs(song.half - tick.half);
      assert.ok(delta < 35, "Audible offset " + JSON.stringify({ song, tick }));
      errors.push(delta);
      offsets.push(song.faint - tick.half);
    }
    const median = offsets.sort((a,b) => a - b)[Math.floor(offsets.length / 2)];
    assert.ok(median >= -90, "Excessive pre-echo " + offsets);
    return { worst: Math.max(...errors), median };
  } finally {
    await context.close();
  }
}

for (const engine of [chromium, webkit]) {
  test(engine.name() + " music vs click, first beat and " + laps + " laps", { timeout: 120000 + 12000 * laps }, async (t) => {
    const browser = await engine.launch(engine === chromium ? { args: ["--mute-audio"] } : {});
    try {
      for (const rate of [1, .5, .25, 2]) {
        await t.test(rate + "×", async (entry) => {
          const { worst, median } = await measure(browser, rate, engine === webkit);
          entry.diagnostic("Maximum absolute half-peak difference " + worst.toFixed(1)
            + " ms, median faint onset " + median.toFixed(1) + " ms");
        });
      }
      await t.test("1 to the next 1, two full eights without a duplicate click", () =>
        measure(browser, 1, engine === webkit, false, 8));
      await t.test("fast start in the middle of a song keeps the preceding sound out", () =>
        measure(browser, 2, engine === webkit, false, 8));
      if (engine === chromium) {
        await t.test("timer during play startup", () => measure(browser, 1, false, true));
      }
    } finally {
      await browser.close();
    }
  });
}
