// The owner page's WebMCP tools, as data and pure rules: what each tool is
// called, what it says it does, what it takes, and what it answers, built
// from the same view models the page draws. The page registers them with the
// browser's `document.modelContext` (W3C WebMCP draft) when there is one
// (web/src/webmcp.ts); an agent in the owner's browser can then read what
// needs the owner and, for the three acting tools, ask the owner to press
// Confirm on the page. Nothing here decides: an acting tool's request is only
// sent after that press, through the page's own session-only operation.
//
// Answers are plain words and Markdown blocks (MdBlock), never HTML. Never
// add a tool for merging, money, publishing, the memory setting, tokens or
// connections: `WEBMCP_NEVER` lists them and tests refuse a tool that matches.
//
// Pure: no I/O, no framework.
import type { Block, BriefView, DoneRow, FrontPageView, InboxCardSchema, NeedsRow } from "./front-page.ts";
import type { z } from "zod";
import { markdownPlain, type MdBlock, type MdInline } from "./markdown.ts";
import type { InboxKind } from "./mirror.ts";

/** A JSON Schema for a tool's input, as the WebMCP draft takes it. */
export interface ToolInputSchema {
  type: "object";
  properties: Record<string, { type: "string"; description: string; enum?: readonly string[]; maxLength?: number }>;
  required: readonly string[];
  additionalProperties: false;
}

export interface ToolSpec {
  name: string;
  title: string;
  description: string;
  inputSchema: ToolInputSchema;
  /** Read tools only read; acting tools change something, and only after the owner presses Confirm on the page. */
  acts: boolean;
}

const none: ToolInputSchema = { type: "object", properties: {}, required: [], additionalProperties: false };
const idOnly = (description: string): ToolInputSchema => ({
  type: "object",
  properties: { id: { type: "string", description, maxLength: 200 } },
  required: ["id"],
  additionalProperties: false,
});

/** The longest answer the back office takes (mirror.decideRun). */
export const ANSWER_MAX = 2000;

/** Every tool the page registers. Their names are the WebMCP surface; change them only with the rules (AGENTS.md). */
export const WEBMCP_TOOLS = [
  {
    name: "get_needs_you",
    title: "What needs the owner",
    description:
      "Lists what is waiting on the owner right now, ranked: questions from their agents, items to decide, and lines from their agents' queue brief (pull requests, money and publishing questions). Read-only.",
    inputSchema: none,
    acts: false,
  },
  {
    name: "get_done_today",
    title: "What was done in the last 24 hours",
    description:
      "Lists what was done in the last 24 hours: runs finished, memory changes (each with the id get_memory_change and undo_memory_change take), department changes, briefs published and finished queue lines. Read-only.",
    inputSchema: none,
    acts: false,
  },
  {
    name: "get_brief",
    title: "Read one of today's briefs",
    description:
      "Reads one of the last day's briefs whole, as Markdown blocks: its lead, sections, charts in words and reading list. Read-only.",
    inputSchema: idOnly("The brief's id, from get_done_today (a brief line) or the page."),
    acts: false,
  },
  {
    name: "get_memory_change",
    title: "Read one memory change",
    description:
      "Reads one memory change from the last 24 hours: what it was before and after, who made it, and whether it was undone. Read-only.",
    inputSchema: idOnly("The change's id, from get_done_today."),
    acts: false,
  },
  {
    name: "undo_memory_change",
    title: "Undo a memory change",
    description:
      "Asks the owner, on the page, to undo one memory change from the last 24 hours. Nothing happens unless the owner presses Confirm there; the answer says whether they did.",
    inputSchema: idOnly("The change's id, from get_done_today."),
    acts: true,
  },
  {
    name: "answer_run",
    title: "Answer an agent's question",
    description:
      "Puts an answer to one of the questions under Needs you in front of the owner, on the page. It is sent only if the owner presses Confirm there; the answer says whether they did.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "The run's id, from get_needs_you.", maxLength: 200 },
        text: { type: "string", description: "The answer, in Markdown, as the owner would send it.", maxLength: ANSWER_MAX },
      },
      required: ["id", "text"],
      additionalProperties: false,
    },
    acts: true,
  },
  {
    name: "decide_item",
    title: "Approve or deny an item",
    description:
      "Asks the owner, on the page, to approve or deny one item under Needs you that isn't about memory or a department. Nothing happens unless the owner presses Confirm there; the answer says whether they did.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "The item's id, from get_needs_you.", maxLength: 200 },
        decision: { type: "string", description: "approve or deny.", enum: ["approve", "deny"] },
      },
      required: ["id", "decision"],
      additionalProperties: false,
    },
    acts: true,
  },
] as const satisfies readonly ToolSpec[];

