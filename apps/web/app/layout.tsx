import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { privacy } from "../lib/copy";
import { fontVariables } from "./fonts";
import "./globals.css";
import "./front.css";

const title = "Stepwise · Learn a dance, step by step";
const description = "Turn a dance video into a lesson. Slow it down, mirror the moves and loop tricky counts until they click.";

export const metadata: Metadata = {
  ...(process.env.NEXT_PUBLIC_STUDIO_PREVIEW === "1" ? { robots: { index: false, follow: false } } : {}),
  // Absolute URLs for the share image (app/opengraph-image.png). No custom
  // domain yet (docs/DEPLOYMENT.md); NEXT_PUBLIC_SITE_URL overrides.
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "https://stepwise.sreshta-talluri.workers.dev"),
  title, description,
  openGraph: { title, description, siteName: "Stepwise", type: "website", url: "./" },
  twitter: { title, description, card: "summary_large_image" },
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
