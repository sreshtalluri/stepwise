import { writeFileSync } from "node:fs";

// The test colour bars and clock diagnostics are useful in local development.
// Keep their URLs off the CDN unless explicitly building with fixtures enabled.
writeFileSync(".open-next/assets/.assetsignore",
  "/dev/\n" + (process.env.NEXT_PUBLIC_SHOW_EXAMPLES === "1" ? "" : "/fixtures/\n"));