export type ToolName = (typeof WEBMCP_TOOLS)[number]["name"];

/** Words no tool's name may carry: these stay with the owner's own clicks, elsewhere. */
export const WEBMCP_NEVER = /merge|money|pay|spend|buy|publish|post|mode|setting|token|key|secret|connection|revoke/i;

/**
 * Inbox kinds an agent may not put in front of the owner with decide_item: memory (a recommendation, approved, is a
 * pinned rule, so it counts), a department's definition, and anything unreadable. Today that is every kind, so
 * decide_item refuses each item until a kind that is about something else exists.
 */
const MEMORY_OR_DEPARTMENT: readonly (InboxKind | "unreadable")[] = [
  "memory",
  "pin",
  "update",
  "forget",
  "recommendation",
  "agent",
  "unreadable",
];
export const decidableKind = (proposalKind: string) => !MEMORY_OR_DEPARTMENT.some((k) => k === proposalKind);

// ---------------------------------------------------------------------------
// Answers: plain words and Markdown blocks.

/** What every tool answers: a sentence, and the rest as data an agent can read. */
export interface ToolAnswer {
  /** One or two plain sentences. */
  text: string;
  [key: string]: unknown;
}

const inlineWords = (inline: readonly MdInline[]) => markdownPlain([{ kind: "paragraph", children: [...inline] }]);

function needsLine(row: NeedsRow) {
  switch (row.kind) {
    case "run":
      return {
        kind: "question",
        id: row.id,
        from: `The ${row.agent} department`,
        job: row.job,
        question: [{ kind: "paragraph", children: row.ask } satisfies MdBlock, ...row.askMore],
        summary: row.summary,
        holdsUp: row.holdsUp,
        asked: row.when,
        thread: row.thread?.href ?? null,
        answerWith: "answer_run",
      };
    case "item":
      return {
        kind: "item",
        id: row.id,
        title: row.card.headline,
        subject: row.card.subject,
        reason: row.card.reason,
        holdsUp: row.holdsUp,
        decideWith: decidableKind(row.card.proposalKind) ? "decide_item" : null,
      };
    case "queue":
      return {
        kind: "queue",
        id: row.id,
        title: row.title,
        app: row.app,
        why: row.tier,
        // A question only the owner can answer (ready to merge, money, publishing): agents can't act on it here.
        need: row.need || null,
        count: row.count,
        link: row.href,
        holdsUp: row.holdsUp,
      };
    case "proposals":
      return { kind: "proposals", id: row.id, title: row.title, holdsUp: row.holdsUp, decideWith: null };
    default: {
      const _exhaustive: never = row;
      return _exhaustive;
    }
  }
}

export function needsYouAnswer(view: FrontPageView): ToolAnswer {
  const { needsYou } = view;
  return {
    text: needsYou.problems.length
      ? `${view.masthead.headline}. Some of it couldn't be loaded: ${needsYou.problems.join(" ")}`
      : `${view.masthead.headline}.`,
    count: needsYou.count,
    items: needsYou.list.map(needsLine),
    note: needsYou.note,
  };
}

function doneLine(row: DoneRow) {
  const base = { kind: row.kind, id: row.id, line: row.line, when: row.when };
  switch (row.kind) {
    case "run":
      return { ...base, status: row.status.words, summary: row.summary };
    case "change":
      return { ...base, id: row.id, words: row.snippet, undone: row.undone !== null, readWith: "get_memory_change" };
    case "department":
      // What changed, in full; the owner undoes a department change on the page themselves.
      return { ...base, words: row.snippet, undone: row.undone !== null, shown: row.blocks.flatMap(blockWords) };
    case "brief":
      // The line's id is the brief's own, as get_brief takes it.
      return { ...base, id: briefIdOf(row.id), readWith: "get_brief" };
    case "log":
      return { ...base, agent: row.agent };
    case "queue":
      return { ...base, app: row.app, link: row.href };
    default: {
      const _exhaustive: never = row;
      return _exhaustive;
    }
  }
}

