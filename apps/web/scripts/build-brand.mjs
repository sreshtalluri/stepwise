/**
 * Writes every brand image from lib/brand.ts, so the mark lives in one place:
 *
 *   app/icon.svg                 favicon (any size; browsers draw it at 16 and 32)
 *   app/icon.png                 32 px fallback
 *   app/apple-icon.png           180 px, full bleed (iOS rounds it)
 *   public/icons/icon-{192,512}.png, icon-maskable-512.png   the manifest's
 *   app/opengraph-image.png and public/share/*   1200 x 630 link previews
 *
 * Run after changing the mark: `node --import tsx scripts/build-brand.mjs`.
 * PNGs are rasterised by headless Chrome (CHROME=/path/to/chrome, default the
 * macOS install); the outputs are committed, so a build never needs Chrome.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ACCENT, markTile } from "../lib/brand.ts";

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const tmp = mkdtempSync(path.join(tmpdir(), "brand-"));

function png(out, w, h, body, head = "") {
  const html = path.join(tmp, `${path.basename(out)}.html`);
  writeFileSync(html, `<!doctype html><html><head><meta charset="utf-8">${head}<style>html,body{margin:0;background:transparent}svg{display:block}</style></head><body>${body}</body></html>`);
  execFileSync(CHROME, [
    "--headless", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1",
    "--default-background-color=00000000", "--virtual-time-budget=4000",
    `--window-size=${w},${h}`, `--screenshot=${path.join(WEB, out)}`, `file://${html}`,
  ], { stdio: "ignore" });
  console.log("wrote", out);
}

// The favicon: marigold rounded tile, the figure nearly filling it.
const favicon = markTile({ size: 32, fit: 0.88, bg: ACCENT, rx: 7 });
writeFileSync(path.join(WEB, "app/icon.svg"), favicon);
console.log("wrote app/icon.svg");
png("app/icon.png", 32, 32, favicon);

// Home-screen tiles: full bleed, the figure on its floor line, inside the safe zone.
png("app/apple-icon.png", 180, 180, markTile({ size: 180, fit: 0.66, bg: ACCENT, floor: true }));
png("public/icons/icon-192.png", 192, 192, markTile({ size: 192, fit: 0.66, bg: ACCENT, floor: true }));
png("public/icons/icon-512.png", 512, 512, markTile({ size: 512, fit: 0.66, bg: ACCENT, floor: true }));
// Maskable: everything inside the central 80% circle.
png("public/icons/icon-maskable-512.png", 512, 512, markTile({ size: 512, fit: 0.5, bg: ACCENT, floor: true }));

// Reuse the brand poses and the sample artwork for chat previews.
await import("./share-cards.mjs");
