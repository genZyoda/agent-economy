// Approving or rejecting a proposal from the inbox brief, answering a run's
// question, and messaging the agent behind it. Deciding goes to the approval
// page's own routes, with this Mac's pass (main/pass.ts: it can do nothing but
// these decisions) or, without one, through the approval page's own session:
// the owner signs in on the back office's real login page, in a window of its
// own with no bridge, and the session cookie stays in that window's in-memory
// cookie jar. Main sends the same request the approval page sends (its path,
// its body); it never sees, stores or logs the cookie or the owner key, and the
// read token can't decide. Pure, tested.

import { z } from "zod";

export const DECISIONS = ["approve", "reject"] as const;
export type Decision = (typeof DECISIONS)[number];

/** What the owner asked for on one proposal card. */
export const DecideInput = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
  decision: z.enum(DECISIONS),
  note: z.string().trim().max(1000).default(""),
});
export type DecideAsk = z.infer<typeof DecideInput>;

/** How a decision ended, in the words the card shows. */
export interface DecideOutcome {
  ok: boolean;
  /** Set once saved: what the item now is. */
  status?: "approved" | "rejected";
  message: string;
  /** The back office no longer knows this session: sign in again. */
  signedOut?: boolean;
  /** The owner closed the sign-in window. Nothing was sent. */
  cancelled?: boolean;
}

/** The approval page's decide route for one inbox item, on this back office. */
export function decisionUrl(origin: string, id: string): string {
  return `${origin.replace(/\/$/, "")}/v1/mirror/inbox/${encodeURIComponent(id)}/decision`;
}

/** Where the app asks for this Mac's pass, through an approval-page session the owner just signed in to. */
export function passIssueUrl(origin: string): string {
  return `${origin.replace(/\/$/, "")}/v1/connections/app-pass`;
}

/** The body the approval page sends: the note only when there is one. */
export function decisionBody(ask: DecideAsk): string {
  return JSON.stringify({ decision: ask.decision, ...(ask.note ? { note: ask.note } : {}) });
}

const ErrorBody = z.object({ error: z.object({ code: z.string(), message: z.string() }) });
const ItemBody = z.object({ item: z.object({ status: z.string() }) });

export const SAVED: Record<Decision, string> = { approve: "Approved ✓", reject: "Rejected" };
export const NOT_SAVED = "Didn't save. Try again.";

/** Reads the back office's answer to a decision the way the approval page does. */
export function decisionOutcome(ask: DecideAsk, status: number, body: unknown): DecideOutcome {
  if (status >= 200 && status < 300) {
    // Only a status the back office states counts as saved; anything else leaves the buttons up (deciding again is safe).
    const parsed = ItemBody.safeParse(body);
    const saved = parsed.success ? parsed.data.item.status : "";
    if (saved !== "approved" && saved !== "rejected")
      return { ok: false, message: "The back office's answer didn't say. Refresh to see whether it saved." };
    return { ok: true, status: saved, message: saved === "approved" ? SAVED.approve : SAVED.reject };
  }
  const err = ErrorBody.safeParse(body);
  const code = err.success ? err.data.error.code : "";
  if (status === 401 || code === "unauthenticated" || code === "invalid_token")
    return { ok: false, signedOut: true, message: "Signed out of the approval page. Sign in and try again." };
  if (code === "not_found") return { ok: false, message: "This proposal is gone. Refresh to see what's left." };
  // A conflict says what happened ("already approved", "being decided"): the back office's words are kept.
  if (code === "conflict" && err.success) return { ok: false, message: err.data.error.message.slice(0, 200) };
  if (code === "forbidden") return { ok: false, message: "The back office refused it." };
  return { ok: false, message: NOT_SAVED };
}

// ------------------------------------------------------------ run answers

/** The owner's answer typed in a run's answer box. */
export const RunAnswerInput = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
  answer: z.string().trim().min(1).max(2000),
  /** The run as it was on screen when the owner started typing: the back office refuses the answer if it changed since. */
  expectedUpdatedAt: z.string().min(1).max(40),
});
export type RunAnswerAsk = z.infer<typeof RunAnswerInput>;

/** How an answer ended, in the words the pane shows. */
export interface RunAnswerOutcome {
  ok: boolean;
  message: string;
  signedOut?: boolean;
  cancelled?: boolean;
  /** The question changed since it was shown: read it again before answering. */
  changed?: boolean;
}

/** The approval page's answer route for one run, on this back office. */
export function runAnswerUrl(origin: string, id: string): string {
  return `${origin.replace(/\/$/, "")}/v1/mirror/runs/${encodeURIComponent(id)}/decision`;
}

/** The body the approval page sends: the answer, and the run's updatedAt as the owner was shown it. */
export function runAnswerBody(answer: string, expectedUpdatedAt: string): string {
  return JSON.stringify({ decision: answer, expectedUpdatedAt });
}

const RunBody = z.object({ run: z.object({ decision: z.string() }) });

export const ANSWER_SENT = "Answer sent ✓ The agent picks it up from the back office.";

