/**
 * Run against a production build. Only public pages and generated artwork
 * load. Intercept analytics before they leave either browser session.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

const origin = process.env.STUDIO_URL || "http://127.0.0.1:3036";
const sample = "/lesson/side-to-side";

test("previews work without JavaScript and keep unlisted video and personal data out", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ javaScriptEnabled: false, userAgent: "WhatsApp/2.0" });
    for (const [path, image] of [
      ["/", "/opengraph-image.png"],
      [sample, "/share/side-to-side.jpg"],
      ["/lesson/job_preview_test", "/share/lesson.png"],
    ]) {
      const r = await page.goto(origin + path + "?via=team&sync=1");
      assert.equal(r.status(), 200);
      const meta = (key) => page.locator('head meta:is([property="' + key + '"],[name="' + key + '"])').getAttribute("content");
      const url = new URL(await meta("og:url"));
      assert.equal(url.pathname, path);
      assert.equal(url.search, "");
      const art = new URL(await meta("og:image"));
      assert.equal(art.pathname, image);
      assert.equal(art.origin, url.origin);
      assert.equal(await meta("twitter:image"), art.href);
      assert.equal(await meta("twitter:card"), "summary_large_image");
      assert.equal(await meta("og:image:width"), "1200");
      assert.equal(await meta("og:image:height"), "630");
      assert.ok(await meta("og:image:alt"));
      if (path.startsWith("/lesson/")) {
        assert.match(await meta("robots"), /noindex/);
        assert.match(r.headers()["x-robots-tag"], /noindex/);
        assert.doesNotMatch((await meta("og:title")) + (await meta("og:description")) + art.href, /job_preview_test|sync=|via=/);
      }
      const img = await page.request.get(origin + art.pathname + art.search);
      assert.equal(img.status(), 200);
      assert.match(img.headers()["content-type"], /^image\/(jpeg|png)/);
      assert.ok((await img.body()).length < 300_000);
    }
  } finally {
    await browser.close();
  }
});

test("a shared link reaches a fresh player, with bounded attribution and no double-counted starts", async () => {
  const browser = await chromium.launch({ args: ["--mute-audio"] });
  const session = async (privacy = "") => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await ctx.route("**/*", (route) => {
      const r = route.request();
      if (r.method() !== "GET" || new URL(r.url()).origin !== origin) return route.abort();
      return route.continue();
    });
    await ctx.addInitScript((privacy) => {
      window.batches = [];
      Object.defineProperties(navigator, {
        globalPrivacyControl: { value: privacy === "gpc" },
        doNotTrack: { value: privacy === "dnt" ? "1" : null },
        sendBeacon: { value: (url, body) => {
          if (url === "/api/events") window.batches.push(body.text().then(JSON.parse));
          return true;
        } },
        canShare: { value: () => true },
        share: { value: async ({ url }) => { window.shareURL = url; } },
        clipboard: { value: { writeText: async url => { window.copyURL = url; } } },
      });
    }, privacy);
    return ctx.newPage();
  };
  const events = p => p.evaluate(async () => {
    dispatchEvent(new Event("pagehide"));
    return (await Promise.all(window.batches)).flat();
  });
  const tap = (p, name) => p.getByRole("button", { name, exact: true }).first().click();
  try {
    const sender = await session();
    await sender.goto(origin + "/?via=tiktok&source=private");
    await sender.locator(".im-upload:enabled").waitFor();
    assert.deepEqual(await events(sender), [{
      name: "landing_viewed", props: { page: "home", source: "tiktok", layout: "compact" },
    }]);
    await sender.goto(origin + sample + "?via=team&token=private#time");
    await tap(sender, "Share lesson");
    await tap(sender, "Lesson options");
    await tap(sender, "Copy lesson link");
    const url = await sender.evaluate(() => window.shareURL);
    assert.equal(url, origin + sample + "?via=share");
    assert.equal(await sender.evaluate(() => window.copyURL), url);
    const sent = await events(sender);
    assert.deepEqual(sent.map(e => e.name),
      ["lesson_opened", "share_started", "share_handoff", "share_started", "link_copied"]);
    assert.equal(sent[0].props.source, "team");
    assert.equal(sent[2].props.surface, "player");
    assert.equal(sent[4].props.surface, "options");
    assert.doesNotMatch(JSON.stringify(sent), /https?:|private|token=|#time/);

    const friend = await session();
    await friend.goto(url);
    await friend.waitForFunction(() => document.querySelector("video.ls-video")?.readyState >= 2);
    for (const end of [.25, .55]) {
      await tap(friend, "Play");
      await friend.waitForFunction(t => document.querySelector("video.ls-video").currentTime > t, end);
      await tap(friend, "Pause");
    }
    const usage = await events(friend);
    assert.deepEqual(usage.filter(e => e.name === "practice_started"), [
      { name: "practice_started", lesson: "side-to-side", props: { source: "share", kind: "sample" } },
    ]);
    assert.equal(usage[0].props.source, "share");
    for (const pref of ["gpc", "dnt"]) {
      const optedOut = await session(pref);
      await optedOut.goto(url);
      await tap(optedOut, "Share lesson");
      assert.deepEqual(await events(optedOut), []);
    }
  } finally {
    await browser.close();
  }
});
