/**
 * `node --import tsx scripts/share-cards.mjs` after a web build. Only
 * first-party artwork appears in these static previews, never learner media.
 * Commit the outputs. Cloudflare serves them without rendering a lesson.
 */
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { ACCENT, INK, markBox, markShapes } from "../lib/brand.ts";
import { COUNT_POSES } from "../lib/countoff.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const data = path => readFileSync(path).toString("base64");
const media = root + ".next/static/media/";
const face = process.env.BRICOLAGE_WOFF2 ?? media +
  readdirSync(media).find(name => /^[a-f0-9]+-s\.p\..*woff2$/.test(name));
const font = data(face);
const poster = data(root + "public/sample/side-to-side.webp");
mkdirSync(root + "public/share", { recursive: true });

function pose(count, x, baseline, height, ink, head = ink) {
  const pose = COUNT_POSES[count - 1];
  const [left, top, right, bottom] = markBox(pose);
  const k = height / (bottom - top);
  return markShapes({ pose, k, ox: x - (left + right) * k / 2, oy: baseline - bottom * k, ink, head });
}

const phrase = `<svg viewBox="0 0 550 630" class="art">
  <circle cx="274" cy="317" r="257" fill="#ffa039"/>
  <path d="M73 475 Q260 533 463 456" fill="none" stroke="#ec791c" stroke-width="11" stroke-linecap="round"/>
  ${pose(7, 102, 451, 237, "#ffebbe")}
  ${pose(1, 224, 485, 349, "#e95b14")}
  ${pose(3, 371, 510, 414, INK)}
  <path d="M446 96l17 -28 M463 117l36 -12 M472 142l28 5" fill="none" stroke="#70320f" stroke-width="11" stroke-linecap="round"/>
</svg>`;

function card(line1, line2, sample) {
  return `<!doctype html><html><meta charset="UTF-8"><style>
    @font-face {font-family:Bricolage;src:url(data:font/woff2;base64,${font});font-weight:200 800}
    body {margin:0;background:#faf6ed;color:${INK};font:730 55px/.96 Bricolage;letter-spacing:-.02em}
    header,main,footer {position:absolute;left:69px;display:flex;align-items:center}
    header {top:57px;gap:15px;font-weight:770;font-variation-settings:'wdth' 92,'opsz' 49}
    main {top:157px;height:269px;flex-direction:column;align-items:start;justify-content:center;
      font-size:${line1.includes('dance') ? 93 : 105}px;letter-spacing:-.024em;word-spacing:.012em;font-variation-settings:'wdth' 94,'opsz' 47}
    span {position:relative;white-space:nowrap}
    small {margin-top:48px;font:570 41px/1 Bricolage;letter-spacing:-.018em;color:#65584e}
    span svg {position:absolute;top:98%;left:0;width:100%;height:24px}
    footer {bottom:61px;gap:8px;font:670 39px/1 Bricolage;letter-spacing:-.03em}
    b {width:62px;height:64px;display:grid;place-items:center;font-weight:inherit;border-radius:16px;background:#f0e9db}
    b:first-child {background:${INK};color:#fff8ee}
    .art {position:absolute;right:0;top:0;height:630px}
    img {position:absolute;right:28px;top:26px;width:480px;height:578px;object-fit:cover;border-radius:42px}
  </style><body>
    <header><svg width="38" height="66" viewBox="0 0 38 66">${pose(1,19,65,64,INK,ACCENT)}</svg>stepwise</header>
    <main>${sample ? "" : "<span>"+line1+"</span>"}<span>${line2}
      <svg viewBox="0 0 420 20" preserveAspectRatio="none">
        <path d="M5 13 Q153 -1 335 6 Q390 8 414 15 Q378 12 351 12 Q209 7 8 18 Q0 18 5 13Z" fill="${ACCENT}"/>
      </svg></span>${sample ? "<small>24 counts · 100 BPM</small>" : ""}</main>
    <footer>${Array.from({length:8},(_,i)=>"<b>"+(i+1)+"</b>").join("")}</footer>
    ${sample ? '<img src="data:image/webp;base64,'+poster+'">' : phrase}
  </body></html>`;
}

const browser = await chromium.launch(process.env.CHROME ? {executablePath:process.env.CHROME} : {channel:"chrome"});
try {
  const page = await browser.newPage({ viewport: { width:1200, height:630 }, deviceScaleFactor:1 });
  for (const [file, lines] of [
    ["app/opengraph-image.png", ["Learn a dance,", "step by step."]],
    ["public/share/lesson.png", ["Let’s learn", "this dance."]],
    ["public/share/side-to-side.jpg", ["", "Side to side", true]],
  ]) {
    await page.setContent(card(...lines));
    await page.evaluate(() => document.fonts.ready);
    if (!await page.evaluate(() => document.fonts.check("730 101px Bricolage") &&
      [...document.querySelectorAll("main span")].every(el => el.getBoundingClientRect().right < 684))) {
      throw new Error("Check headline width and display font for " + file);
    }
    await page.screenshot({ path: root+file, ...(file.endsWith(".jpg") ? {quality:93} : {}) });
    console.log("wrote", file);
  }
} finally { await browser.close(); }
