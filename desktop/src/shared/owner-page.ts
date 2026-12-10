// The owner page: the back office's own `/`, the shared screen for the web and
// this app. Life Journey wraps it in a hardened window (main/approval.ts) and
// keeps the native pieces a web page can't do. These are its pure rules.
import { onBackOffice } from "./decide.ts";

/** The owner page's address on a back office. */
export function ownerPageUrl(origin: string): string {
  return `${new URL(origin).origin}/`;
}

/**
 * Where a navigation in the owner page's window goes: the back office's own
 * pages stay in the window; a web address anywhere else goes to the browser
 * (through main's link allowlist), and anything else is dropped.
 */
export function ownerPageNavigation(origin: string, url: string): "stay" | "browser" | "drop" {
  if (onBackOffice(origin, url)) return "stay";
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? "browser" : "drop";
  } catch {
    return "drop";
  }
}

/**
 * What a page the window landed on says about the approval-page session: the
 * owner page itself means signed in, the back office's login form means not,
 * and anything else says nothing.
 */
export function sessionFromLanding(origin: string, url: string): boolean | undefined {
  if (!onBackOffice(origin, url)) return undefined;
  const path = new URL(url).pathname;
  if (path === "/") return true;
  if (path === "/login") return false;
  return undefined;
}