export function doneTodayAnswer(view: FrontPageView): ToolAnswer {
  const n = view.done.list.length;
  const { problems } = view.done;
  // A part that didn't load is said, so an empty or short list never reads as a quiet day.
  const counted =
    n === 0
      ? problems.length
        ? "Nothing that loaded was done in the last 24 hours."
        : "Nothing was done in the last 24 hours."
      : n === 1
        ? "One thing was done in the last 24 hours."
        : `${view.done.count} things were done in the last 24 hours.`;
  return {
    text: problems.length ? `${counted} Some of it couldn't be loaded: ${problems.join(" ")}` : counted,
    items: view.done.list.map(doneLine),
    problems: view.done.problems,
  };
}

/** A brief's id, from its own id or a Done line's ("brief:<id>"). */
const briefIdOf = (id: string) => id.replace(/^brief:/, "");

const NOT_FOUND = (what: string) => ({
  text: `There is no ${what} with that id on the owner's page; ids come from get_needs_you and get_done_today.`,
});

/** Not found, unless the part of the page it would be on couldn't be read: then it may well be there, and that is said. */
export const missing = (what: string, problems: readonly string[]): ToolAnswer =>
  problems.length
    ? {
        text: `Couldn't look for that ${what}: part of the owner's page couldn't be loaded (${problems.join(" ")}). Try again in a moment.`,
      }
    : NOT_FOUND(what);

export function briefAnswer(view: FrontPageView, id: string): ToolAnswer {
  const wanted = briefIdOf(id);
  const brief: BriefView | undefined = view.briefs.list.ok ? view.briefs.list.value.find((b) => b.id === wanted) : undefined;
  if (!brief) return missing("brief from the last 24 hours", view.briefs.list.ok ? [] : [view.briefs.list.message]);
  return {
    text: `${brief.kicker}: ${brief.title}, ${brief.when} (${brief.minutes}).`,
    id: brief.id,
    title: brief.title,
    lead: brief.lead,
    sections: brief.sections.map((s) => ({ heading: s.heading, body: s.body })),
    visuals: brief.visuals.map((v) =>
      v.kind === "chart"
        ? {
            kind: "chart",
            title: v.title,
            caption: v.caption,
            range: v.range,
            series: v.series.map((s) => ({ symbol: s.symbol, name: s.name, last: s.last, change: s.change })),
            source: v.sources,
          }
        : {
            kind: "feed",
            title: v.title,
            items: v.items.map((it) => ({ title: it.title, kind: it.kind, source: it.source, link: it.href, why: it.why })),
          },
    ),
    items: brief.items.map((it) => ({ title: it.title, link: it.href, source: it.source, summary: it.summary })),
  };
}

const changeOf = (view: FrontPageView, id: string) => view.done.list.find((row) => row.kind === "change" && row.id === id);

export function memoryChangeAnswer(view: FrontPageView, id: string): ToolAnswer {
  const row = changeOf(view, id);
  if (!row || row.kind !== "change") return missing("memory change from the last 24 hours", view.done.problems);
  return {
    text: `${row.headline}, ${row.when}, ${row.who}.${row.undone ? ` ${row.undone}` : ""}`,
    id: row.id,
    headline: row.headline,
    loads: row.loads,
    undone: row.undone !== null,
    shown: row.blocks.flatMap(blockWords),
    undoWith: row.undone ? null : "undo_memory_change",
  };
}

/** A card block as a label and Markdown, for an agent to read; facts and lists as lines. */
function blockWords(block: Block): { label: string; md: MdBlock[] }[] {
  const para = (text: string): MdBlock[] => [{ kind: "paragraph", children: [{ kind: "text", text }] }];
  switch (block.kind) {
    case "quote":
      return [{ label: "", md: block.md }];
    case "text":
      return [{ label: block.label, md: block.md }];
    case "more":
      return [{ label: block.summary, md: block.md }];
    case "note":
    case "notice":
      return [{ label: "", md: para(block.text) }];
    case "facts":
      return [{ label: "", md: para(block.facts.map((f) => (f.name ? `${f.name}: ${f.value}` : f.value)).join(" · ")) }];
    case "list":
      return block.items.map((item) => ({ label: `${block.label}: ${item.title}`, md: item.md }));
    default: {
      const _exhaustive: never = block;
      return _exhaustive;
    }
  }
}

// ---------------------------------------------------------------------------
// What an acting tool puts in front of the owner, and what it answers.

/** The confirmation the owner sees on the page: what the agent asks, in words, and the two buttons. */
export interface Confirmation {
  tool: ToolName;
  title: string;
  /** What will happen, in the page's words. */
  effect: string;
  /** What the agent proposes to send, when it wrote something (an answer): shown in full as Markdown. */
  words: MdBlock[];
  confirm: string;
}

