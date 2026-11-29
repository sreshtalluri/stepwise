"use client";

import * as Sentry from "@sentry/browser";
import { useEffect } from "react";
import StateScreen from "../components/StateScreen";
import { PRODUCT_NAME, site } from "../lib/copy";
// global-error replaces layout.tsx when it renders, so layout's stylesheets
// and font classes are not there: bring both here.
import "./globals.css";
import "./front.css";
import { fontVariables } from "./fonts";

/**
 * A render crash anywhere. Next 16 prerenders a `/_global-error` route and
 * fails the build if the app does not define one. It wraps every route, so the
 * copy never says "lesson". The button really reloads the page: Next's
 * retry() only re-renders, which rarely helps after a crash.
 */
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  // A render error is caught by this boundary, so it never reaches the SDK's
  // global handler on its own. `digest` links it to the server-side log line.
  useEffect(() => {
    Sentry.captureException(error, { tags: { boundary: "global-error", digest: error.digest } });
  }, [error]);

  const copy = site.crashed;
  return (
    <html lang="en" className={fontVariables}>
      <head>
        <title>{PRODUCT_NAME}</title>
      </head>
      <body>
        <StateScreen pose="sitback" title={copy.title} body={copy.body}
          action={{ label: copy.action, onClick: () => window.location.reload() }} />
      </body>
    </html>
  );
}
