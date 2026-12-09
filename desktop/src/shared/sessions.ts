// Agent sessions started from the app: the conversations the owner opens by
// answering or commenting in a brief, or with "Do it". They run in the
// owner's agent app (T3 Code for now, through its `t3` command line); the app
// sends only what the owner typed and shows the replies. This file holds the
// shapes `t3` prints, parsed with Zod, and the rule that ranks sessions.
// Pure, tested.

import { z } from "zod";
import { markdownPlain } from "./markdown.ts";

/**
 * T3 Code's thread ids, such as `mcp:3f2a…` or `thread:project:mcp%3A3f2a…:9c1d…`:
 * a letter or digit first, so none reads as a flag. A `%` is part of some ids
 * (a scheduled task's thread keeps its project id encoded), so ids are used
 * exactly as T3 Code gives them, never decoded or re-encoded.
 */
const THREAD_ID = /^[A-Za-z0-9][A-Za-z0-9_:%-]{0,199}$/;

/** What the app keeps about a session it started, on this Mac. */
export const SessionSchema = z.object({
  threadId: z.string().regex(THREAD_ID),
  /** Where the conversation is: a t3-thread:// link. */
  link: z.string().max(2000).default(""),
  title: z.string().max(300),
  /** What started it: a brief (its id), a planner task, a proposal, a run filed from an error report, or Ask on an item. */
  from: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("brief"), briefId: z.string().max(200), briefTitle: z.string().max(200) }),
    z.object({ kind: z.literal("task"), itemId: z.string().max(300) }),
    z.object({ kind: z.literal("proposal"), inboxId: z.string().max(80), title: z.string().max(200) }),
    z.object({ kind: z.literal("run"), runId: z.string().max(80) }),
    z.object({ kind: z.literal("routine"), job: z.string().max(60) }),
    /** A side session about one item (shared/ask.ts): its kind and id as get_item_context takes them. */
    z.object({
      kind: z.literal("ask"),
      item: z.object({ kind: z.enum(["inbox", "run", "pr"]), id: z.string().max(300) }),
      title: z.string().max(200),
    }),
    /** One of the "Show me around" tour's sessions (shared/onboarding.ts). */
    z.object({ kind: z.literal("tour"), step: z.enum(["teach", "proof", "brief", "check"]) }),
  ]),
  createdAt: z.string(),
  /** When the owner last looked at its replies here. */
  seenAt: z.string().nullable().default(null),
  /** An older brief's conversation, replaced by a newer one: not listed, kept so answering that brief again reuses its thread. */
  hidden: z.boolean().default(false),
});
export type Session = z.infer<typeof SessionSchema>;

export const ThreadMessageSchema = z.object({
  role: z.string(),
  text: z.string().default(""),
  runId: z.string().nullable().optional(),
});
export type ThreadMessage = z.infer<typeof ThreadMessageSchema>;

/** `t3 thread show <id> --json`, keeping what the chat needs. */
export const ThreadShowSchema = z.object({
  thread: z.object({
    threadId: z.string(),
    title: z.string().default(""),
    link: z.string().default(""),
    status: z.string().default(""),
    updatedAt: z.string().optional(),
    /** Approvals or questions the agent is waiting on. */
    pendingRequestCount: z.number().default(0),
  }),
  messages: z.array(ThreadMessageSchema).default([]),
  error: z.unknown().optional(),
});
export type ThreadShow = z.infer<typeof ThreadShowSchema>;

/**
 * `t3 thread start … --json`: the new thread's id and link. The id may be at
 * the top or under `thread`; anything without one is refused.
 */
export const ThreadStartSchema = z.union([
  z.object({ threadId: z.string().regex(THREAD_ID) }),
  z.object({ thread: z.object({ threadId: z.string().regex(THREAD_ID) }) }).transform((x) => ({ threadId: x.thread.threadId })),
]);

/** Thread ids as T3 Code makes them; anything else never reaches the command line. */
export const THREAD_ID_PATTERN = THREAD_ID;

/**
 * The thread id in a T3 Code thread link. In `t3-thread://v2/<environment>/<thread>`
 * the id is T3 Code's own, as is: it is taken exactly, never decoded (an id
 * such as `thread:project:mcp%3A…` keeps its `%3A`). The web app's
 * `https://app.t3.codes/threads/<environment>/<thread>` puts the id in the
 * path URL-encoded, so that one form is decoded once.
 */
