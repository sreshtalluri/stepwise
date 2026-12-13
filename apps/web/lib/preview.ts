export const preview = process.env.NEXT_PUBLIC_STUDIO_PREVIEW === "1";

/** Only successful submissions are remembered. Use sessionStorage so the
 * approval follows retries in this tab. Never add the code to a URL. */
const inviteKey = "stepwise.test.invite";
export function inviteForTab(value?: string) {
  try {
    if (value != null) sessionStorage.setItem(inviteKey,value);
    return sessionStorage.getItem(inviteKey) ?? "";
  } catch { return ""; }
}
