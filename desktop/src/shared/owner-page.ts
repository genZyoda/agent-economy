// The owner page: the back office's own `/`, the shared screen for the web and
// this app. Life Journey wraps it in a hardened window (main/approval.ts) and
// keeps the native pieces a web page can't do. These are its pure rules.
import { onBackOffice } from "./decide.ts";
import { externalTarget } from "./open.ts";

/** The owner page's address on a back office. */
export function ownerPageUrl(origin: string): string {
  return `${new URL(origin).origin}/`;
}

/** Where a navigation in the owner page's window goes. */
export type OwnerPageLink =
  /** One of the back office's own pages: it loads in the window. */
  | { where: "stay" }
  /** Somewhere else main may open (through its link allowlist): `link` is what to hand it. */
  | { where: "open"; link: string }
  /** Nothing main opens: the window stays put and the owner is told. */
  | { where: "drop" };

// T3 Code's thread deep link, as the owner page draws a run's thread (worker/src/models/approval.ts, threadLink).
const THREAD_DEEP_LINK = /^t3code:\/\/threads\/([A-Za-z0-9_.!~*'()%-]{1,600})\/([A-Za-z0-9_.!~*'()%-]{1,600})$/;

/**
 * Where a navigation in the owner page's window goes: the back office's own
 * pages stay in the window; a web address anywhere else goes to the browser,
 * and a T3 Code thread link (`t3code://threads/<environment>/<thread>`) goes
 * back to the `t3-thread://` link main's allowlist opens in T3 Code. Anything
 * else is dropped.
 */
export function ownerPageNavigation(origin: string, url: string): OwnerPageLink {
  if (onBackOffice(origin, url)) return { where: "stay" };
  const thread = THREAD_DEEP_LINK.exec(url);
  if (thread?.[1] && thread[2]) {
    let link: string;
    try {
      link = `t3-thread://v2/${decodeURIComponent(thread[1])}/${decodeURIComponent(thread[2])}`;
    } catch {
      return { where: "drop" };
    }
    return externalTarget(link)?.app === "t3code" ? { where: "open", link } : { where: "drop" };
  }
  return externalTarget(url)?.app === "browser" ? { where: "open", link: url } : { where: "drop" };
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
