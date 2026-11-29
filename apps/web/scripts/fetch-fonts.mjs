/**
 * Downloads Switzer (Indian Type Foundry, via Fontshare) for app/fonts.ts to
 * self-host, so a visitor's browser never asks Fontshare for it (legal tracker
 * 32). Run by `npm run assets`, before every build.
 *
 * Fetched, not committed: the ITF Free Font License (v2.0, §01) allows
 * self-hosting on our own site, but §02 forbids redistributing the files
 * "through ... [a] repository", and this repo is public. So the file is
 * gitignored and arrives at build time, unmodified (§02 also forbids
 * conversion and subsetting; next/font/local copies it as is).
 * ponytail: a build now needs Fontshare reachable once; the file is kept, so
 * later builds on the same checkout do not.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../app/fonts/Switzer-Variable.woff2");

if (!existsSync(OUT)) {
  // Fontshare's own CSS names the current file; `switzer@1` is the variable font (100 to 900).
  const css = await (await fetch("https://api.fontshare.com/v2/css?f[]=switzer@1")).text();
  const url = css.match(/url\('(\/\/cdn\.fontshare\.com\/[^']+\.woff2)'\)/)?.[1];
  if (!url) throw new Error("Fontshare's CSS has no Switzer woff2 in it");
  const res = await fetch(`https:${url}`);
  if (!res.ok) throw new Error(`Switzer download: HTTP ${res.status}`);
  mkdirSync(path.dirname(OUT), { recursive: true });
  writeFileSync(OUT, Buffer.from(await res.arrayBuffer()));
  console.log("wrote app/fonts/Switzer-Variable.woff2");
}
