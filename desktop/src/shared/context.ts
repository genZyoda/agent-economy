// One item's full context, as the back office's get_item_context returns it
// (GET /v1/mirror/item-context), cut to what an item card shows: what
// approving changes, the run around it, its thread, the pull requests it
// names, its other proposals and its recent memory activity. Read with the
// app's read token; parsed with Zod, so anything unexpected shows as "couldn't
// load" rather than as half a card. Pure, tested.

import { z } from "zod";
import { openableLink } from "./catchup.ts";
import { plainWords } from "./markdown.ts";

const Run = z.object({
  id: z.string(),
  agent: z.string(),
  job: z.string().default(""),
  status: z.string(),
  summary: z.string().default(""),
  needsDecision: z.string().default(""),
  decision: z.string().default(""),
  threadUrl: z.string().default(""),
  updatedAt: z.string(),
});

const Inbox = z.object({ id: z.string(), kind: z.string(), namespace: z.string(), reason: z.string().default(""), status: z.string() });

const Activity = z.object({ op: z.string(), at: z.string(), memoryIds: z.array(z.string()).default([]), reason: z.string().default("") });

const Ref = z.union([
  z.object({ kind: z.literal("shown"), id: z.string(), namespace: z.string(), firstLine: z.string() }),
  z.object({ kind: z.literal("private"), id: z.string(), namespace: z.string() }),
]);

export const ItemContextSchema = z.object({
  kind: z.string(),
  id: z.string(),
  change: z
    .object({
      memoryId: z.string().nullable(),
      before: z.string().nullable(),
      after: z.string().nullable(),
      removes: z.boolean().default(false),
      hidden: z.boolean().default(false),
      stale: z.boolean(),
    })
    .nullable()
    .default(null),
  run: Run.nullable().default(null),
  threadUrl: z.string().default(""),
  pullRequests: z.array(z.string()).default([]),
  proposals: z.array(Inbox).default([]),
  runs: z.array(Run).default([]),
  activity: z.array(Activity).default([]),
  memories: z.array(Ref).default([]),
});
export type ItemContext = z.infer<typeof ItemContextSchema>;

/** What a card draws from an item's context: plain data, every link checked. */
export interface ContextView {
  /** hidden: a private memory, whose words are left out (a null after then isn't a removal). */
  change?: { before: string | null; after: string | null; removes: boolean; hidden: boolean; stale: boolean };
  run?: { id: string; agent: string; job: string; status: string; summary: string; question: string; answer: string };
  /** The run's thread, when it is a link the app may open. */
  threadUrl?: string;
  pullRequests: string[];
  /** Other proposals from the same run, one line each. */
  proposals: string[];
  /** Runs that name this pull request (kind pr), one line each. */
  runs: string[];
  /** Recent memory activity, newest first, one line each. */
  activity: string[];
}

const ACTIVITY_LINES = 8;

/** The card's view of an item's context. */
export function contextView(c: ItemContext): ContextView {
  const refs = new Map(c.memories.map((m) => [m.id, m]));
  const memoryWords = (id: string) => {
    const ref = refs.get(id);
    return !ref ? id : ref.kind === "shown" ? `${ref.namespace}: ${plainWords(ref.firstLine, 200)}` : `${ref.namespace} (private)`;
  };
  const thread = openableLink(c.threadUrl || c.run?.threadUrl || "");
  return {
    ...(c.change
      ? {
          change: {
            before: c.change.before,
            after: c.change.after,
            removes: c.change.removes || (c.change.after === null && !c.change.hidden),
            hidden: c.change.hidden,
            stale: c.change.stale,
          },
        }
      : {}),
    ...(c.run
      ? {
          run: {
            id: c.run.id,
            agent: c.run.agent,
            job: c.run.job,
            status: c.run.status,
            summary: c.run.summary,
            question: c.run.needsDecision,
            answer: c.run.decision,
          },
        }
      : {}),
    ...(thread ? { threadUrl: thread } : {}),
    pullRequests: c.pullRequests.filter((u) => u.startsWith("https://github.com/")),
    proposals: c.proposals.map((p) => `${p.kind} in ${p.namespace} · ${p.status}${p.reason ? ` · ${plainWords(p.reason, 300)}` : ""}`),
    runs: c.runs.map((r) => `${r.agent}${r.job ? ` · ${r.job}` : ""} · ${r.status}${r.summary ? ` · ${plainWords(r.summary, 300)}` : ""}`),
    activity: c.activity
      .slice(0, ACTIVITY_LINES)
      .map(
        (a) =>
          `${a.op}${a.memoryIds.length ? ` · ${a.memoryIds.slice(0, 3).map(memoryWords).join("; ")}` : a.reason ? ` · ${plainWords(a.reason, 300)}` : ""}`,
      ),
  };
}
