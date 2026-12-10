// The owner page's views inside an ordinary chat client: what the mirror MCP
// server's show_needs_you, show_today and show_brief tools return, and the
// MCP Apps metadata that lets a client that supports the extension
// (io.modelcontextprotocol/ui, spec 2026-01-26) draw them inline in the
// conversation. Clients without it read the same result as text.
//
// The sections are the owner page's own (front-page.ts): needsYouView,
// doneView and briefsView build them, so the page and these views can't
// drift. What is left out is what the owner page reads with its session
// alone (the memory history, reactions, the memory setting): these tools run
// on an assistant's token, so their Done points to /history for memory and
// department changes, with Undo, instead of listing them.
//
// The view draws these as DOM text (web/app-view/). It is read-only, except
// where the owner turned on AGENT_DECISIONS: then a question carries an answer
// box whose Send calls the existing answer_run tool through the host, the same
// tool the owner's assistant uses on their instruction. Nothing here adds a
// way to decide or undo.
//
// Pure: no I/O, no framework.
import { z } from "zod";
import { markdownPlain } from "./markdown.ts";
import {
  briefsView,
  BriefViewSchema,
  doneView,
  FrontPageViewSchema,
  LinkSchema,
  needsYouView,
  type FrontPageInput,
  type NeedsRow,
} from "./front-page.ts";
import { editionDate } from "./approval.ts";
import { briefSlot, needsHeadline, ownerSection, type BriefSlot } from "./screens.ts";
import type { Brief, Run } from "./mirror.ts";

// ---------------------------------------------------------------------------
// MCP Apps metadata.

/** The one view resource every show_ tool draws in. */
export const APP_VIEW = {
  uri: "ui://agent-economy/owner-view.html",
  /** The extension's MIME type for an HTML view. */
  mimeType: "text/html;profile=mcp-app",
  name: "owner-view",
  title: "The Mirror: your owner page",
  description: "What needs you, what was done in the last 24 hours, and your briefs, drawn in the conversation.",
} as const;

/** The extension's id, as clients and servers name it. */
export const APP_EXTENSION = "io.modelcontextprotocol/ui";

/**
 * The view's own metadata, sent with its HTML. Its CSP declares no outside
 * origin at all: no connections, scripts, styles, fonts, images or frames from
 * anywhere, so the host's restrictive default holds (connect-src 'none'). It
 * sets no `domain`: a dedicated origin is only for a view that calls an API or
 * runs its own sign-in, and this one does neither.
 */
export const APP_VIEW_META = {
  ui: {
    csp: { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [] },
    prefersBorder: true,
  },
} as const;

/** A show_ tool's metadata: the view it draws in, callable by the model and by that view (to refresh it). */
export const APP_TOOL_META = {
  ui: { resourceUri: APP_VIEW.uri, visibility: ["model", "app"] },
  // The flat key older hosts read; the spec keeps it until the extension is final.
  "ui/resourceUri": APP_VIEW.uri,
} as const;

// ---------------------------------------------------------------------------
// What the tools return.

const common = {
  /** The back office's address: where "on your page" links go. */
  origin: z.string(),
  /** Whether this caller may send the owner's answer with answer_run (the owner turned on AGENT_DECISIONS); else the view links to the page. */
  decisions: z.boolean(),
  /** The same view in words, for clients that don't draw views. */
  text: z.string(),
};

export const NeedsYouAppSchema = z.object({
  view: z.literal("needs-you"),
  ...common,
  dateline: z.string(),
  headline: z.string(),
  needsYou: FrontPageViewSchema.shape.needsYou,
});
export type NeedsYouApp = z.infer<typeof NeedsYouAppSchema>;

export const TodayAppSchema = z.object({
  view: z.literal("today"),
  ...common,
  dateline: z.string(),
  done: FrontPageViewSchema.shape.done,
  /** Where memory and department changes are, each with Undo: the owner's history page. */
  history: LinkSchema,
});
export type TodayApp = z.infer<typeof TodayAppSchema>;

export const BriefAppSchema = z.object({
  view: z.literal("brief"),
  ...common,
  /** The brief asked for; null when there is none. */
  brief: BriefViewSchema.nullable(),
  /** What the view says when there is no brief. */
  empty: z.string(),
});
export type BriefApp = z.infer<typeof BriefAppSchema>;

