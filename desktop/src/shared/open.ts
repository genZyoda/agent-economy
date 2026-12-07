// Opening a link from the window. Web addresses go to the browser; T3 Code
// thread links (t3-thread://v2/<environment>/<thread>) go to T3 Code as its
// own t3code:// deep link, because that is the only scheme T3 Code registers
// with the system: a t3-thread:// link handed to macOS opens nothing. Opening
// never fails silently: when the system can't open a link, the link goes on
// the clipboard and the owner is told. Pure apart from the two calls passed in.

import { openableLink } from "./catchup.ts";
import { threadOpenLink } from "./conversation.ts";

export type OpenApp = "browser" | "t3code";

/**
 * What the system is asked to open for a link in the window: a web address as
 * it is, a T3 Code thread link as T3 Code's deep link. `app` names what should
 * open it. Undefined for anything else, including a malformed thread link.
 */
export function externalTarget(raw: string): { link: string; app: OpenApp } | undefined {
  const link = openableLink(raw);
  if (!link) return undefined;
  if (link.startsWith("https:") || link.startsWith("http:")) return { link, app: "browser" };
  const thread = threadOpenLink(link);
  return thread ? { link: thread, app: "t3code" } : undefined;
}

/** What the owner reads when a link didn't open; `copied` says whether it went to the clipboard instead. */
export function openFailedMessage(app: OpenApp | undefined, copied: boolean): string {
  const what =
    app === "t3code"
      ? "T3 Code didn't open the thread"
      : app === "browser"
        ? "Your browser didn't open the link"
        : "That link can't be opened from here";
  return copied ? `${what}, so the link is on your clipboard.` : `${what}.`;
}

export interface OpenResult {
  ok: boolean;
  /** Set when it didn't open: what to tell the owner. */
  message?: string;
}

/**
 * Opens a link with `open` (the system's opener, which rejects when no app
 * takes the link). When it fails, `copy` puts the link the owner clicked on
 * the clipboard, so they can paste it into T3 Code or a browser themselves.
 */
export async function openLink(
  raw: string,
  io: { open: (link: string) => Promise<unknown>; copy: (text: string) => void },
): Promise<OpenResult> {
  const clicked = openableLink(raw);
  const target = clicked ? externalTarget(clicked) : undefined;
  if (!clicked || !target) return { ok: false, message: openFailedMessage(undefined, false) };
  const opened = await io.open(target.link).then(
    () => true,
    () => false,
  );
  if (opened) return { ok: true };
  io.copy(clicked);
  return { ok: false, message: openFailedMessage(target.app, true) };
}
