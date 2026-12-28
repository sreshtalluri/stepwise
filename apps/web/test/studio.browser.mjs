/**
 * Run against a local preview or STUDIO_URL. Only the original sample and an
 * in-memory song are used. No invite, private clip, or processing job is needed.
 */
import { test, describe, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, devices, firefox, webkit } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { installSilentAudio } from "./silentAudio.mjs";

const origin = process.env.STUDIO_URL || "http://127.0.0.1:3036";
const withModel = process.env.STUDIO_DEVICE_COUNTS === "1";
const sample = "/lesson/side-to-side";
const mp4 = fileURLToPath(new URL("../public/sample/side-to-side.mp4", import.meta.url));

function button(scope, name) {
  return scope.getByRole("button", { name, exact: typeof name === "string" }).first();
}

async function ready(page, time) {
  await page.waitForFunction((t) => {
    const v = document.querySelector("video.ls-video");
    return v?.readyState >= 2 && !v.seeking &&
      (t === null || (v.paused && Math.abs(v.currentTime - t) < .04));
  }, time ?? null);
}

async function layout(page, inLesson = false) {
  // Wait for both CSS layout and the useMedia subscription after rotation.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const issues = await page.evaluate((lesson) => {
    const errors = [];
    if (document.documentElement.scrollWidth > innerWidth + 1) errors.push("horizontal overflow");
    if (lesson) {
      if (document.documentElement.scrollHeight > innerHeight + 1) errors.push("vertical overflow");
      for (const sel of [".st-play", ".st-counts", ".st-speed-key", ".st-loop-key", ".st-camera"]) {
        const r = document.querySelector(sel).getBoundingClientRect();
        if (!r.height || r.top < -1 || r.left < -1 || r.bottom > innerHeight + 1 || r.right > innerWidth + 1) errors.push(sel);
      }
    }
    return errors;
  }, inLesson);
  assert.deepEqual(issues, [], JSON.stringify(page.viewportSize()));
}

// The WebGL canvas can exist and still be empty. Inspect a composited frame of
// the original sample's teal figure and verify that its head and feet fit.
async function checkMesh(page) {
  const pane = page.locator(".ls-model").first();
  await pane.locator("canvas").waitFor();
  await page.locator(".ls-wait").first().waitFor({ state: "hidden" });
  const frame = async () => page.evaluate(async (png) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(png), c => c.charCodeAt(0))], { type: "image/png" }));
    const canvas = document.createElement("canvas");
    const w = canvas.width = bitmap.width, h = canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    context.drawImage(bitmap, 0, 0);
    const pixels = context.getImageData(0, 0, w, h).data;
    let min = h, max = 0, n = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i+1] - pixels[i] < 24 || pixels[i+2] - pixels[i] < 23) continue;
      const y = Math.floor(i / 4 / w);
      min = Math.min(min, y);
      max = Math.max(max, y);
      n++;
    }
    return { top: min / h, bottom: max / h, fraction: n / (w*h) };
  }, (await pane.screenshot()).toString("base64"));
  for (let i = 0; ; i++) {
    const m = await frame();
    if (m.fraction > .01 && m.top > 0 && m.bottom < .998 && m.bottom - m.top > .52) break;
    assert.ok(i < 6, "Unexpected framing " + JSON.stringify(m));
    await page.waitForTimeout(200);
  }
}

