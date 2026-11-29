import { Bricolage_Grotesque } from "next/font/google";
import localFont from "next/font/local";

// Self-hosted (legal tracker 32): both files are served from this site, so a
// visitor's IP never reaches Google or Fontshare. DESIGN.md §5.
//
// Bricolage Grotesque (display and counts; SIL OFL): next/font/google fetches
// it at build time. opsz and wdth are axes app/front.css sets.
const bricolage = Bricolage_Grotesque({
  subsets: ["latin"],
  axes: ["opsz", "wdth"],
  variable: "--font-bricolage",
});

// Switzer (body; ITF Free Font License): scripts/fetch-fonts.mjs downloads it
// during `npm run assets`, because the licence forbids committing it here.
const switzer = localFont({
  src: "./fonts/Switzer-Variable.woff2",
  weight: "100 900",
  variable: "--font-switzer",
});

/** For <html className>: defines --font-bricolage and --font-switzer (app/globals.css). */
export const fontVariables = `${bricolage.variable} ${switzer.variable}`;