/** Reads the back office's reply to an answer the way the approval page does. */
export function runAnswerOutcome(status: number, body: unknown): RunAnswerOutcome {
  if (status >= 200 && status < 300)
    return RunBody.safeParse(body).success
      ? { ok: true, message: ANSWER_SENT }
      : { ok: false, message: "The back office's answer didn't say. Refresh to see whether it saved." };
  const err = ErrorBody.safeParse(body);
  const code = err.success ? err.data.error.code : "";
  if (status === 401 || code === "unauthenticated" || code === "invalid_token")
    return { ok: false, signedOut: true, message: "Signed out of the approval page. Sign in and try again." };
  if (code === "not_found") return { ok: false, message: "This run is gone. Refresh to see what's left." };
  if (code === "conflict" && err.success) return { ok: false, changed: true, message: err.data.error.message.slice(0, 200) };
  if (code === "forbidden") return { ok: false, message: "The back office refused it." };
  return { ok: false, message: "Didn't send. Your answer is still here; try again." };
}

/**
 * Where the sign-in window may go: this back office's login page and the
 * approval page it lands on. Anything else is refused, so the window can't be
 * walked off to another site, even by a link on the page.
 */
export function onBackOffice(origin: string, url: string): boolean {
  try {
    return new URL(url).origin === new URL(origin).origin;
  } catch {
    return false;
  }
}

/**
 * A request the back office's own pages may make: to its origin, or to its change feed's socket on the same host and
 * port (`wss:` beside `https:`, `ws:` beside `http:`), which the owner page follows to update in place. Navigation
 * stays held to `onBackOffice`.
 */
export function backOfficeRequest(origin: string, url: string): boolean {
  if (onBackOffice(origin, url)) return true;
  try {
    const u = new URL(url);
    const home = new URL(origin);
    const twin = home.protocol === "https:" ? "wss:" : home.protocol === "http:" ? "ws:" : "";
    return !!twin && u.protocol === twin && u.host === home.host && !u.username && !u.password;
  } catch {
    return false;
  }
}

/** Sign-in is finished when the window lands on the approval page itself. */
export function landedSignedIn(origin: string, url: string): boolean {
  try {
    const u = new URL(url);
    return u.origin === new URL(origin).origin && u.pathname === "/";
  } catch {
    return false;
  }
}

// ------------------------------------------------------------ messages

/** The proposal a message is about, from what main last read. */
export interface ProposalRef {
  id: string;
  title: string;
  /** Who filed it, as the card shows it: "cto · for cto · memory". */
  agent: string;
  runId?: string;
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** What the owner typed, sent into the thread of the run that filed the proposal. */
export function proposalMessage(p: ProposalRef, text: string): string {
  return `${text.trim()}\n\n(About your proposal in my inbox, item ${p.id}: "${clip(oneLine(p.title), 160)}". I haven't decided it here; it's still in the inbox.)`;
}

/** The first message of a new conversation with Employee 0, when the proposal's run has no thread. */
export function proposalOpening(p: ProposalRef, text: string): string {
  return [
    `I'm going through my approval inbox. This is about proposal ${p.id} (${oneLine(p.agent)}${p.runId ? `, run ${p.runId}` : ""}): "${clip(oneLine(p.title), 300)}".`,
    "Pass what I say to whoever filed it, or act on it as Employee 0. Approving and rejecting stay with me.",
    "",
    text.trim(),
  ].join("\n");
}

/** What the card says about where a message goes, before it is sent. */
export function messageTarget(p: { threadUrl?: string; agent: string }, conversations: boolean): string {
  if (!conversations) return "Saved as the note on your decision. Set up T3 Code in Connections to message the agent from here.";
  return p.threadUrl
    ? "Send goes into the thread of the run that filed it. Approve or Deny saves it as your note too."
    : "Send starts a thread with Employee 0 about it. Approve or Deny saves it as your note too.";
}

/**
 * The cards to draw: every pending proposal, plus the ones decided in this
 * window that a refresh has since dropped, each where it was (newest first).
 * A decision shows its result on its own card; the list never jumps under the
 * reader's pointer.
 */
export function proposalsShown<T extends { id: string; at: string }>(pending: readonly T[], decidedHere: Readonly<Record<string, T>>): T[] {
  const ids = new Set(pending.map((p) => p.id));
  const kept = Object.values(decidedHere).filter((p) => !ids.has(p.id));
  return [...pending, ...kept].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/**
 * Whether the inbox pane stays up after its row left the queue: only when the
 * owner decided its last proposals here (a decision pressed after the inbox was
 * last seen with a proposal not yet decided here), it is still the selected item, and the folder on
 * screen is one the inbox shows in. A switch to another folder, or a queue
 * emptied elsewhere (the approval page), lets the normal selection run.
 */
export function keepDecidedInbox(o: {
  inboxInQueue: boolean;
  selected: boolean;
  folderShowsInbox: boolean;
  lastDecidedHereAt: number | undefined;
  inboxLastSeenAt: number | undefined;
}): boolean {
  if (o.inboxInQueue || !o.selected || !o.folderShowsInbox) return false;
  if (o.lastDecidedHereAt === undefined || o.inboxLastSeenAt === undefined) return false;
  return o.lastDecidedHereAt >= o.inboxLastSeenAt;
}