export function threadIdOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const raw = /^t3-thread:\/\/v2\/[^/?#]+\/([^/?#]+)$/.exec(url)?.[1];
  const web = /^https:\/\/app\.t3\.codes\/threads\/[^/?#]+\/([^/?#]+)$/.exec(url)?.[1];
  let id: string | undefined = raw;
  if (!id && web) {
    try {
      id = decodeURIComponent(web);
    } catch {
      return undefined;
    }
  }
  return id && THREAD_ID.test(id) ? id : undefined;
}

/**
 * Where an answer typed in a brief goes, in order: the conversation the app
 * already has about that brief, then the brief's own thread (the one its run
 * links to now). Each at most once. When none takes it, a new conversation
 * about the brief is started.
 */
export function briefThreads(sessionThread: string | undefined, briefThreadUrl: string | undefined): string[] {
  const ids = [sessionThread, threadIdOf(briefThreadUrl)].filter((x): x is string => !!x && THREAD_ID.test(x));
  return [...new Set(ids)];
}

/** `t3` saying the thread isn't there (deleted, or an id it doesn't know): try the next place instead. */
export function threadGone(message: string): boolean {
  return /\bnot found\b|\bno longer available\b/i.test(message);
}

/** One session as the window shows it: what it is, where it stands, its latest words. */
export interface SessionView {
  threadId: string;
  title: string;
  link: string;
  from: Session["from"];
  state: SessionState;
  /** The latest reply from the agent as plain words (no Markdown), cut at a word, for previews. */
  latest: string;
  messages: { role: "you" | "agent"; text: string }[];
  /** True when the agent said something since the owner last looked. */
  unread: boolean;
  updatedAt: string;
}

export type SessionState = "waiting" | "working" | "trouble" | "done";

export const STATE_NAMES: Record<SessionState, string> = {
  waiting: "Waiting on you",
  working: "Working",
  trouble: "Stopped",
  done: "Done",
};

/** T3's thread status in the owner's terms. */
export function stateOf(status: string): SessionState {
  const s = status.toLowerCase();
  if (/wait|input|approval|question|blocked|pending_user/.test(s)) return "waiting";
  if (/run|start|queue|progress|busy/.test(s)) return "working";
  if (/fail|error|interrupt|cancel/.test(s)) return "trouble";
  return "done";
}

const ROLE_YOU = /^(user|owner|human|you)$/i;

/** Builds the window's view of a session from what `t3` showed. */
export function viewOf(s: Session, shown: ThreadShow | undefined): SessionView {
  const messages = (shown?.messages ?? [])
    .filter((m) => m.text.trim())
    .map((m) => ({ role: ROLE_YOU.test(m.role) ? ("you" as const) : ("agent" as const), text: m.text }));
  const lastAgent = [...messages].reverse().find((m) => m.role === "agent");
  const updatedAt = shown?.thread.updatedAt ?? s.createdAt;
  const state = !shown ? "working" : shown.thread.pendingRequestCount > 0 ? "waiting" : stateOf(shown.thread.status);
  // A finished turn whose reply ends in a question is waiting on the owner.
  const asks = state === "done" && !!lastAgent && /\?\s*$/.test(lastAgent.text.trim()) && messages.at(-1)?.role === "agent";
  return {
    threadId: s.threadId,
    title: s.title,
    link: shown?.thread.link || s.link,
    from: s.from,
    state: asks ? "waiting" : state,
    latest: markdownPlain(lastAgent?.text ?? "", 220),
    messages,
    unread: !!lastAgent && (!s.seenAt || updatedAt > s.seenAt),
    updatedAt,
  };
}

const ORDER: Record<SessionState, number> = { waiting: 0, trouble: 1, working: 2, done: 3 };

/** Waiting on the owner first, then stopped, then working, then done (unread before read), newest first within each. */
export function rankSessions(list: readonly SessionView[]): SessionView[] {
  return [...list].sort(
    (a, b) =>
      ORDER[a.state] - ORDER[b.state] ||
      (a.state === "done" ? Number(b.unread) - Number(a.unread) : 0) ||
      b.updatedAt.localeCompare(a.updatedAt),
  );
}

/** Replaced brief conversations kept (unlisted) so their threads can be found again. */
const HIDDEN_BRIEFS = 20;

/**
 * The list after session `s` is started or used. Briefs show one
 * conversation, the one most recently answered: talking about another brief
 * replaces the last one in Sessions. Replaced ones stay stored but hidden (the
 * newest few), so answering that brief again reuses its thread; nothing is
 * deleted in the agent app. Task sessions are kept as they are. Newest first.
 */
export function withSession(list: readonly Session[], s: Session): Session[] {
  const found = list.find((x) => x.threadId === s.threadId);
  const kept: Session = found ? { ...found, hidden: false } : { ...s, hidden: false };
  let hiddenBriefs = 0;
  const rest: Session[] = [];
  for (const x of list) {
    if (x.threadId === s.threadId) continue;
    const brief = x.from.kind === "brief";
    const hidden = x.hidden || (brief && s.from.kind === "brief");
    if (brief && hidden && ++hiddenBriefs > HIDDEN_BRIEFS) continue;
    rest.push(hidden === x.hidden ? x : { ...x, hidden });
  }
  return [kept, ...rest];
}

/** At most one listed brief session, the newest; for a list saved before that rule. Others are hidden, not dropped. */
export function oneBriefSession(list: readonly Session[]): Session[] {
  const newest = list
    .filter((x) => x.from.kind === "brief" && !x.hidden)
    .reduce<Session | undefined>((a, b) => (!a || b.createdAt > a.createdAt ? b : a), undefined);
  return list.map((x) => (x.from.kind === "brief" && !x.hidden && x !== newest ? { ...x, hidden: true } : x));
}

/** The sessions Sessions lists: everything not hidden. */
export function shownSessions(list: readonly Session[]): Session[] {
  return list.filter((x) => !x.hidden);
}

/** A short title for a new session, from what started it. */
export function sessionTitle(from: Session["from"], firstLine: string): string {
  const what = firstLine.replace(/\s+/g, " ").trim().slice(0, 60);
  return from.kind === "brief"
    ? `Brief · ${what}`
    : from.kind === "proposal"
      ? `Proposal · ${what}`
      : from.kind === "run"
        ? `Error · ${what}`
        : from.kind === "routine"
          ? `Brief · ${what}`
          : from.kind === "ask"
            ? `Ask · ${what}`
            : from.kind === "tour"
              ? what
              : `Do it · ${what}`;
}

/**
 * The floating companion's rule: which session, if any, has a reply worth
 * showing the owner wherever they are. A finished turn (not one still working)
 * with words the owner hasn't seen, newer than the last one the companion
 * showed for that thread. Ranked order, so a question waiting on the owner wins.
 */
export function companionPick(ranked: readonly SessionView[], shown: Readonly<Record<string, string>>): SessionView | undefined {
  return ranked.find(
    (s) => s.unread && s.state !== "working" && !!s.latest && (!shown[s.threadId] || s.updatedAt > (shown[s.threadId] ?? "")),
  );
}