/** Every result the view draws; it parses each one with this before drawing. */
export const AppViewSchema = z.discriminatedUnion("view", [NeedsYouAppSchema, TodayAppSchema, BriefAppSchema]);
export type AppView = z.infer<typeof AppViewSchema>;

/** The words a press in the view sends with answer_run as its note: where the owner's instruction came from. */
export const VIEW_ANSWER_NOTE = "The owner typed this answer and pressed Send answer on this question in the Mirror's view in their chat.";

/** The note a press of Approve or Reject in the view sends with decide_inbox. */
export const VIEW_DECIDE_NOTE = "The owner pressed this button on this item in the Mirror's view in their chat.";

/** Where an answer goes when the view can't send it. */
export const ON_YOUR_PAGE = "Answer on your page";

/** The history link Done carries: memory and department changes, with Undo, live there. */
export const HISTORY_LINK = { href: "/history", label: "Memory and department changes, with Undo, are in your history" } as const;

/**
 * Where a link in a view goes, as an address the host may open: a path on the
 * back office (from the model's own links) or a part of the owner page becomes
 * an address there; http(s) and T3 Code links, which the model already checked
 * (threadLink, briefItemHref, briefLinkHref), pass as they are; anything else
 * opens nothing.
 */
export function viewHref(origin: string, href: string): string | null {
  if (href.startsWith("#")) return `${origin}/${href}`;
  if (href.startsWith("/") && !href.startsWith("//")) return `${origin}${href}`;
  if (/^https?:\/\//i.test(href) || href.startsWith("t3code://")) return href;
  return null;
}

/** What a view needs beyond the records: the back office's address and whether this caller can send answers. */
export interface ViewContext {
  origin: string;
  decisions: boolean;
}

// ---------------------------------------------------------------------------
// Needs you.

const rowWords = (row: NeedsRow, origin: string): string => {
  switch (row.kind) {
    case "run": {
      const ask = markdownPlain([{ kind: "paragraph", children: row.ask }, ...row.askMore]);
      return `The ${row.agent} department asks (${row.when}): ${ask}\n  Holds up: ${row.holdsUp}`;
    }
    case "item":
      return `${row.card.headline} (${row.card.when})\n  Holds up: ${row.holdsUp}`;
    case "queue": {
      const tags = [row.app, row.need || row.tier, row.count].filter(Boolean).join(", ");
      return `${row.title}${tags ? ` (${tags})` : ""}${row.href ? ` ${row.href}` : ""}\n  Holds up: ${row.holdsUp}`;
    }
    case "proposals":
      return `${row.title}: ${viewHref(origin, row.href) ?? row.href}`;
    default: {
      const _exhaustive: never = row;
      return _exhaustive;
    }
  }
};

export function needsYouText(view: Omit<NeedsYouApp, "text">): string {
  const lines = [`${ownerSection("needs-you").title} · ${view.dateline}`, view.headline];
  for (const [i, row] of view.needsYou.list.entries()) lines.push(`${i + 1}. ${rowWords(row, view.origin)}`);
  for (const problem of view.needsYou.problems) lines.push(`Couldn't load: ${problem}`);
  if (view.needsYou.note) lines.push(view.needsYou.note);
  if (view.needsYou.list.some((row) => row.kind === "run"))
    lines.push(
      view.decisions
        ? "The owner answers each question in their own words; answer_run sends an answer only on their explicit instruction."
        : `${ON_YOUR_PAGE}: ${view.origin}/`,
    );
  return lines.join("\n");
}

/** Everything that needs the owner, as the owner page ranks it. */
export function needsYouApp(input: FrontPageInput, context: ViewContext): NeedsYouApp {
  const needsYou = needsYouView(input);
  const view = {
    view: "needs-you" as const,
    ...context,
    dateline: editionDate(input.now, input.timeZone),
    headline: needsYou.count === 0 && needsYou.problems.length ? "Part of this couldn't be loaded" : needsHeadline(needsYou.count),
    needsYou,
  };
  return { ...view, text: needsYouText(view) };
}

// ---------------------------------------------------------------------------
// Done in the last 24 hours.

export function todayText(view: Omit<TodayApp, "text">): string {
  const lines = [`${ownerSection("done").title} (${view.done.count}) · ${view.dateline}`];
  for (const row of view.done.list) {
    const status = row.kind === "run" ? ` [${row.status.words}]` : "";
    lines.push(`- ${row.when} · ${row.line}${status}`);
  }
  if (!view.done.list.length && !view.done.problems.length) lines.push(ownerSection("done").empty);
  for (const problem of view.done.problems) lines.push(`Couldn't load: ${problem}`);
  lines.push(`${view.history.label}: ${view.origin}${view.history.href}`);
  return lines.join("\n");
}

/** What was done in the last day, as the owner page lists it (memory and department changes are on the history page). */
export function todayApp(input: FrontPageInput, context: ViewContext): TodayApp {
  const view = {
    view: "today" as const,
    ...context,
    dateline: editionDate(input.now, input.timeZone),
    done: doneView(input),
    history: { ...HISTORY_LINK },
  };
  return { ...view, text: todayText(view) };
}

// ---------------------------------------------------------------------------
// A brief.

/** Which brief show_brief draws: the newest morning or evening one, the newest of any kind, or one by id. */
export type BriefChoice = "morning" | "evening" | "newest";

const SLOT_OF: Readonly<Record<Exclude<BriefChoice, "newest">, BriefSlot>> = { morning: "morning", evening: "night" };

/** Briefs read through other views (the queue's lines, the gardener's log line), never drawn as a brief. */
export const readable = (brief: Pick<Brief, "kind">) => brief.kind !== "queue" && brief.kind !== "log";

/** The brief asked for among the newest ones (newest first), using each brief's run for its job; null when none fits. */
export function pickBrief(briefs: readonly Brief[], runs: ReadonlyMap<string, Run>, which: BriefChoice): Brief | null {
  const candidates = briefs.filter(readable);
  if (which === "newest") return candidates[0] ?? null;
  const slot = SLOT_OF[which];
  return candidates.find((brief) => briefSlot(runs.get(brief.runId)?.job ?? "", brief.title) === slot) ?? null;
}

/** What show_brief says when there is no such brief. */
export const NO_BRIEF: Readonly<Record<BriefChoice | "id", string>> = {
  morning: "No morning brief has come in yet.",
  evening: "No evening brief has come in yet.",
  newest: "No brief has come in yet.",
  id: "There is no brief with that id. It may have been pruned.",
};

/** What show_brief says when it looked through the newest `scanned` briefs, more remain, and none fits. */
export const noBriefWithin = (which: BriefChoice, scanned: number): string =>
  which === "newest" ? NO_BRIEF.newest : `No ${which} brief among your newest ${scanned} briefs; list_briefs can look further back.`;

export function briefText(view: Omit<BriefApp, "text">): string {
  const brief = view.brief;
  if (!brief) return view.empty;
  const lines = [brief.kicker, brief.greeting ? `${brief.greeting} ${brief.title}` : brief.title, `${brief.when} · ${brief.minutes}`];
  const lead = markdownPlain(brief.lead);
  if (lead) lines.push("", lead);
  for (const visual of brief.visuals) lines.push("", `${visual.kind === "chart" ? "Chart" : "To read and watch"}: ${visual.title}`);
  for (const section of brief.sections) lines.push("", section.heading, markdownPlain(section.body));
  for (const item of brief.items) lines.push(`- ${item.title}${item.href ? ` ${item.href}` : ""}`);
  if (brief.thread) lines.push("", `${brief.thread.label}: ${brief.thread.href}`);
  lines.push("", `On your page: ${view.origin}/#brief-${brief.id}`);
  return lines.join("\n");
}

/** One brief, set as the owner page sets it; `input.briefs` holds just that brief (or none) and `recentRuns` its run. */
export function briefApp(input: FrontPageInput, context: ViewContext, empty: string): BriefApp {
  const briefs = briefsView(input);
  const view = {
    view: "brief" as const,
    ...context,
    brief: briefs.list.ok ? (briefs.list.value[0] ?? null) : null,
    empty: briefs.list.ok ? empty : briefs.list.message,
  };
  return { ...view, text: briefText(view) };
}