export type Prepared = { ok: true; confirmation: Confirmation; send: SendPlan } | { ok: false; answer: ToolAnswer };

export type SendPlan =
  | { kind: "undo"; id: string }
  | { kind: "answer"; id: string; decision: string; expectedUpdatedAt: string }
  | { kind: "decide"; id: string; decision: "approve" | "reject" };

const label = (text: string): MdBlock => ({ kind: "paragraph", children: [{ kind: "strong", children: [{ kind: "text", text }] }] });

export function prepareUndo(view: FrontPageView, id: string): Prepared {
  const row = changeOf(view, id);
  if (!row || row.kind !== "change") return { ok: false, answer: missing("memory change from the last 24 hours", view.done.problems) };
  if (row.undone !== null) return { ok: false, answer: { text: "That change was already undone." } };
  return {
    ok: true,
    confirmation: {
      tool: "undo_memory_change",
      title: `Undo: ${row.headline}`,
      effect: row.undoEffect,
      // What the change did, as the owner reviews it on the page (before and after, read faithfully).
      words: row.blocks.flatMap(blockWords).flatMap(({ label: heading, md }): MdBlock[] => (heading ? [label(heading), ...md] : md)),
      confirm: "Undo it",
    },
    send: { kind: "undo", id: row.id },
  };
}

export function prepareAnswer(view: FrontPageView, id: string, words: MdBlock[], text: string): Prepared {
  const row = view.needsYou.list.find((r) => r.kind === "run" && r.id === id);
  if (!row || row.kind !== "run") return { ok: false, answer: missing("question waiting on the owner", view.needsYou.problems) };
  if (!text.trim()) return { ok: false, answer: { text: "An answer needs some words." } };
  const asked = inlineWords(row.ask) || markdownPlain(row.askMore);
  return {
    ok: true,
    confirmation: {
      tool: "answer_run",
      title: `Send this answer to the ${row.agent} department?`,
      effect: `It answers “${asked}”. The department reads it on its next run.`,
      // The whole question, then the answer, so the owner sees what "the second one" refers to.
      words: [
        label("The question"),
        ...(row.ask.length ? [{ kind: "paragraph", children: row.ask } satisfies MdBlock] : []),
        ...row.askMore,
        label("The answer"),
        ...words,
      ],
      confirm: "Send answer",
    },
    send: { kind: "answer", id: row.id, decision: text.trim(), expectedUpdatedAt: row.updatedAt },
  };
}

/** decide_item works on the items the page lists under Needs you, or the More page lists, that aren't about memory or a department. */
export function prepareDecision(
  cards: readonly z.infer<typeof InboxCardSchema>[],
  id: string,
  decision: "approve" | "deny",
  problems: readonly string[] = [],
): Prepared {
  const card = cards.find((c) => c.id === id);
  if (!card) return { ok: false, answer: missing("item waiting on the owner", problems) };
  if (!decidableKind(card.proposalKind))
    return {
      ok: false,
      answer: { text: "That item is about memory or a department; the owner decides those on the More page themselves." },
    };
  return {
    ok: true,
    confirmation: {
      tool: "decide_item",
      title: `${decision === "approve" ? "Approve" : "Deny"}: ${card.headline}`,
      effect: decision === "approve" ? "It applies at once." : "It is turned down and nothing changes.",
      // What is being decided, as the card shows it, so the owner never confirms something they can't see.
      words: card.blocks.flatMap(blockWords).flatMap(({ label: heading, md }): MdBlock[] => (heading ? [label(heading), ...md] : md)),
      confirm: decision === "approve" ? "Approve" : "Deny",
    },
    send: { kind: "decide", id: card.id, decision: decision === "approve" ? "approve" : "reject" },
  };
}

/** What an acting tool answers once the owner pressed one of the buttons, or the request ended. */
export const ACT_ANSWERS = {
  confirmed: {
    undo: "The owner confirmed. The change is undone.",
    answer: "The owner confirmed. The answer was sent.",
    decide: "The owner confirmed. It is decided.",
  },
  declined: "The owner pressed Cancel on the page. Nothing was changed.",
  busy: "Another request is already waiting for the owner on the page. Try again once they've answered it.",
  cancelled: "The request was withdrawn before the owner answered. Nothing was changed.",
} as const;

/** What a read tool answers when the agent withdrew the call before the page had read it. */
export const READ_WITHDRAWN = "The request was withdrawn before the page was read.";

export const actAnswer = (plan: SendPlan): ToolAnswer => ({ text: ACT_ANSWERS.confirmed[plan.kind] });
