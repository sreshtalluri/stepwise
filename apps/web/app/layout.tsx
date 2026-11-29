import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { privacy } from "../lib/copy";
import { fontVariables } from "./fonts";
import "./globals.css";
import "./front.css";

// Every clause is true today (DESIGN.md §7h): clips up to 60 s, up to six
// dancers (more in frame are left out), loops of any length under Counts and parts, 0.25x to 1.25x, mirror, and
// a 3D body drawn on the video. No "upload" (links work too) and no "the dancer".
export const metadata: Metadata = {
  // Absolute URLs for the share image (app/opengraph-image.png). No custom
  // domain yet (docs/DEPLOYMENT.md); NEXT_PUBLIC_SITE_URL overrides.
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "https://stepwise.sreshta-talluri.workers.dev"),
  title: "stepwise: learn a dance, step by step",
  description:
    "Add a dance video up to 60 seconds long, with up to six dancers. Loop any part, slow it down, mirror it, and see each dancer as a 3D body on the video.",
  // Added to the home screen from the lesson page (no service worker, no offline).
  appleWebApp: { capable: true, title: "stepwise", statusBarStyle: "black-translucent" },
};

// viewport-fit=cover lets the phone lesson run under the notch; it pads itself with
// the safe-area insets. theme_color matches the stage, which is what fills a phone.
export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#1C1917" };

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    // Fonts are self-hosted (app/fonts.ts): no request leaves for a font CDN.
    <html lang="en" className={fontVariables}>
      <body>
        {children}
        <footer className="wrap meta" style={{ padding: "24px clamp(20px, 4vw, 48px) 32px" }}>
          <Link href="/privacy" style={{ textDecoration: "underline", textUnderlineOffset: 3 }}>
            {privacy.footer}
          </Link>
          {" · "}
          <a href={`mailto:${privacy.contact}`} style={{ textDecoration: "underline", textUnderlineOffset: 3 }}>
            {privacy.contact}
          </a>
        </footer>
      </body>
    </html>
  );
}