// Short, regular attacks at 120 BPM. The sample video itself is 100 BPM.
function clickTrack() {
  const hz = 22050, n = hz * 15;
  const wav = Buffer.alloc(44 + n * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(hz, 24);
  wav.writeUInt32LE(hz * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const t = i / hz % .5;
    wav.writeInt16LE(24000 * Math.sin(2 * Math.PI * 440 * t) * Math.exp(-45 * t), 44 + i * 2);
  }
  return { name: "practice.wav", mimeType: "audio/wav", buffer: wav };
}

// YouTube determines the available rates and can refuse embedding per video.
// Simulate the public player API so regression tests work without third-party media.
function installPlayer() {
  window.YT = {
    Player: class {
      time = 0;
      state = 2;
      seeks = 0;
      constructor(frame, { events }) {
        this.events = events;
        window.player = this;
        queueMicrotask(() => events.onReady({ target: this }));
      }
      getCurrentTime() { return this.time; }
      getPlayerState() { return this.state; }
      getDuration() { return 30; }
      getAvailablePlaybackRates() { return [.5, 1, 1.25]; }
      setPlaybackRate(data) { this.events.onPlaybackRateChange({ data }); }
      playVideo() { this.state = 1; }
      pauseVideo() { this.state = 2; }
      seekTo(t) { this.time = t; this.seeks++; }
      destroy() {}
    },
  };
}

const profiles = {
  desktop: [chromium, { viewport: { width: 1366, height: 768 } }],
  phone: [webkit, { viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true }],
  android: [chromium, devices["Pixel 7"]],
  firefox: [firefox, { viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" }],
};
for (const profile of (process.env.STUDIO_PROFILES || "desktop,phone").split(",")) {
  assert.ok(Object.hasOwn(profiles, profile), "Unknown STUDIO_PROFILES entry " + profile);
  const [engine, options] = profiles[profile];
  const mobile = !!options.isMobile;
  describe(engine.name() + (mobile ? " touch" : " desktop"), () => {
    let browser, context, page, errors;
    const press = (name) => button(page, name)[mobile ? "tap" : "click"]();
    const visit = (path) => page.goto(path, { waitUntil: "load" });
    const dialog = () => page.locator("dialog[open]");
    // Chromium's mobile profile exercises native touch capture. WebKit and
    // desktop exercise the same controls with a moving mouse.
    async function drag(from, to) {
      if (mobile && engine === chromium) {
        const session = await context.newCDPSession(page);
        try {
          await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
          await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [to] });
          await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        } finally { await session.detach(); }
      } else {
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(to.x, to.y, { steps: 6 });
        await page.mouse.up();
      }
    }
    const center = async locator => {
      const { x, y, width, height } = await locator.boundingBox();
      return { x: x + width / 2, y: y + height / 2 };
    };
    before(async () => {
      browser = await engine.launch(engine === chromium ? { args: ["--enable-unsafe-swiftshader", "--mute-audio"] } : {});
    });
    beforeEach(async () => {
      errors = [];
      context = await browser.newContext({ baseURL: origin, ...options });
      await installSilentAudio(context);
      page = await context.newPage();
      page.setDefaultTimeout(15000);
      page.setDefaultNavigationTimeout(45000);
      page.on("pageerror", (e) => errors.push(e.message));
      // External error reports also use /api/. The context intercepts
      // those separately so they can never reach the reporting service.
      await page.route(new URL("/api/**", origin).href, async (route) => {
        const request = route.request();
        if (["GET", "HEAD"].includes(request.method())) return route.continue();
        errors.push("Unexpected " + request.method() + " " + new URL(request.url()).pathname);
        await route.abort();
      });
    });
    afterEach(async () => {
      await context?.close();
      assert.deepEqual(errors, []);
    });
    after(async () => browser?.close());

    test("home sample, paused seek before first play, lesson and keyboard", async () => {
      let reports = 0;
      page.on("request", (req) => {
        if (new URL(req.url()).hostname.endsWith(".sentry.io")) reports++;
      });
      await visit("/");
      await press("Preview count 4");
      await page.waitForFunction(() => {
        const v = document.querySelector(".home-example video");
        return v?.readyState >= 2 && Math.abs(v.currentTime - 1.8) < .04;
      });
      await press(/^Half speed/);
      await press("Play sample");
      await page.waitForFunction(() => {
        const v = document.querySelector(".home-example video");
        return v.playbackRate === .5 && v.currentTime > 2;
      });
      await press("Pause sample");
      await page.getByRole("link", { name: /Try the lesson/ }).first().click();
      await ready(page);
      await layout(page, true);
      await press("Next beat");
      await ready(page, .6);
      await page.keyboard.press("Shift+ArrowRight");
      await ready(page, .9);
      await page.keyboard.press("ArrowLeft");
      await ready(page, .6);
      await press(/^Counts and timing/);
      await press("1 and 5");
      assert.equal(await button(page, "Reset counts").isEnabled(), true);
      await press("Done");
      await page.reload();
      await ready(page);
      await press(/^Counts and timing/);
      await press("Reset counts");
      assert.equal(await button(page, "Reset counts").isEnabled(), false);
      await press("Done");
      assert.equal(reports, 0, "ordinary navigation should send no browser error or session reports");
    });

    test("share a lesson with native share or a copyable link", async () => {
      await page.addInitScript(() => {
        const state = window.lessonShareTest = {
          mode: "success", shares: [], copies: [], clipboardDenied: true,
        };
        const share = async data => {
          state.shares.push(data);
          if (state.mode === "cancel") throw new DOMException("Canceled", "AbortError");
          if (state.mode === "error") throw new DOMException("Denied", "NotAllowedError");
        };
        Object.defineProperties(navigator, {
          share: { get: () => state.mode === "unsupported" ? undefined : share },
          canShare: { get: () => state.mode === "success" ? undefined : () => state.mode !== "cannotShare" },
          clipboard: { value: {
            async writeText(text) {
              state.copies.push(text);
              if (state.clipboardDenied) throw new DOMException("Denied", "NotAllowedError");
            },
          } },
        });
      });
      await visit(sample + "?via=preview&sync=1&token=private#position");
      const url = new URL(sample + "?via=share", origin).href;
      const shareDialog = page.getByRole("dialog", { name: "Share lesson", exact: true });
      const link = shareDialog.getByRole("textbox", { name: "Lesson link", exact: true });
      const setMode = value => page.evaluate(value => { window.lessonShareTest.mode = value; }, value);
      const readState = () => page.evaluate(() => window.lessonShareTest);

      for (const nativeMode of ["success", "cancel"]) {
        await setMode(nativeMode);
        await press("Share lesson");
        const { shares, copies } = await readState();
        assert.equal(shares.length, nativeMode === "success" ? 1 : 2);
        assert.equal(shares.at(-1).url, url);
        assert.match(shares.at(-1).title, /Stepwise/i);
        assert.deepEqual(copies, []);
        assert.equal(await shareDialog.count(), 0);
      }

      for (const fallbackMode of ["error", "cannotShare", "unsupported"]) {
        await setMode(fallbackMode);
        await press("Share lesson");
        await shareDialog.waitFor();
        assert.equal(await link.inputValue(), url);
        assert.ok(await link.evaluate(input => input.readOnly));
        const { shares, copies } = await readState();
        assert.equal(shares.length, 3);
        assert.deepEqual(copies, []);
        if (fallbackMode !== "unsupported") await press("Close");
      }

      await press("Copy link");
      await shareDialog.getByRole("status").filter({ hasText: /select|hold/i }).waitFor();
      const selection = await link.evaluate(input => ({
        focused: document.activeElement === input,
        text: input.value.slice(input.selectionStart, input.selectionEnd),
      }));
      assert.deepEqual(selection, { focused: true, text: url });
      await page.evaluate(() => { window.lessonShareTest.clipboardDenied = false; });
      await press("Copy link");
      await shareDialog.getByRole("status").filter({ hasText: /Link copied/i }).waitFor();
      await press("Close");

      await press("Lesson options");
      await press("Copy lesson link");
      await dialog().getByRole("status").filter({ hasText: /Lesson link copied/i }).waitFor();
      assert.deepEqual((await readState()).copies, [url, url, url]);
    });

    test("home controls wait for hydration, then seek count four", async () => {
      let releaseScripts;
      const scriptsReady = new Promise(resolve => { releaseScripts = resolve; });
      await page.route("**/_next/static/**/*.js*", async route => {
        await scriptsReady;
        await route.continue();
      });
      try {
        await page.goto("/", { waitUntil: "commit" });
        assert.ok(await button(page, "Preview count 4").isDisabled());
        assert.ok(await button(page, "Choose a video").isDisabled());
        for (const text of ["Loading sample controls", "Loading video controls"]) {
          await page.getByRole("status").filter({ hasText: text }).waitFor({ state: "attached" });
        }
        assert.equal(await page.getByRole("link", { name: /Try the lesson/ }).first().getAttribute("href"), sample);
      } finally {
        releaseScripts();
      }
      await press("Preview count 4");
      assert.ok(await button(page, "Choose a video").isEnabled());
      await page.waitForFunction(() => {
        const video = document.querySelector(".home-example video");
        return video?.readyState >= 2 && Math.abs(video.currentTime - 1.8) < .04;
      });
    });

    test("choose an eight, draw a loop and adjust either beat without losing a paused frame", async () => {
      await visit(sample);
      await ready(page);
      const slider = (name) => page.getByRole("slider", { name, exact: true });
      const check = async (scope, a, b) => {
        for (const [name, t] of [["Loop start",a],["Loop end",b]]) {
          const edge = scope.getByRole("slider", { name, exact: true });
          const at = Number(await edge.getAttribute("aria-valuenow"));
          assert.ok(Math.abs(at - t) < .001, name + " at " + at + ", expected " + t);
        }
      };
      await slider("Video position").fill("6.45");
      await ready(page, 6.45);
      await press(/^Loop a section/);
      await check(dialog(), 4.8,9.6);
      await press("Close");
      assert.equal(await page.locator("main").getAttribute("data-loop"), "false");
      await ready(page, 6.45);
      await press(/^Loop a section/);
      await press("End one beat earlier");
      await check(dialog(), 4.8,9);
      await ready(page, 6.45);
      await press("1 → next 1");
      await check(dialog(), 4.8,9.6);
      const ruler = dialog().locator(".st-ruler");
      const mark = n => center(ruler.locator(".st-ruler-tick").nth(n - 1));
      await drag(await mark(7), await mark(3));
      await check(dialog(), 6,8.4);
      assert.equal(await dialog().getByRole("status").textContent(), "4 beats");
      await drag(await center(ruler.locator(".st-edge i").first()), await mark(1));
      await drag(await center(ruler.locator(".st-edge i").last()), await mark(9));
      await check(dialog(), 4.8,9.6);
      await press("Next eight");
      await check(dialog(), 9.6,14.4);
      assert.equal(await button(dialog(), "Next eight").isDisabled(), true);
      await dialog().getByLabel("Choose an eight").selectOption("0");
      await press("16");
      await check(dialog(), 0,9.6);
      await dialog().getByRole("slider", { name: "Loop end" }).press("ArrowLeft");
      await check(dialog(), 0,9);
      await press("1 → next 1");
      await press("Close");
      await check(page, 0,4.8);
      assert.match(await slider("Loop end").getAttribute("aria-valuetext"), /Count 1, 0:04.80/);
      const strip = page.locator(".st-count-row .st-counts button");
      await drag(await center(strip.nth(1)), await center(strip.nth(3)));
      await check(page, .6,2.4);
      assert.equal(await page.locator('.st-count-row [data-loop="true"]').count(), 3);
      const handle = await center(page.locator(".st-track .st-edge i").last());
      const width = (await page.locator(".st-track").boundingBox()).width;
      await drag(handle, { x: handle.x + width * 1.31 / 14.4, y: handle.y });
      await check(page, .6,3.6);
      await press(/^Loop a section/);
      await press("Exact time");
      await press("End 50ms later");
      await press("Beats");
      await check(dialog(), .6,3.65);
      await press("Start one beat earlier");
      await check(dialog(), 0,3.65);
      await page.setViewportSize({ width: 568, height: 320 });
      await layout(page);
      const fits = await dialog().evaluate(el => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1);
      assert.ok(fits, "the beat editor and actions should fit on a short landscape phone");
    });

    test("one to the next one follows an edited downbeat and skips the leading pickup", async () => {
      await visit(sample);
      await ready(page);
      await press(/^Counts and timing/);
      await press("1 and 5");
      await press("Done");
      await press(/^Loop a section/);
      await dialog().getByText("From 1").waitFor();
      await dialog().getByText("Until 1").waitFor();
      await dialog().getByText("8 beats").waitFor();
      const eight = dialog().getByLabel("Choose an eight");
      assert.equal(await eight.inputValue(), "1");
      const firstOne = await dialog().getByRole("slider", { name: "Loop start" }).getAttribute("aria-valuenow");
      assert.ok(Math.abs(Number(firstOne) - 2.4) < .0001);
      await press("Play loop");
      await page.waitForFunction(() => {
        const v = document.querySelector(".ls-video");
        return !v.paused && v.currentTime >= 2.39 && v.currentTime < 7.2;
      });
      await press("Pause");
      const nextOne = await page.getByRole("slider", { name: "Loop end" }).getAttribute("aria-valuenow");
      assert.ok(Math.abs(Number(nextOne) - 7.2) < .0001);
      await press(/^Loop a section/);
      await press("Previous eight");
      assert.equal(await eight.inputValue(), "0");
      await press("Next eight");
      await press("Next eight");
      await press("Next eight");
      assert.equal(await eight.inputValue(), "3");
      await dialog().getByText("4 beats").waitFor();
      await dialog().getByText("Until 5").waitFor();
    });

    test("first scrub, keyboard, A/B markers and moving a cut while paused", async () => {
      await visit(sample);
      await ready(page);
      const scrub = (name, value) => page.getByRole("slider", { name }).fill(value.toFixed(2));
      await scrub("Video position", 11.37);
      await ready(page, 11.37);
      await page.getByRole("slider", { name: "Video position" }).press("ArrowLeft");
      await ready(page, 11.36);
      await press(/^Loop a section/);
      await press("Exact time");
      await scrub("Loop marker position", 2.09);
      await ready(page, 2.09);
      await press("Set A");
      await scrub("Loop marker position", 3.17);
      await ready(page, 3.17);
      await press("Set B");
      await ready(page, 2.09);
      await press("Close");
      const edge = async (name) => Number(await page.getByRole("slider", { name }).getAttribute("aria-valuenow"));
      assert.ok(Math.abs(await edge("Loop start") - 2.09) < .01);
      assert.ok(Math.abs(await edge("Loop end") - 3.17) < .01);
      if (mobile) await press(/^Step by step/);
      await press("Edit step 2");
      await scrub("Cut position", 1.47);
      await ready(page, 1.47);
      await press("Split here");
      if (mobile) await press(/^Step by step/);
      await button(page, "Edit step 13").waitFor();
    });

    test("repeated audio-clock wraps, live speed and range changes", async () => {
      await visit(sample + "?sync=1");
      await ready(page);
      await press("Next beat");
      await ready(page, .6);
      await press(/^Playback speed/);
      await press("0.5×");
      await press(/^Loop a section/);
      await press("2");
      await press("Play loop");
      await page.waitForFunction(() => document.querySelector("pre")?.textContent.includes("clock audio"));
      const slider = (name) => page.getByRole("slider", { name });
      const edge = async (name) => Number(await slider(name).getAttribute("aria-valuenow"));
      const span = async () => (await edge("Loop end")) - (await edge("Loop start"));
      assert.ok(Math.abs(await span() - 1.2) < .01);
      const laps = async (n) => page.waitForFunction((min) =>
        Number(document.querySelector("pre")?.textContent.match(/wraps (\d+)/)?.[1]) >= min, n);
      await page.evaluate(() => {
        window.escaped = false;
        new MutationObserver(() => {
          if (document.querySelector('[aria-current="true"][data-count][data-loop="false"]')) window.escaped = true;
        }).observe(document.querySelector(".st-counts"), { attributes: true, subtree: true });
      });
      await laps(2);
      assert.equal(await page.evaluate(() => window.escaped), false);
      await press(/^Playback speed/);
      await press("1.25×");
      await press(/^Loop a section/);
      await press("1");
      await press("Close");
      await laps(6);
      assert.ok(Math.abs(await span() - .6) < .01);
      await press("Pause");
      const t = await page.locator(".ls-video").evaluate((v) => v.currentTime);
      assert.ok(t >= (await edge("Loop start")) - .05 && t < (await edge("Loop end")) + .05);
      await press(/^Loop a section/);
      await button(dialog(), "Clear loop").click();
      assert.equal(await page.locator("main").getAttribute("data-loop"), "false");
    });
    test("grouped roles, focus and a saved video-only dancer when models arrive first", async () => {
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "share", { value: undefined });
      });
      // Exercise the UI and network ordering with generated motion. The CV
      // grouping itself is tested against tracks in the pipeline suite.
      const doc = JSON.parse(readFileSync(mp4.replace(/mp4$/, "json"), "utf8"));
      doc.persons.push({ ...doc.persons[0], track_id: 4, person_id: "second" });
      const times = doc.sample_times_s.filter((_, i) => i % 2 === 0);
      const dancers = [1, 2, 4].map((id, i) => ({
        id, points: times.map(t => Array.from({ length: 17 }, (_, j) =>
          [.2 + .3*i + .04*Math.sin(j+t), .2 + .024*j])),
      }));
      let delayed = false;
      await page.route("**/api/jobs/job_studio_qa/**", async (route) => {
        const key = new URL(route.request().url()).pathname.split("/").pop();
        if (key === "result") return route.fulfill({ json: doc });
        if (key === "video") return route.continue({ url: new URL("/sample/side-to-side.mp4", origin).href });
        if (key === "detections") {
          if (delayed) await new Promise(resolve => setTimeout(resolve, 650));
          return route.fulfill({ json: { fps: 15, width: 768, height: 960, times, dancers,
            routines: [{ lead: 1, members: [1, 2] }, { lead: 4, members: [4] }] } });
        }
        return route.fulfill({ status: 404 });
      });
      await visit("/lesson/job_studio_qa");
      await ready(page);
      await dialog().getByText("Dancer 3", { exact: true }).waitFor();
      assert.equal(await dialog().locator("section").count(), 2);
      await dialog().locator(".st-person").nth(1).click();
      await button(page, "Share lesson").waitFor();
      assert.equal(await button(page, "Back").count(), 0);
      await press("Focus on dancer 2");
      await page.waitForFunction(() => getComputedStyle(document.querySelector(".st-media")).transform !== "none");
      await press("Mirror");
      await press("Choose a dancer");
      await dialog().locator(".st-person").nth(2).click();
      await press("Full frame");
      await button(page, "Focus on dancer 3").waitFor();
      await button(page, "Back").waitFor();
      await press("Choose a dancer");
      await dialog().locator(".st-person").nth(1).click();
      delayed = true;
      await page.reload();
      await ready(page);
      await button(page, "Focus on dancer 2").waitFor();
      assert.equal(await dialog().count(), 0);
      assert.equal(await button(page, "Back").count(), 0);
      assert.equal(await page.locator("pre").count(), 0);
      await press("Lesson options");
      assert.equal(await dialog().getByRole("button", { name: "Copy sync diagnostics" }).count(), 0);
      await page.evaluate(() => {
        const key = "stepwise.my-lessons.v1";
        const saved = JSON.parse(localStorage.getItem(key) ?? "[]");
        saved.push({ id: "job_pending_qa", title: "Preparing lesson", durationS: 0,
          dancers: 0, pending: true, lastOpened: Date.now() });
        localStorage.setItem(key, JSON.stringify(saved));
      });
      await dialog().getByRole("link", { name: "My lessons", exact: true }).click();
      await page.waitForURL("**/lessons");
      const pending = page.getByRole("listitem").filter({ hasText: "Preparing lesson" });
      await pending.getByRole("link", { name: /Open progress/ }).waitFor();
      assert.equal(await pending.getByRole("button", { name: /^Share lesson/ }).count(), 0);
      await page.setViewportSize({ width: 568, height: 320 });
      await press(/^Share lesson,/);
      const shareDialog = page.getByRole("dialog", { name: "Share lesson", exact: true });
      await shareDialog.waitFor();
      const url = new URL("/lesson/job_studio_qa?via=share", origin).href;
      assert.equal(await shareDialog.getByRole("textbox", { name: "Lesson link" }).inputValue(), url);
      await layout(page);
      const fits = await shareDialog.evaluate(el =>
        el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1);
      assert.ok(fits, "the share dialog should fit on a short landscape phone");
    });

    test("late dancer selection preserves the frame and jump to move stays paused", async () => {
      const doc = JSON.parse(readFileSync(mp4.replace(/mp4$/, "json"), "utf8"));
      const times = doc.sample_times_s.filter((_, i) => i % 2 === 0);
      const rest = [
        [.5, .12], [.48, .11], [.52, .11], [.46, .12], [.54, .12],
        [.44, .24], [.56, .24], [.42, .36], [.58, .36], [.41, .49], [.59, .49],
        [.46, .4], [.54, .4], [.46, .62], [.54, .62], [.46, .84], [.54, .84],
      ];
      const dancers = [1, 2].map((id) => ({
        id,
        points: times.map((t) => {
          const start = id === 1 ? 0 : 7;
          const move = t >= start ? .1 * Math.sin(5 * (t - start)) : 0;
          return rest.map(([x, y], j) => [
            x + (id === 1 ? -.2 : .2) +
              ([7, 9, 13, 15].includes(j) ? move : [8, 10, 14, 16].includes(j) ? -move : 0),
            y,
          ]);
        }),
      }));
      await page.route("**/api/jobs/job_late_solo/**", (route) => {
        const key = new URL(route.request().url()).pathname.split("/").pop();
        if (key === "result") return route.fulfill({ json: doc });
        if (key === "video") return route.continue({ url: new URL("/sample/side-to-side.mp4", origin).href });
        if (key === "detections") return route.fulfill({ json: { fps: 15, width: 768, height: 960,
          times, dancers, routines: [{ lead: 1, members: [1] }, { lead: 2, members: [2] }] } });
        return route.fulfill({ status: 404 });
      });
      await visit("/lesson/job_late_solo?sync=1");
      await ready(page);
      await page.waitForFunction(() => document.querySelector("pre")?.textContent.includes("clock "));
      await dialog().getByText("Dancer 2", { exact: true }).waitFor();
      assert.equal(await dialog().getByRole("button", { name: /^Jump to move/ }).count(), 1);
      await dialog().locator(".st-person").first().click();
      await page.getByRole("slider", { name: "Video position" }).fill("2.27");
      await ready(page, 2.27);
      await press("Choose a dancer");
      await dialog().locator(".st-person").nth(1).click();
      await ready(page, 2.27);
      await button(page, "Focus on dancer 2").waitFor();
      await press("Focus on dancer 2");
      await button(page, "Full frame").waitFor();
      await press("Full frame");
      await button(page, "Focus on dancer 2").waitFor();
      await ready(page, 2.27);
      await press("Choose a dancer");
      await dialog().locator(".st-person").first().click();
      await ready(page, 2.27);
      await press("Choose a dancer");
      await layout(page);
      const fits = await dialog().locator(".st-person-jump").evaluate(b =>
        b.scrollWidth <= b.clientWidth + 1 && b.parentElement.querySelector(".st-person").parentElement === b.parentElement);
      assert.ok(fits, "The shortcut should fit alongside its dancer card");
      await page.evaluate(() => {
        window.lateSoloPlayEvents = 0;
        document.addEventListener("play", (e) => {
          if (e.target.matches(".ls-video")) window.lateSoloPlayEvents++;
        }, true);
      });
      await press(/^Jump to move.*for Dancer 2/);
      await dialog().waitFor({ state: "hidden" });
      await button(page, "Focus on dancer 2").waitFor();
      await ready(page);
      const t = await page.locator(".ls-video").evaluate(v => v.currentTime);
      assert.ok(t > 6.3 && t < 7, "Expected a lead-in to the solo");
      await ready(page, t);
      await page.waitForTimeout(250);
      await ready(page, t);
      assert.equal(await page.evaluate(() => window.lateSoloPlayEvents), 0);
      await press("Lesson options");
      // Exercise both browser permissions without modifying the host clipboard.
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
          async writeText(text) {
            if (window.copiedDiagnostics) throw new DOMException("Denied", "NotAllowedError");
            window.copiedDiagnostics = text;
          },
        } });
      });
      await press("Copy sync diagnostics");
      await dialog().getByText("Sync diagnostics copied.", { exact: true }).waitFor();
      assert.ok(await page.evaluate(() => window.copiedDiagnostics.startsWith("clock ") &&
        window.copiedDiagnostics.endsWith(navigator.userAgent) && !window.copiedDiagnostics.includes(location.pathname)));
      await press("Copy sync diagnostics");
      await dialog().locator('p[role="status"]').filter({ hasText: /^clock / }).waitFor();
      await press("Close");
    });

    test("recover a missed dancer on request without restarting the video", async () => {
      const doc = JSON.parse(readFileSync(mp4.replace(/mp4$/, "json"), "utf8"));
      let status = "available", requests = 0, posts = 0;
      await page.route("**/api/jobs/job_recover_qa/**", async (route) => {
        const req = route.request();
        const key = new URL(req.url()).pathname.split("/").pop();
        if (key === "video") return route.continue({ url: new URL("/sample/side-to-side.mp4", origin).href });
        if (key === "result") return route.fulfill({ json: doc });
        if (key === "extras") {
          requests++;
          return route.fulfill({ json: { extras: [{ id: 7, status, seconds_on_screen: 11,
            thumb: { time: 3.2, box: [.32,.12,.65,.92] } }] } });
        }
        if (key === "7" && req.method() === "POST") {
          posts++;
          if (posts === 1) return route.fulfill({ status: 403, json: { detail: { error: { message: "Try your code again" } } } });
          status = "processing";
          return route.fulfill({ json: { id: 7, status } });
        }
        return route.fulfill({ status: 404 });
      });
      await visit("/lesson/job_recover_qa");
      await ready(page);
      await press("Next beat");
      await ready(page, .6);
      await press(/^Playback speed/);
      await press("0.5×");
      await press("Views");
      assert.equal(requests, 0);
      await press("Someone missing?");
      await dialog().locator(".st-shot img").waitFor();
      const code = page.getByLabel("Preview invite code");
      if (await code.count()) await code.fill("test");
      await press("Add this dancer");
      await dialog().getByText("Try your code again").waitFor();
      await press("Add this dancer");
      await dialog().getByText(/Keep practicing while/).waitFor();
      await press("Keep practicing");
      await ready(page, .6);
      await press("Play");
      await page.waitForFunction(() => document.querySelector(".ls-video").currentTime > 1.2);
      await press("Pause");
      const pausedAt = await page.locator(".ls-video").evaluate((v) => v.currentTime);
      doc.persons.push({ ...doc.persons[0], track_id: 7, person_id: "missed" });
      status = "added";
      await press("New dancer ready");
      await press("Practice with this dancer");
      await button(page, "Choose a dancer").waitFor();
      await ready(page, pausedAt);
      assert.equal(await page.locator(".ls-video").evaluate((v) => v.playbackRate), .5);
      await press("Choose a dancer");
      await dialog().getByText("Dancer 2").waitFor();
      assert.equal(await dialog().locator(".st-person").nth(1).getAttribute("aria-pressed"), "true");
      assert.equal(posts, 2);
      await press("Keep current dancer");
      await page.reload();
      await ready(page);
      await press("Choose a dancer");
      assert.equal(await dialog().locator(".st-person").nth(1).getAttribute("aria-pressed"), "true");
    });

    test("learn, join, edit and resume a step", async () => {
      await visit(sample);
      await ready(page);
      const steps = async () => {
        if (mobile) await press(/^Step by step/);
        return mobile ? dialog() : page.locator(".st-side");
      };
      await (await steps()).locator(".st-step-play").nth(1).click();
      await button(page, "Pause").waitFor();
      await press("Got it");
      await press("Pause");
      const list = await steps();
      assert.equal(await list.locator('[data-done="true"]').count(), 1);
      await press("Join previous");
      await button(page, "Pause").waitFor();
      await press("Pause");
      await steps();
      await press("Edit step 3");
      await page.locator("#st-name").fill("My arm swing");
      await press("Save");
      await (await steps()).getByText("My arm swing", { exact: true }).first().waitFor();
      await page.reload();
      await ready(page);
      await (await steps()).getByText("My arm swing", { exact: true }).first().waitFor();
      assert.equal(await list.locator('[data-done="true"]').count(), 1);
    });

    test("names, marks and free practice survive late timing, new dancers and reload", async () => {
      const doc = JSON.parse(readFileSync(mp4.replace(/mp4$/, "json"), "utf8"));
      const times = doc.sample_times_s.filter((_, i) => i % 2 === 0);
      const dancers = [1, 2].map(id => ({
        id, points: times.map(t => Array.from({ length: 17 }, (_, j) =>
          [.3 * id + .08 * Math.sin(j + 4 * t), .2 + .024 * j])),
      }));
      let finished = false;
      await page.route(/\/api\/jobs\/job_steps_qa(?:\/.*)?$/, route => {
        const key = new URL(route.request().url()).pathname.split("/").pop();
        if (key === "job_steps_qa") return route.fulfill({ json: { job_id: key,
          stage_message: "Preparing the lesson", progress: finished ? 1 : .4,
          state: finished ? "succeeded" : "processing", milestones: {} } });
        if (key === "video") return route.continue({ url: new URL("/sample/side-to-side.mp4", origin).href });
        if (key === "result") return route.fulfill({ json: doc });
        if (key === "detections") return route.fulfill({ json: { times, dancers, fps: 15,
          width: 768, height: 960, routines: [{ lead: 1, members: [1, 2] }] } });
        return route.fulfill({ status: 404 });
      });
      const showList = async () => {
        if (mobile) await press(/^Step by step/);
        return mobile ? dialog() : page.locator(".st-side");
      };
      const closeList = async () => { if (mobile) await press("Close"); };
      const title = "Left foot behind";
      const checkMarked = async () => {
        const list = await showList();
        await list.locator('[data-done="true"]').getByText(title, { exact: true }).waitFor();
        assert.equal(await list.locator('[data-done="true"]').count(), 1);
        await closeList();
      };
      await visit("/job/job_steps_qa");
      await ready(page);
      await page.getByRole("slider", { name: "Video position" }).fill("6.27");
      await ready(page, 6.27);
      await press("Play");
      await page.waitForFunction(() => document.querySelector(".ls-video").currentTime > 6.7);
      await press("Pause");
      const paused = await page.locator(".ls-video").evaluate(v => v.currentTime);
      await showList();
      await press("Edit step 2");
      await page.locator("#st-name").fill(title);
      await press("Save");
      await showList();
      await press("Edit step 2");
      await press("Mark as learned");
      const resume = await page.evaluate(() => JSON.parse(localStorage.getItem("stepwise.practice.v1.job_steps_qa.beat")).resume);
      assert.ok(Math.abs(resume - paused) < .1, "A later edit lost the pause point");
      // Let analysis finish while typing. The meaning of "step 4" may
      // change, but the editor must still point at the original movement.
      await showList();
      await press("Edit step 4");
      const range = page.getByRole("slider", { name: "Cut position" });
      const edges = async () => [await range.getAttribute("min"), await range.getAttribute("max")];
      const original = await edges();
      await page.locator("#st-name").fill("Turn and stop");
      finished = true;
      await page.locator('[aria-label="Choose a dancer"]').waitFor({ state: "attached" });
      assert.deepEqual(await edges(), original);
      await press("Save");
      await checkMarked();
      await press(/^Counts and timing/);
      await press("Set 1 exactly here");
      await press("Done");
      await checkMarked();
      await press("Choose a dancer");
      await dialog().locator(".st-person").nth(1).click();
      const list = await showList();
      assert.equal(await list.locator('[data-done="true"]').count(), 0);
      assert.equal(await list.getByText(title, { exact: true }).count(), 0);
      await closeList();
      await press("Choose a dancer");
      await dialog().locator(".st-person").first().click();
      await page.reload();
      await ready(page);
      await button(page, "Choose a dancer").waitFor();
      await checkMarked();
      const kept = await showList();
      const saved = kept.locator(".st-step").filter({ hasText: "Turn and stop" });
      await saved.locator(".st-edit").click();
      assert.deepEqual(await edges(), original);
    });

    test("timing correction download contains only timing and disappears after reset", async () => {
      await visit(sample);
      await ready(page);
      await press(/^Counts and timing/);
      const timing = dialog();
      await press("1 and 5");
      await timing.getByText("Export this timing correction", { exact: true }).click();
      const downloadPromise = page.waitForEvent("download");
      await press("Download timing example");
      const download = await downloadPromise;
      assert.equal(download.suggestedFilename(), "stepwise-timing.json");
      const data = JSON.parse(readFileSync(await download.path(), "utf8"));
      assert.deepEqual(Object.keys(data).sort(), ["corrected", "duration_s", "format", "suggested"]);
      assert.equal(data.format, "stepwise.timing.v1");
      assert.equal(data.suggested.count_one_s, 0);
      assert.ok(Math.abs(data.corrected.count_one_s - 2.4) < .00001);
      assert.equal(JSON.stringify(data).includes("side-to-side"), false);
      assert.equal(JSON.stringify(data).includes("lesson"), false);

      await press("Reset counts");
      assert.equal(await timing.getByText("Export this timing correction", { exact: true }).count(), 0);
    });

    test("a blocked notebook warns on pause and keeps edits in this visit", async () => {
      await page.addInitScript(() => {
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (key.startsWith("stepwise.practice.")) throw new DOMException("Full", "QuotaExceededError");
          return write.call(this, key, value);
        };
      });
      await visit(sample);
      await ready(page);
      await press("Play");
      await page.waitForFunction(() => document.querySelector(".ls-video").currentTime > .8);
      await press("Pause");
      if (mobile) await press(/^Step by step/);
      await page.getByText(/Changes last for this visit/).waitFor();
      await press("Edit step 2");
      await page.locator("#st-name").fill("Keep for now");
      await press("Save");
      if (mobile) await press(/^Step by step/);
      await page.getByText("Keep for now", { exact: true }).first().waitFor();
    });

    test("mirror, 3D back view and rotation into narrow heights", async () => {
      await visit(sample);
      await ready(page);
      await press("Mirror");
      assert.equal(await button(page, "Mirror").getAttribute("aria-pressed"), "true");
      if (mobile) await press(/^Step by step/);
      const poses = page.locator(".st-step-play .st-pose");
      await poses.first().waitFor();
      assert.equal(await poses.count(), 12);
      const paths = await poses.locator("path").evaluateAll(nodes => nodes.map(n => n.getAttribute("d")));
      assert.ok(new Set(paths).size > 1, "step figures should show different poses");
      assert.ok(await poses.first().evaluate(el => new DOMMatrix(getComputedStyle(el).transform).a === -1));
      if (mobile) await press("Close");
      await press("Back");
      await checkMesh(page);
      await press("Next beat");
      await ready(page, .6);
      await page.setViewportSize(mobile ? { width: 844, height: 390 } : { width: 768, height: 1024 });
      await layout(page, true);
      await checkMesh(page);
      await press("Video");
      await ready(page, .6);
      for (const [width, height] of [[320, 568], [667, 320], [820, 1180], [1024, 768], [1920, 1080]]) {
        await page.setViewportSize({ width, height });
        await layout(page, true);
      }
    });

    for (const song of [false, true]) test("local practice with " + (song ? "a replacement song" : "the original track"), async () => {
      await visit("/upload");
      await page.getByLabel("Choose video file", { exact: true }).first().setInputFiles(mp4);
      if (song) {
        await press("Add a song");
        await page.getByLabel("Choose music file", { exact: true }).first().setInputFiles(clickTrack());
        await page.locator(".im-song input[type=number]").fill("0.3");
      }
      await press("Play preview");
      await page.waitForFunction(() => document.querySelector(".im-preview video")?.currentTime > .5);
      if (song) {
        assert.equal(await page.locator(".im-preview video").evaluate((v) => v.muted), true);
        await page.waitForFunction(() => document.querySelector(".im-preview audio")?.currentTime > .1);
      }
      // Start practice directly from a playing preview with separate music.
      // A detached audio element can keep playing after the video has gone.
      if (!song) await press("Pause preview");
      await page.evaluate(() => { window.oldPreview = [...document.querySelectorAll(".im-preview :is(video,audio)")]; });
      await press("Practice on this device");
      await ready(page);
      if (!song) {
        assert.equal(await button(page, "Share lesson").count(), 0);
        await press("Lesson options");
        assert.equal(await button(dialog(), "Copy lesson link").count(), 0);
        await press("Close");
      }
      assert.equal(await page.evaluate(() => window.oldPreview.length), song ? 2 : 1);
      assert.ok(await page.evaluate(() => window.oldPreview.every(el => el.paused && !el.getAttribute("src"))));
      await page.waitForFunction(() => !document.querySelector(".st-job")?.textContent.includes("Listening"));
      await press("Play");
      await page.waitForFunction(() => {
        const v = document.querySelector("video.ls-video");
        return v.currentTime > .8 && v.muted;
      });
      await press("Pause");
      await press(/^Counts and timing/);
      const bpm = parseFloat(await page.locator(".st-timing .st-split>span").first().innerText());
      assert.ok(Math.abs(bpm - (song ? 120 : 100)) < 1, "detected " + bpm + " BPM");
      await press("Done");
      assert.equal(await page.evaluate(() => JSON.stringify(localStorage).includes("practice.wav")), false);
    });

    test("optional on-device detector loads on request, then reuses only timing", {
      skip: !withModel, timeout: 160000,
    }, async () => {
      const assets = [];
      context.on("request", request => {
        const url = new URL(request.url());
        if (url.pathname.startsWith("/device-counts/")) assets.push(url);
      });
      const open = async () => {
        await visit("/upload");
        await page.getByLabel("Choose video file", { exact: true }).first().setInputFiles(mp4);
        await press("Practice on this device");
        await ready(page);
      };
      await open();
      const action = /^Refine counts on device/;
      await button(page, action).waitFor();
      await layout(page, true);
      assert.equal(assets.length, 0);
      await press(action);
      const done = page.locator(".st-job:visible").filter({ hasText: "Counts refined" }).first();
      await done.waitFor({ timeout: 125000 });
      assert.ok(assets.some(url => url.pathname.endsWith(".onnx")));
      assert.ok(assets.some(url => url.pathname.endsWith(".wasm")));
      assert.ok(assets.every(url => url.origin === new URL(origin).origin));
      const requests = assets.length;
      const timing = async () => {
        await press(/^Counts and timing/);
        const tempo = parseFloat(await dialog().locator(".st-split>span").first().innerText());
        const first = await dialog().locator(".st-time").first().innerText();
        await press("Done");
        assert.ok(Math.abs(tempo - 100) < .5);
        return first;
      };
      const before = await timing();
      assert.match(before, /0:00\.0[0-7]/, "the example starts on count 1, not the other bar");
      await open();
      await done.waitFor();
      assert.equal(await timing(), before);
      assert.equal(assets.length, requests);
      assert.equal(await page.evaluate(() => JSON.stringify(localStorage).includes("side-to-side.mp4")), false);
      await visit("/upload");
      await page.getByLabel("Choose video file", { exact: true }).first().setInputFiles(mp4);
      await press("Add a song");
      await page.getByLabel("Choose music file", { exact: true }).first().setInputFiles(clickTrack());
      await press("Practice on this device");
      await button(page, action).waitFor();
      assert.equal(assets.length, requests, "replacement music must get fresh timing");
    });

    test("cancel, retry and set a manual 1 during a slow on-device result", { skip: !withModel }, async () => {
      await page.addInitScript(() => {
        const Worker = window.Worker;
        window.delayed = [];
        window.Worker = class {
          constructor(url, options) {
            if (!String(url).endsWith("/device-counts/worker.mjs")) return new Worker(url, options);
            window.delayed.push(this);
          }
          postMessage() {
            this.onmessage({ data: window.delayed.length === 2 ? { error: true } : { progress: .4 } });
          }
          terminate() { this.stopped = true; }
        };
      });
      await visit("/upload");
      await page.getByLabel("Choose video file", { exact: true }).first().setInputFiles(mp4);
      await press("Practice on this device");
      await ready(page);
      const action = /^Refine counts on device/;
      await press(action);
      await press(/Finding counts.*Cancel/);
      assert.ok(await page.evaluate(() => window.delayed[0].stopped));
      await press(action);
      await button(page, /^Retry count model/).waitFor();
      await press(/^Counts and timing/);
      assert.equal(parseFloat(await dialog().locator(".st-split>span").first().innerText()), 100);
      await button(dialog(), /^Retry count model/)[mobile ? "tap" : "click"]();
      await press("Set 1 exactly here");
      const first = dialog().locator(".st-time").first();
      const edited = await first.innerText();
      await page.evaluate(() => window.delayed[2].onmessage({ data: { counts: {
        bpm: 120, seconds_per_count: .5, count_one_s: 1.8, count_total: 25,
        confidence: .9, count_one_confidence: .95, count_one_source: "detector",
        phrase_contrast: .8, alternates: [], warnings: [],
      } } }));
      await layout(page, true);
      assert.equal(await first.innerText(), edited);
      assert.equal(parseFloat(await dialog().locator(".st-split>span").first().innerText()), 100);
      await press("Reset counts");
      assert.match(await first.innerText(), /0:01\.80/);
      await press("Done");
    });

    test("unpreviewable video guidance, change file and local practice", async () => {
      await visit("/upload");
      await page.getByLabel("Choose video file", { exact: true }).first().setInputFiles({
        name: "unsupported.mp4", mimeType: "video/mp4", buffer: Buffer.from("not a video"),
      });
      await page.getByText(/try an H\.264 MP4/).waitFor();
      await button(page, "Create cloud lesson").waitFor();
      assert.equal(await button(page, "Practice on this device").count(), 0);
      const chooser = page.waitForEvent("filechooser");
      await press("Change");
      await (await chooser).setFiles(mp4);
      await press("Practice on this device");
      await ready(page);
    });

    test("one focus ring when entering a video link or tabbing to submit", async () => {
      await visit("/");
      const form = page.locator("form.im-link").first();
      const input = form.getByPlaceholder("Paste a video link");
      const rings = () => form.evaluate(el =>
        [el, el.querySelector("input"), el.querySelector("button")].map(node => {
          const style = getComputedStyle(node);
          return style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0;
        })
      );

      await input[mobile ? "tap" : "click"]();
      assert.ok(await input.evaluate(el => el === document.activeElement));
      assert.deepEqual(await rings(), [true, false, false], "only the field should be outlined");

      await input.fill("https://youtu.be/M7lc1UVf-VE");
      // Option-Tab includes buttons in Safari's keyboard navigation.
      await page.keyboard.press(engine === webkit ? "Alt+Tab" : "Tab");
      assert.ok(await button(form, "Use video link").evaluate(el => el.matches(":focus-visible")));
      assert.deepEqual(await rings(), [false, false, true], "only the submit button should be outlined");
    });

    test("TikTok setup sheet meets the mobile bottom edge without overflow", async () => {
      let externalRequests = 0;
      await page.route("https://www.tiktok.com/**", async route => {
        externalRequests++;
        await route.abort();
      });
      await visit("/");
      await page.getByPlaceholder("Paste a video link").first().fill("https://www.tiktok.com/@dance/video/7012345678901234567");
      await press("Use video link");

      const setup = page.locator(".im-setup").filter({ has: page.getByRole("link", { name: "Practice with TikTok" }) });
      await setup.waitFor();
      const lastAction = setup.getByRole("button", { name: "Choose a video file instead" });
      await lastAction.scrollIntoViewIfNeeded();
      assert.ok(await lastAction.isVisible(), "the final setup action should be reachable");

      const metrics = await page.evaluate(() => {
        const modal = document.querySelector(".im-modal");
        const setup = document.querySelector(".im-setup");
        const action = setup?.querySelector("button.im-file-instead");
        const style = (element) => {
          const css = getComputedStyle(element);
          return [css.borderTopLeftRadius, css.borderTopRightRadius, css.borderBottomRightRadius, css.borderBottomLeftRadius];
        };
        const rect = element => {
          const r = element.getBoundingClientRect();
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width };
        };
        return {
          viewport: { width: innerWidth, height: innerHeight },
          overflow: document.documentElement.scrollWidth > innerWidth + 1,
          modal: modal ? { ...rect(modal), radii: style(modal) } : null,
          setup: { ...rect(setup), radii: style(setup) },
          action: rect(action),
        };
      });
      assert.equal(metrics.overflow, false, JSON.stringify(metrics));
      assert.ok(metrics.action.left >= -1 && metrics.action.right <= metrics.viewport.width + 1,
        "the final action should fit horizontally: " + JSON.stringify(metrics));
      assert.ok(metrics.action.top >= -1 && metrics.action.bottom <= metrics.viewport.height + 1,
        "the final action should fit vertically: " + JSON.stringify(metrics));
      if (mobile) {
        assert.ok(metrics.modal, "mobile setup should use the bottom sheet dialog");
        assert.ok(Math.abs(metrics.modal.left) <= 1 && Math.abs(metrics.modal.right - metrics.viewport.width) <= 1,
          "mobile sheet should span the viewport: " + JSON.stringify(metrics.modal));
        assert.ok(Math.abs(metrics.modal.bottom - metrics.viewport.height) <= 1,
          "mobile sheet should sit flush at the bottom: " + JSON.stringify(metrics.modal));
        assert.deepEqual(metrics.modal.radii, ["20px", "20px", "0px", "0px"]);
        assert.deepEqual(metrics.setup.radii, ["20px", "20px", "0px", "0px"]);
      } else {
        assert.deepEqual(metrics.setup.radii, ["20px", "20px", "20px", "20px"]);
        if (metrics.modal) {
          assert.deepEqual(metrics.modal.radii, ["20px", "20px", "20px", "20px"]);
          assert.ok(metrics.modal.left > 0 && metrics.modal.right < metrics.viewport.width,
            "desktop dialog should remain floating: " + JSON.stringify(metrics.modal));
        }
      }
      assert.equal(externalRequests, 0, "the confirmation state should not request TikTok");
    });

    test("a link pasted while the app scripts load is ready to submit", async () => {
      let resume;
      const scripts = new Promise(resolve => { resume = resolve; });
      await page.route("**/_next/static/**/*.js*", async route => {
        await scripts;
        await route.continue();
      });
      const url = "https://youtu.be/M7lc1UVf-VE";
      const input = page.getByPlaceholder("Paste a video link").first();
      try {
        await page.goto("/upload", { waitUntil: "commit" });
        await input.fill(url);
        assert.ok(await button(page, "Use video link").isDisabled());
      } finally {
        resume();
      }
      await page.waitForLoadState("load");
      await press("Use video link");
      assert.equal(await page.getByRole("link", { name: "Practice with YouTube" }).getAttribute("href"), "/watch/M7lc1UVf-VE");
    });

    test("Shorts embed, supported speeds, tap tempo, repeat and file fallback", async () => {
      await page.addInitScript(installPlayer);
      await page.route("https://www.youtube-nocookie.com/**", r => r.fulfill({ contentType: "text/html", body: "<html></html>" }));
      await visit("/upload");
      await page.getByPlaceholder("Paste a video link").first().fill("https://www.youtube.com/shorts/M7lc1UVf-VE");
      await press("Use video link");
      await page.getByRole("link", { name: "Practice with YouTube" }).click();
      await page.waitForURL("**/watch/M7lc1UVf-VE");
      await layout(page);
      await page.getByLabel("YouTube speed").selectOption("0.5");
      await press("Play");
      for (const t of [1, 1.6, 2.2]) {
        await page.evaluate(t => { window.player.time = t; }, t);
        await press(/^Tap beat/);
      }
      await page.getByText("100 BPM", { exact: true }).waitFor();
      await press("Set A");
      await page.evaluate(() => { window.player.time = 3.4; });
      await press("Set B");
      await page.evaluate(() => { window.player.time = 3.5; });
      await page.waitForFunction(() => window.player.seeks >= 2 && window.player.time === 2.2);
      await press("Clear loop");
      await press("Next beat");
      assert.ok(Math.abs(await page.evaluate(() => window.player.time) - 2.8) < .001);
      await press("Next eight");
      assert.ok(Math.abs(await page.evaluate(() => window.player.time) - 5.8) < .001);
      await page.locator('.watch-count button:first-child[aria-current="true"]').waitFor();
      await press("Loop this 8");
      await page.getByText("1 → 1 · 8 beats", { exact: false }).waitFor();
      await page.evaluate(() => { window.player.time = 10.61; });
      await page.waitForFunction(() => Math.abs(window.player.time - 5.8) < .001 && window.player.state === 1);
      await press("Previous eight");
      assert.ok(Math.abs(await page.evaluate(() => window.player.time) - 1) < .001);
      await button(page, "Set A").waitFor();
      const counts = page.locator(".watch-count button");
      await drag(await center(counts.nth(2)), await center(counts.nth(5)));
      await page.getByText("3 → 7 · 4 beats", { exact: false }).waitFor();
      assert.equal(await page.locator('.watch-count button[data-loop="true"]').count(), 4);
      await press("Clear loop");
      await page.setViewportSize({ width: 320, height: 568 });
      await layout(page);
      await page.setViewportSize({ width: 568, height: 320 });
      await layout(page);
      await page.evaluate(() => window.player.events.onError());
      assert.equal(await page.getByRole("alert").getByRole("link").getAttribute("href"), "/upload");
    });

    test("TikTok short link, native start, beat stepping, loop and unavailable media", async () => {
      const id = "7012345678901234567";
      let resolutions = 0;
      let embeds = 0;
      await page.route("https://www.tiktok.com/oembed?*", r => {
        resolutions++;
        assert.equal(new URL(r.request().url()).searchParams.get("url"), "https://vm.tiktok.com/Abcd123/");
        return r.fulfill({ headers: { "Access-Control-Allow-Origin": "*" },
          json: { provider_name: "TikTok", type: "video", embed_product_id: id } });
      });
      // The cross-origin child runs the documented event protocol. It only
      // starts sending messages once its own Play control has been used.
      await page.route("https://www.tiktok.com/player/v1/**", r => {
        embeds++;
        const url = new URL(r.request().url());
        assert.equal(url.pathname, "/player/v1/" + id);
        assert.equal(url.searchParams.get("autoplay"), "0");
        return r.fulfill({ contentType: "text/html", body: `<!doctype html>
          <button onclick="start()">Play video</button><script>
          const origin = new URL(document.referrer).origin;
          window.log = [];
          window.send = (type, value) => parent.postMessage({ "x-tiktok-player": true, type, value }, origin);
          function start() {
            send("onPlayerReady");
            send("onStateChange", 2);
            send("onCurrentTime", { currentTime: 1.25, duration: 15 });
          }
          addEventListener("message", e => {
            if (e.origin !== origin || e.source !== parent || !e.data?.["x-tiktok-player"]) return;
            const {type, value} = e.data;
            window.log.push([type, value]);
            if (type === "seekTo") send("onCurrentTime", {currentTime: value, duration: 15});
            else if (type === "play" || type === "pause") send("onStateChange", type === "play" ? 1 : 2);
          });
          </script>` });
      });
      await visit("/upload");
      await page.getByPlaceholder("Paste a video link").first().fill("New dance! https://vm.tiktok.com/Abcd123/?user=ignored");
      await press("Use video link");
      assert.equal(embeds + resolutions, 0);
      await press("Practice with TikTok");
      await page.waitForURL("**/watch/tiktok/" + id);
      assert.equal(resolutions, 1);
      await page.getByText(/Tap play in the TikTok video/).waitFor();
      assert.ok(await button(page, "Next beat").isDisabled());
      assert.equal(await page.getByRole("combobox").count(), 0);
      const frame = page.frameLocator("iframe");
      await frame.getByRole("button", { name: "Play video" }).click();
      await press("Set 1 here");
      await press("Swap 1 and 5");
      await press("Swap 1 and 5");
      await press("Next beat");
      const child = page.frames().find(f => f.url().includes("tiktok.com/player/"));
      const sought = target => child.waitForFunction(t => window.log.some(([k,v]) => k === "seekTo" && Math.abs(v - t) < .01), target);
      await sought(1.75);
      await press("Set A");
      await press("Next beat");
      await sought(2.25);
      await press("Set B");
      await button(page, "Pause").waitFor();
      await child.evaluate(() => send("onCurrentTime", { currentTime: 2.3, duration: 15 }));
      await child.waitForFunction(() => window.log.filter(([k,v]) => k === "seekTo" && Math.abs(v - 1.75) < .01).length >= 3);
      await press("Pause");
      await press("Clear loop");
      await layout(page);
      await page.setViewportSize({ width: 568, height: 320 });
      await layout(page);
      await child.evaluate(() => send("onPlayerError", {errorCode: 3001, errorType: "PLAYBACK_ERROR"}));
      assert.equal(await page.getByRole("alert").getByRole("link").getAttribute("href"), "/upload");
      await press("Retry player");
      await frame.getByRole("button", { name: "Play video" }).click();
      await button(page, "Swap 1 and 5").waitFor();
      assert.equal(await page.locator(".watch-panel").getByRole("alert").count(), 0);
      assert.ok(await button(page, "Next beat").isEnabled());
      await press("Previous eight");
      await page.waitForFunction(() => document.querySelector('[aria-label="Previous eight"]').disabled);
      await press("Loop this 8");
      await button(page, "Pause").waitFor();
      await press("Clear loop");
    });

    test("TikTok metadata rejection, direct link and a blank frame that recovers", async () => {
      let lookups = 0;
      const id = "7023456789012345678";
      await page.route("https://www.tiktok.com/**", r => {
        const url = new URL(r.request().url());
        if (url.pathname === "/oembed") {
          lookups++;
          return r.fulfill({ headers: { "Access-Control-Allow-Origin": "*" },
            json: { provider_name: "TikTok", type: "video", embed_product_id: "../" + id, html: "<button>Injected</button>" } });
        }
        assert.equal(url.pathname, "/player/v1/" + id);
        return r.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" });
      });
      await visit("/upload");
      const input = page.getByPlaceholder("Paste a video link").first();
      await input.fill("https://vt.tiktok.com/Abcd123/");
      await press("Use video link");
      await press("Practice with TikTok");
      await page.getByText(/couldn’t open this short link/).waitFor();
      assert.equal(await button(page, "Injected").count(), 0);
      await press("Edit");
      await input.fill("https://www.tiktok.com/@author/video/" + id);
      await press("Use video link");
      await page.getByRole("link", {name: "Practice with TikTok"}).first().click();
      await page.waitForURL("**/watch/tiktok/" + id);
      await button(page, "Retry player").waitFor({ timeout: 21000 });
      assert.equal(lookups, 1);
      assert.equal(await page.getByRole("link", {name: "Choose another link or a file"}).getAttribute("href"), "/upload");
      await layout(page);
      const child = page.frames().find(f => f.url().includes("tiktok.com/player/"));
      await child.evaluate(() => parent.postMessage({ "x-tiktok-player": true, type: "onCurrentTime",
        value: {currentTime: 0, duration: 15} }, new URL(document.referrer).origin));
      await button(page, "Retry player").waitFor({ state: "hidden" });
      assert.ok(await button(page, "Next beat").isEnabled());
    });

    test("WCAG checks on the main pages and practice dialogs", { timeout: 120000 }, async () => {
      async function audit(name) {
        await layout(page);
        const { violations } = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
        assert.deepEqual(violations.map(v => [v.id, v.nodes[0].target]), [], name);
      }
      for (const path of ["/", "/lessons", "/privacy", "/upload", "/practice", sample]) {
        await visit(path);
        if (path === sample) await ready(page);
        await audit(path);
      }
      const panels = [/^Counts and timing/, /^Loop a section/, /^Playback speed/];
      if (mobile) panels.push(/^Step by step/);
      for (const control of panels) {
        await press(control);
        await dialog().waitFor();
        await audit(String(control));
        await press("Close");
      }
    });
  });
}
