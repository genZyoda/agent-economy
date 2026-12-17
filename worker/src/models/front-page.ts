// The owner page as data: everything the front page at `/` shows, worked out
// on the server from the records it loads, as plain strings, numbers, links
// and Markdown blocks. Three sections, in this order (screens.ts): what needs
// the owner, what was done in the last 24 hours, and the briefs to read; plus
// the way to the More page (more-page.ts), where the dense panels live. The
// React app in web/ renders this and nothing else, as text: it never formats
// a record itself and never inserts HTML, so every rule about what the page
// shows lives here, with tests (tests/front-page.test.ts,
// tests/approval-model.test.ts). The schema is the contract between the
// Worker and the page: the page parses every response with it before
// rendering.
//
// Pure: no I/O, no framework.
import { z } from "zod";
import {
  askOf,
  BRIEF_KIND_LABELS,
  briefItemHref,
  type Chosen,
  cadenceLabel,
  chosenReactions,
  countLabel,
  editionDate,
  hueOf,
  jobLabel,
  kindLabel,
  memoryLookup,
  proposalHeadline,
  proposalSubject,
  prose,
  readProposal,
  reviewText,
  routineLabel,
  runStatusLabel,
  scopePhrase,
  skyOf,
  sourceLabel,
  threadLink,
  whenLabel,
  type MemoryLookup,
  type MemoryLookupResult,
  type Proposal,
} from "./approval.ts";
import { BriefSectionSchema, briefReading, VisualSchema } from "./brief-view.ts";
import { MdBlockSchema, MdInlineSchema, type MdBlock } from "./markdown-blocks.ts";
import { markdownWords } from "./markdown.ts";
import {
  changeHeadline,
  changeKind,
  definitionHeadline,
  definitionUndoEffect,
  loadsWhere,
  undoEffect,
  VIA_LABELS,
  type ChangeInRun,
  type DefinitionChange,
  type DefinitionState,
  type MemoryMode,
  type MemoryState,
} from "./memory-changes.ts";
import {
  isWaitingOnOwner,
  REACTIONS,
  type AgentDefinition,
  type Brief,
  type BriefItem,
  type InboxItem,
  type InboxKind,
  type Memory,
  type QueueTier,
  type ReactionRecord,
  type Run,
} from "./mirror.ts";
import {
  briefSlot,
  DONE_TIERS,
  inLastDay,
  NEED_BLOCKS,
  NEED_LABELS,
  needsHeadline,
  ownerSection,
  rankNeeds,
  SLOT_GREETINGS,
  SLOT_LABELS,
  queueNeedsOwner,
  queueTierOf,
  TIER_BLOCKS,
  TIER_LABELS,
} from "./screens.ts";

/** One part of a page: loaded, or the reason it couldn't be. */
export type Loaded<T> = { ok: true; value: T } | { ok: false; message: string };

/** What changed in memory in the last day, and the owner's memory setting (shown on More, not here). */
export interface MemoryReview {
  /** Whether memory changes wait for the owner; null when it couldn't be read. */
  mode: MemoryMode | null;
  changes: Loaded<ChangeInRun[]>;
  /** True when more changed in the last day than is listed. */
  cut: boolean;
}

/** What the server loaded for the owner page; `frontPageView` turns it into what the page shows. */
export interface FrontPageInput {
  /** Runs waiting on the owner. */
  runs: Loaded<Run[]>;
  /** Runs the owner answered in the last day: those not finished yet show under Done as waiting on their department. */
  answered?: Loaded<Run[]>;
  /** True when more answered questions were left unread, so Done's count is a floor. */
  answeredCut?: boolean;
  /** The newest finished runs, and each of today's briefs' own run, for what finished in the last day and each brief's job. */
  recentRuns: Loaded<Run[]>;
  /** True when there were more finished runs than were read, so Done's count is a floor. */
  finishedCut?: boolean;
  /** When the page is rendered (ISO): its date, and "the last 24 hours". */
  now: string;
  /** What runs published for the owner in the last day, newest first (up to TODAYS_BRIEFS). */
  briefs: Loaded<Brief[]>;
  /** True when more briefs came in than were read. */
  briefsCut?: boolean;
  /** The newest queue brief: the owner's agents' list of pull requests, money and publishing questions, and other apps. Null when there is none. */
  queue?: Loaded<Brief | null>;
  /** The owner's reactions since the briefs came in, so each shows the button they chose. */
  reactions?: readonly ReactionRecord[];
  /** Pending inbox items: those that aren't about memory or departments need the owner here; the rest wait on More. */
  inbox: Loaded<InboxItem[]>;
  /** Department definitions changed in the last day, newest first; cut when more changed than were read. Left out, none show. */
  definitions?: { changes: Loaded<DefinitionChange[]>; cut: boolean };
  memories: MemoryLookupResult;
  /** The thread of the run each proposal came from, by run id. */
  proposalThreads?: ReadonlyMap<string, string>;
  agents: AgentDefinition[] | undefined;
  /** What changed in memory in the last day. Left out, Done doesn't list memory. */
  memory?: MemoryReview;
  timeZone: string;
  /** The owner's own views, by name, each linked under More; none on a fresh copy. Removed ones stay listed while Undo can bring them back. */
  views?: readonly { name: string; title: string; removed?: boolean }[];
}

// ---------------------------------------------------------------------------
// The schema: what the page receives.

export const loaded = <T extends z.ZodType>(value: T) =>
  z.discriminatedUnion("ok", [z.object({ ok: z.literal(true), value }), z.object({ ok: z.literal(false), message: z.string() })]);

/** A link the page may follow: a path on this site, an http(s) address, or a thread link the Worker accepted. */
export const LinkSchema = z.object({ href: z.string(), label: z.string() });
export type Link = z.infer<typeof LinkSchema>;

/** A name and value ("Type: rule"); with no name, a tag. */
const FactSchema = z.object({ name: z.string(), value: z.string() });

const Md = z.array(MdBlockSchema);

/**
 * A card's body, block by block. `md` is what an agent wrote (a memory, a
 * prompt), read as Markdown into blocks the page draws as text; `text` is the
 * page's own words.
 */
export const BlockSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("quote"), md: Md }),
  z.object({ kind: z.literal("note"), text: z.string() }),
  z.object({ kind: z.literal("text"), label: z.string(), md: Md }),
  z.object({ kind: z.literal("facts"), facts: z.array(FactSchema) }),
  z.object({ kind: z.literal("notice"), tone: z.enum(["warn", "bad"]), text: z.string() }),
  z.object({ kind: z.literal("list"), label: z.string(), items: z.array(z.object({ title: z.string(), md: Md })) }),
  z.object({ kind: z.literal("more"), summary: z.string(), md: Md }),
]);
export type Block = z.infer<typeof BlockSchema>;

/** A row of a card's hidden details: its name, and its value as text with optional links. */
export const RowSchema = z.object({ name: z.string(), parts: z.array(z.object({ text: z.string(), href: z.string().nullable() })) });
export type Row = z.infer<typeof RowSchema>;

const ToneSchema = z.enum(["done", "running", "attention"]);
export const StatusSchema = z.object({ words: z.string(), tone: ToneSchema });

const ChosenSchema = z.object({ lean: z.enum(["more", "less"]).nullable(), keep: z.enum(["saved", "skipped"]).nullable() });

export const RunCardSchema = z.object({
  id: z.string(),
  agent: z.string(),
  hue: z.number().int(),
  /** The question's opening words, the card's heading; empty when it opens with a list, code or a table. */
  ask: z.array(MdInlineSchema),
  /** The rest of the question, under the heading. */
  askMore: Md,
  /** A long question is set as text rather than as a headline. */
  long: z.boolean(),
  summary: Md,
  thread: LinkSchema.nullable(),
  /** The version the answer is sent against, so an answer to a question that changed since is refused. */
  updatedAt: z.string(),
  when: z.string(),
  details: z.array(RowSchema),
});

export const InboxCardSchema = z.object({
  id: z.string(),
  kind: z.string(),
  when: z.string(),
  headline: z.string(),
  /** The memory a pin, change or forget is about, in a line, so cards that do the same thing to different memories differ. Empty when none. */
  subject: z.string(),
  blocks: z.array(BlockSchema),
  source: z.string(),
  /** The thread of the run the proposal came from, when it has one. */
  thread: LinkSchema.nullable(),
  reason: Md,
  details: z.array(RowSchema),
});

const ChangeCardSchema = z.object({
  id: z.string(),
  /** The department's colour, or null for the owner, or an agent outside any department. */
  hue: z.number().int().nullable(),
  undone: z.string().nullable(),
  headline: z.string(),
  loads: z.string().nullable(),
  when: z.string(),
  who: z.string(),
  snippet: z.string(),
  blocks: z.array(BlockSchema),
  details: z.array(RowSchema),
  undoEffect: z.string(),
});
export type ChangeCard = z.infer<typeof ChangeCardSchema>;

/** Every row under "Needs you" carries what it holds up, in a line, and when it started waiting (for ranking). */
const needsBase = { holdsUp: z.string(), since: z.string() };

export const NeedsRowSchema = z.discriminatedUnion("kind", [
  /** A run stopped on the owner's answer; answered in place. */
  RunCardSchema.extend({ kind: z.literal("run"), job: z.string(), ...needsBase }),
  /** An inbox item that isn't about memory or a department; decided in place. */
  z.object({ kind: z.literal("item"), id: z.string(), card: InboxCardSchema, ...needsBase }),
  /** A line of the owner's agents' queue brief: a pull request ready to merge, a money or publishing question, a reply owed. */
  z.object({
    kind: z.literal("queue"),
    id: z.string(),
    title: z.string(),
    /** Which app it is about (github, gmail…), and why it needs the owner. */
    app: z.string(),
    tier: z.string(),
    /** The question only the owner can answer (ready to merge, money, publishing), when the line marks one; else empty. */
    need: z.string(),
    count: z.string(),
    href: z.string().nullable(),
    when: z.string(),
    ...needsBase,
  }),
  /** The way to proposals still waiting on More (memory in approve mode, a department's definition). */
  z.object({ kind: z.literal("proposals"), id: z.string(), title: z.string(), href: z.string(), ...needsBase }),
]);
export type NeedsRow = z.infer<typeof NeedsRowSchema>;

/** Every row under "Done" has one line, when it happened (ISO, for order) and the words for it. */
const doneBase = { id: z.string(), at: z.string(), when: z.string(), line: z.string() };

const DoneEntrySchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("run"),
    ...doneBase,
    agent: z.string(),
    hue: z.number().int(),
    status: StatusSchema,
    summary: Md,
    thread: LinkSchema.nullable(),
  }),
  /** A memory change, with Undo. `persona` ones load into every session, so their words show without opening. */
  ChangeCardSchema.extend({ kind: z.literal("change"), at: z.string(), line: z.string(), persona: z.boolean() }),
  /** A department's definition changed, with Undo: its words show without opening, as it shapes every run of it. */
  ChangeCardSchema.extend({ kind: z.literal("department"), at: z.string(), line: z.string(), name: z.string() }),
  /** A brief came in: the line jumps to it under Briefs. */
  z.object({ kind: z.literal("brief"), ...doneBase, kicker: z.string(), href: z.string() }),
  /** The gardener's one line of what got done that day (a `log` brief). */
  z.object({ kind: z.literal("log"), ...doneBase, agent: z.string() }),
  /** A line the queue brief reports as done for the owner: pull requests merged, mail filed. */
  z.object({ kind: z.literal("queue"), ...doneBase, app: z.string(), href: z.string().nullable() }),
]);
type DoneEntry = z.infer<typeof DoneEntrySchema>;
/** A Done row with the words the page shows on its closed line: what kind of thing it is, and any words quoted there. */
export const DoneRowSchema = DoneEntrySchema.and(z.object({ label: z.string(), said: z.string() }));
export type DoneRow = z.infer<typeof DoneRowSchema>;

const DONE_LABELS: Record<DoneEntry["kind"], string> = {
  run: "Run",
  change: "Memory",
  department: "Department",
  brief: "Brief",
  log: "Done today",
  queue: "Done for you",
};

/** What kind of thing a Done line is, in a word: a persona change says so, and a queue line names its app. */
export function doneLabel(row: DoneEntry): string {
  if (row.kind === "change" && row.persona) return "Persona";
  if (row.kind === "queue" && row.app) return row.app;
  return DONE_LABELS[row.kind];
}

/** The persona and a department's definition load into sessions, so their words show on the closed line itself. */
export function doneSaid(row: DoneEntry): string {
  if (row.kind === "change" && row.persona) return row.snippet;
  if (row.kind === "department") return row.snippet;
  return "";
}

export const BriefViewSchema = z.object({
  id: z.string(),
  /** Morning or evening, when it is one of the day's two briefs; null for any other brief. */
  slot: z.enum(["morning", "night"]).nullable(),
  kicker: z.string(),
  greeting: z.string(),
  title: z.string(),
  when: z.string(),
  minutes: z.string(),
  lead: Md,
  sections: z.array(BriefSectionSchema),
  visuals: z.array(VisualSchema),
  thread: LinkSchema.nullable(),
  /** What the owner chose on the whole brief, from the reactions stored. */
  chosen: ChosenSchema,
  items: z.array(
    z.object({
      key: z.string(),
      title: z.string(),
      href: z.string().nullable(),
      source: z.string(),
      summary: Md,
      chosen: ChosenSchema,
    }),
  ),
});
export type BriefView = z.infer<typeof BriefViewSchema>;

export const FrontPageViewSchema = z.object({
  masthead: z.object({ sky: z.enum(["dawn", "day", "dusk", "night"]), dateline: z.string(), headline: z.string() }),
  needsYou: z.object({
    count: z.number().int(),
    list: z.array(NeedsRowSchema),
    /** Parts that couldn't be loaded, in words; the rest still shows. */
    problems: z.array(z.string()),
    /** Where the queue lines came from, and how fresh they are; "" when there are none. */
    note: z.string(),
  }),
  done: z.object({ count: z.string(), list: z.array(DoneRowSchema), problems: z.array(z.string()), more: LinkSchema }),
  briefs: z.object({ note: z.string(), list: loaded(z.array(BriefViewSchema)) }),
  more: z.object({
    /** The More page's parts, with what waits there when something does. */
    links: z.array(z.object({ href: z.string(), label: z.string(), count: z.string(), attention: z.boolean() })),
  }),
});
export type FrontPageView = z.infer<typeof FrontPageViewSchema>;

// ---------------------------------------------------------------------------
// What each action says on the item once it saved.

/** The words an inbox card shows once the owner's decision saved. */
export const DECIDED_WORDS = {
  approve: "Approved. The change is applied.",
  reject: "Rejected. Nothing changed.",
} as const;

/** The words a run card shows once the answer saved. */
export const ANSWERED_WORDS = "Answer sent. The agent reads it on its next run.";

/** The words a connection shows once it was revoked. */
export const REVOKED_WORDS = "Revoked. It can no longer reach the Mirror.";

/** The words a memory change shows once it was undone. */
export const UNDONE_WORDS = "Undone. The memory is back as it was before that change.";
/** The words a department change shows once it was undone. */
export const DEPARTMENT_UNDONE_WORDS = "Undone. The department is back as it was before that change.";

/** What a reaction button says once it saved, on the brief or item it was for. */
export const REACTED_WORDS = {
  more: "Noted: more like this. Your agents will lean that way.",
  less: "Noted: less like this. Your agents will lean away from it.",
  saved: "Saved.",
  skipped: "Skipped.",
} as const satisfies Record<(typeof REACTIONS)[number], string>;

/** What a button says while it saves and once it saved: the button the owner clicked carries the result. */
export interface ButtonWords {
  idle: string;
  pending: string;
  done: string;
}
export const BUTTON_WORDS = {
  approve: { idle: "Approve", pending: "Approving…", done: "Approved ✓" },
  reject: { idle: "Reject", pending: "Rejecting…", done: "Rejected" },
  answer: { idle: "Send answer", pending: "Sending…", done: "Answer sent ✓" },
  revoke: { idle: "Revoke", pending: "Revoking…", done: "Revoked" },
  undo: { idle: "Undo", pending: "Undoing…", done: "Undone ✓" },
} as const satisfies Record<string, ButtonWords>;

/** What a button that didn't save says: clicking it again sends the same thing. */
export const RETRY_WORDS = "Didn't save. Try again";

/**
 * Where an action button is: waiting for a click, saving, saved, failed (click to send it again), or off because
 * another button on the same item is saving or saved.
 */
export type ButtonState = "idle" | "pending" | "done" | "failed" | "off";

/** The words on a button in that state. */
export const buttonLabel = (words: ButtonWords, state: ButtonState) =>
  state === "pending" ? words.pending : state === "done" ? words.done : state === "failed" ? RETRY_WORDS : words.idle;

/**
 * The state of one of an item's buttons, from the item's one action: `mine` is whether that action was this button's
 * (the last click was on it).
 */
export function buttonState(action: { isPending: boolean; isSuccess: boolean; isError: boolean }, mine: boolean): ButtonState {
  if (action.isPending) return mine ? "pending" : "off";
  if (action.isSuccess) return mine ? "done" : "off";
  if (action.isError && mine) return "failed";
  return "idle";
}

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// The cards.

const text = (part: string) => ({ text: part, href: null });
const row = (name: string, value: string): Row => ({ name, parts: [text(value)] });
/** Detail rows, leaving out the empty ones. */
const rows = (pairs: readonly (readonly [string, string])[]): Row[] => pairs.filter(([, value]) => value).map(([n, v]) => row(n, v));
const fact = (name: string, value: string) => ({ name, value });
const EVERY_SESSION = fact("", "Pinned: every session");

function memoryNow(memory: Memory): Block[] {
  return [
    { kind: "text", label: "Now", md: reviewText(memory.body) },
    {
      kind: "facts",
      facts: [fact("Type", memory.type), fact("Namespace", memory.namespace), ...(memory.pinned ? [EVERY_SESSION] : [])],
    },
  ];
}

/** The memory as it is now, or why it can't be shown. `proposed` is its text when the proposal was made. */
function currentMemory(current: MemoryLookup, proposed?: string): Block[] {
  const snapshot: Block[] = proposed !== undefined ? [{ kind: "text", label: "When proposed", md: reviewText(proposed) }] : [];
  switch (current.phase) {
    case "none":
      return [];
    case "error":
      return snapshot.length ? snapshot : [{ kind: "note", text: "The memory's current text couldn't be loaded." }];
    case "missing":
      return [
        { kind: "notice", tone: "warn", text: "This memory is no longer in the Mirror, so approving will fail. Reject it to clear it." },
        ...snapshot,
      ];
    case "changed":
      return [
        {
          kind: "notice",
          tone: "warn",
          text: "This memory changed after it was proposed, so approving will be refused. Reject it; the agent can propose again.",
        },
        ...(current.memory.body !== proposed ? snapshot : []),
        ...memoryNow(current.memory),
      ];
    case "found":
      return memoryNow(current.memory);
  }
}

/** The proposed change in readable form, next to the memory it changes as it is now. */
export function proposalBlocks(proposal: Proposal, namespace: string, current: MemoryLookup): Block[] {
  switch (proposal.kind) {
    case "memory":
      return [
        { kind: "quote", md: reviewText(proposal.body) },
        {
          kind: "note",
          text: proposal.pinned
            ? "Approving saves it and loads it at the start of every session."
            : "Approving saves it; agents find it when they search.",
        },
      ];
    case "pin":
      return [
        ...currentMemory(current, proposal.body),
        {
          kind: "note",
          text: proposal.pinned
            ? "Approving loads this at the start of every session."
            : "Approving stops loading this in every session; agents can still find it when they search.",
        },
      ];
    case "update": {
      const before = "memory" in current ? current.memory : undefined;
      const facts = [
        ...(proposal.type !== undefined ? [fact("Type", before ? `${before.type} → ${proposal.type}` : proposal.type)] : []),
        ...(proposal.namespace !== undefined
          ? [fact("Namespace", before ? `${before.namespace} → ${proposal.namespace}` : proposal.namespace)]
          : []),
      ];
      return [
        ...currentMemory(current),
        ...(proposal.pinned !== undefined
          ? [
              {
                kind: "note",
                text: proposal.pinned
                  ? "Approving also loads it at the start of every session."
                  : "Approving also stops loading it in every session.",
              } as const,
            ]
          : []),
        ...(proposal.body !== undefined ? [{ kind: "text", label: "Proposed", md: reviewText(proposal.body) } as const] : []),
        ...(facts.length ? [{ kind: "facts", facts } as const] : []),
      ];
    }
    case "forget":
      return [
        ...currentMemory(current, proposal.body),
        { kind: "note", text: "Approving forgets this memory; agents won't load or find it again." },
      ];
    case "agent": {
      const cadence = cadenceLabel(proposal.cadenceHours);
      const facts = [
        fact("Memory", namespace),
        ...(proposal.mode ? [fact("Runs", proposal.mode)] : []),
        ...(proposal.approval ? [fact("Approval", proposal.approval)] : []),
        ...(proposal.model !== undefined ? [fact("Model", proposal.model || "the session's")] : []),
        ...(proposal.effort !== undefined ? [fact("Effort", proposal.effort || "the session's")] : []),
        ...(cadence ? [fact("Scheduled", cadence)] : []),
        ...(proposal.tools ? [fact("Tools", proposal.tools.length ? proposal.tools.join(", ") : "None")] : []),
      ];
      const blocks: Block[] = [];
      if (proposal.description) blocks.push({ kind: "text", label: "What it does", md: reviewText(proposal.description) });
      blocks.push({ kind: "facts", facts });
      if (proposal.routines)
        blocks.push(
          proposal.routines.length
            ? {
                kind: "list",
                label: "Routines",
                items: proposal.routines.map((r) => ({ title: routineLabel(r), md: reviewText(r.prompt) })),
              }
            : { kind: "note", text: "Approving removes all its routines." },
        );
      if (proposal.prompt)
        blocks.push({
          kind: "more",
          summary: `Show the prompt (${proposal.prompt.length.toLocaleString("en-US")} characters)`,
          md: reviewText(proposal.prompt),
        });
      if (proposal.remove) blocks.push({ kind: "note", text: "Approving removes this department." });
      return blocks;
    }
    case "recommendation":
      return [
        { kind: "quote", md: reviewText(proposal.text) },
        { kind: "note", text: `Approving pins it as a rule in ${namespace}, so every session there loads it.` },
      ];
    case "unreadable":
      return [
        { kind: "notice", tone: "warn", text: "This proposal's details don't match its kind. Here is exactly what was sent." },
        // Exactly what was sent, character for character: never read as Markdown.
        { kind: "more", summary: "What was sent", md: asWritten(proposal.raw) },
      ];
  }
}

export function inboxCard(item: InboxItem, input: Pick<FrontPageInput, "memories" | "proposalThreads" | "timeZone" | "agents">) {
  const proposal = readProposal(item);
  const lookup = memoryLookup(proposal, input.memories);
  const thread = item.runId ? input.proposalThreads?.get(item.runId) : undefined;
  return {
    id: item.id,
    kind: kindLabel(proposal),
    when: whenLabel(item.createdAt, input.timeZone),
    headline: proposalHeadline(proposal, item.namespace, input.agents),
    subject: proposalSubject(proposal, lookup),
    blocks: proposalBlocks(proposal, item.namespace, lookup),
    source: sourceLabel(item.source, item.agent),
    thread: thread ? threadLink(thread) : null,
    reason: prose(item.reason),
    details: rows([
      ["Kind", kindLabel(proposal)],
      ["Memory", item.namespace],
      ["Type", proposal.kind === "memory" ? proposal.type : ""],
      ["Pinned", proposal.kind === "memory" && proposal.pinned ? "Loads in every session" : ""],
      ["Department", item.agent],
      ["Proposed by", item.source || "an unnamed source"],
      ["Item", item.id],
    ]),
  };
}

/** A question longer than this is set smaller, so it reads as text rather than a headline. */
export const LONG_ASK = 160;

export function runCard(run: Run, timeZone: string) {
  const ask = askOf(run.needsDecision || "This run is waiting on you.");
  return {
    id: run.id,
    agent: run.agent,
    hue: hueOf(run.agent),
    ask: ask.title,
    askMore: ask.rest,
    long: markdownWords(run.needsDecision).length > LONG_ASK,
    summary: prose(run.summary),
    thread: threadLink(run.threadUrl),
    updatedAt: run.updatedAt,
    when: whenLabel(run.updatedAt, timeZone),
    details: rows([
      ["Department", run.agent],
      ["Job", run.job],
      ["Engine", run.harness],
      ["Started", whenLabel(run.startedAt, timeZone)],
      ["Run", run.id],
    ]),
  };
}

type Agents = readonly AgentDefinition[] | undefined;

const SNIPPET = 160;
/** A memory's words on one line (its Markdown marks left out), cut at a word to fit a card's summary. */
export const snippet = (body: string) => {
  const line = markdownWords(body);
  if (line.length <= SNIPPET) return line;
  const cut = line.slice(0, SNIPPET);
  const at = cut.lastIndexOf(" ");
  return `${(at > SNIPPET * 0.6 ? cut.slice(0, at) : cut).trimEnd()}…`;
};

/** Text shown exactly as written: one block of code, so no character of it is read as Markdown. */
const asWritten = (text: string): MdBlock[] => (text ? [{ kind: "code", text }] : []);

const scopeWords = (state: MemoryState, agents: Agents) => {
  const phrase = scopePhrase(state.namespace, agents);
  return phrase.charAt(0).toUpperCase() + phrase.slice(1);
};

/** Where it applies and whether it loads, with what it was when that changed. */
function stateRows(before: MemoryState | null, after: MemoryState, agents: Agents): Row[] {
  const where = (s: MemoryState) => `${scopeWords(s, agents)} (${s.namespace})`;
  const loads = (s: MemoryState) =>
    s.deleted ? "Forgotten: not loaded anywhere" : (loadsWhere(s, agents) ?? "Only when an agent looks it up");
  const line = (label: string, of: (s: MemoryState) => string) => {
    const was = before && !before.deleted ? of(before) : null;
    return row(label, was !== null && was !== of(after) ? `${of(after)}. Before: ${was}` : of(after));
  };
  return [line("Applies", where), line("Loads", loads), line("Kind", (s) => s.type)];
}

/** Whose colour and picture a change wears: its department's, or the lighthouse's when no department made it. */
export const changeDepartment = (change: Pick<ChangeInRun, "via" | "agent">) =>
  change.via === "owner" || change.via === "undo" || ["", "owner", "employee-0"].includes(change.agent) ? null : change.agent;

/** What the pictures on the change cards stand for. */
export const PICTURE_KEY = "A house is the department that made the change; the lighthouse is you, or an agent outside any department.";

/** One memory change as its card shows it: headline and words, opening to everything about it. */
export function changeCardView(change: ChangeInRun, agents: Agents, timeZone: string): ChangeCard {
  const { before, after, run } = change;
  const who =
    change.via === "owner" || change.via === "undo"
      ? "From you"
      : sourceLabel(change.source, change.agent === "employee-0" ? "" : change.agent);
  const reworded = before !== null && !before.deleted && before.body !== after.body;
  const department = changeDepartment(change);
  const thread = run ? threadLink(run.threadUrl) : null;
  const runRow: Row = {
    name: "Run",
    parts: run
      ? [
          { text: `${run.agent} · ${jobLabel(run.job)}`, href: `/departments/${encodeURIComponent(run.agent)}` },
          ...(thread ? [text(" · "), { text: thread.label, href: thread.href }] : []),
        ]
      : [text(change.runId ? `${change.runId} (no longer kept)` : "Not part of a run")],
  };
  return {
    id: change.id,
    hue: department === null ? null : hueOf(department),
    undone: change.undoneAt ? `You undid this ${whenLabel(change.undoneAt, timeZone)}.` : null,
    headline: changeHeadline(change, agents),
    loads: loadsWhere(after, agents),
    when: whenLabel(change.at, timeZone),
    who,
    snippet: snippet(after.body),
    blocks:
      reworded && before
        ? [
            { kind: "text", label: "Before", md: reviewText(before.body) },
            { kind: "text", label: "After", md: reviewText(after.body) },
          ]
        : [{ kind: "text", label: changeKind(change) === "saved" ? "What was saved" : "The memory", md: reviewText(after.body) }],
    details: [
      ...stateRows(before, after, agents),
      row("Who", who),
      row("How", VIA_LABELS[change.via]),
      runRow,
      row("When", whenLabel(change.at, timeZone)),
      row("Why", change.reason || "No reason given"),
      row("Recorded as", change.source || "unknown"),
    ],
    undoEffect: undoEffect(change),
  };
}

/** A department definition's fields as the owner reads them, in order: the ones an agent wrote, then how it runs. */
const DEFINITION_TEXT = [
  ["description", "What it does"],
  ["prompt", "Its prompt"],
] as const;
const definitionFacts = (state: DefinitionState): (readonly [string, string])[] => [
  ["Memory namespace", state.namespace],
  ["How it runs", state.mode],
  ["Approval", state.approval],
  ["Routines", state.routines.length ? state.routines.map(routineLabel).join("; ") : "None"],
  ["Model", state.model || "The session's"],
  ["Effort", state.effort || "The session's"],
  ["Tools", state.tools === null ? "All" : state.tools.join(", ") || "None"],
];

/**
 * A change to a department definition as the history shows it, in the same card as a memory change: what it said before
 * and after (only what changed, for an edit), who made it, how and why, and what Undo will do.
 */
export function definitionCardView(change: DefinitionChange, timeZone: string): ChangeCard {
  const { before, after } = change;
  const who =
    change.via === "owner" || change.via === "undo"
      ? "From you"
      : sourceLabel(change.source, change.agent === "employee-0" ? "" : change.agent);
  const blocks: Block[] =
    before && after
      ? DEFINITION_TEXT.flatMap(([key, label]) =>
          before[key] === after[key]
            ? []
            : [
                { kind: "text", label: `${label}, before`, md: reviewText(before[key]) },
                { kind: "text", label: `${label}, after`, md: reviewText(after[key]) },
              ],
        )
      : DEFINITION_TEXT.map(([key, label]) => ({
          kind: "text",
          label: after ? label : `${label} (as it was)`,
          md: reviewText((after ?? before)?.[key] ?? ""),
        }));
  const facts =
    before && after
      ? definitionFacts(before).flatMap(([name, was], i) => {
          const now = definitionFacts(after)[i]?.[1] ?? "";
          return was === now ? [] : [row(name, `${was} → ${now}`)];
        })
      : rows(definitionFacts(after ?? before ?? emptyDefinition));
  return {
    id: change.id,
    hue: hueOf(change.name),
    undone: change.undoneAt ? `You undid this ${whenLabel(change.undoneAt, timeZone)}.` : null,
    headline: definitionHeadline(change),
    loads: `Shapes every run of ${change.name}`,
    when: whenLabel(change.at, timeZone),
    who,
    snippet: snippet((after ?? before)?.description ?? ""),
    blocks,
    details: [
      ...facts,
      row("Who", who),
      row("How", VIA_LABELS[change.via]),
      row("Run", change.runId ?? "Not part of a run"),
      row("When", whenLabel(change.at, timeZone)),
      row("Why", change.reason || "No reason given"),
      row("Recorded as", change.source || "unknown"),
    ],
    undoEffect: definitionUndoEffect(change),
  };
}

const emptyDefinition: DefinitionState = {
  description: "",
  prompt: "",
  namespace: "",
  tools: null,
  mode: "spawned",
  approval: "standard",
  routines: [],
  model: "",
  effort: "",
};

// ---------------------------------------------------------------------------
// Needs you.

/**
 * Inbox kinds that wait on the More page rather than here: memory proposals
 * (left from approve mode, or proposed while it is on) and department
 * definitions. Any other kind needs the owner on the front page.
 */
export const MORE_INBOX_KINDS: readonly InboxKind[] = ["memory", "pin", "update", "forget", "recommendation", "agent"];
export const waitsOnMore = (item: Pick<InboxItem, "kind">) => MORE_INBOX_KINDS.includes(item.kind);

/** The newest queue brief, when it came in during the last day; an older one is stale and shows nothing. */
const freshQueue = (input: FrontPageInput): Brief | null => {
  const queue = input.queue?.ok ? input.queue.value : null;
  return queue && queue.kind === "queue" && inLastDay(queue.createdAt, input.now) ? queue : null;
};

const tierOf = (item: BriefItem): QueueTier => queueTierOf(item);

function runRow(run: Run, timeZone: string): NeedsRow {
  return {
    ...runCard(run, timeZone),
    kind: "run",
    job: jobLabel(run.job),
    holdsUp: `The ${run.agent} department's ${jobLabel(run.job)} is paused until you answer.`,
    since: run.updatedAt,
  };
}

function queueRow(brief: Brief, item: BriefItem, timeZone: string): NeedsRow {
  const tier = tierOf(item);
  const since = item.since ?? brief.createdAt;
  return {
    kind: "queue",
    id: `queue:${brief.id}:${item.key}`,
    title: item.title,
    app: item.app ?? "",
    tier: TIER_LABELS[tier],
    need: item.need ? NEED_LABELS[item.need] : "",
    count: item.count ? String(item.count) : "",
    href: briefItemHref(item.url),
    when: whenLabel(since, timeZone),
    // What it blocks, when the agent said; else the line's own words; else why it needs the owner.
    holdsUp: item.blocks ?? (item.summary ? markdownWords(item.summary) : item.need ? NEED_BLOCKS[item.need] : TIER_BLOCKS[tier]),
    since,
  };
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : `${n} ${many}`);

/** Everything that needs the owner, ranked by the shared rule, and what couldn't be loaded. */
export function needsYouView(input: FrontPageInput): FrontPageView["needsYou"] {
  const problems: string[] = [];
  const rows: NeedsRow[] = [];
  if (input.runs.ok) rows.push(...input.runs.value.filter(isWaitingOnOwner).map((run) => runRow(run, input.timeZone)));
  else problems.push(input.runs.message);
  if (input.inbox.ok) {
    for (const item of input.inbox.value.filter((i) => !waitsOnMore(i)))
      rows.push({
        kind: "item",
        id: item.id,
        card: inboxCard(item, input),
        holdsUp: "Nothing changes until you decide.",
        since: item.createdAt,
      });
    const onMore = input.inbox.value.filter(waitsOnMore);
    if (onMore.length)
      rows.push({
        kind: "proposals",
        id: "proposals",
        title: onMore.length === 1 ? "One proposal waits for your yes or no" : `${onMore.length} proposals wait for your yes or no`,
        href: "/more#inbox",
        holdsUp: "None of it applies until you decide, on the More page.",
        since: onMore.map((i) => i.createdAt).sort()[0] ?? "",
      });
  } else problems.push(input.inbox.message);
  const queue = freshQueue(input);
  const lines = queue ? queue.items.filter(queueNeedsOwner) : [];
  if (queue) rows.push(...lines.map((item) => queueRow(queue, item, input.timeZone)));
  if (input.queue && !input.queue.ok) problems.push(input.queue.message);
  const tiers = new Map(lines.map((item) => [`queue:${queue?.id ?? ""}:${item.key}`, tierOf(item)]));
  const ranked = rankNeeds(rows.map((row) => ({ row, kind: row.kind, id: row.id, since: row.since, tier: tiers.get(row.id) ?? null }))).map(
    (entry) => entry.row,
  );
  return {
    count: ranked.length,
    list: ranked,
    problems,
    note:
      queue && lines.length
        ? `${plural(lines.length, "One line", "lines")} from your agents' queue brief, ${whenLabel(queue.createdAt, input.timeZone)}.`
        : "",
  };
}

// ---------------------------------------------------------------------------
// Done in the last 24 hours.

const FINISHED: readonly Run["status"][] = ["done", "failed"];

function finishedRow(run: Run, timeZone: string): DoneEntry {
  const at = run.finishedAt ?? run.updatedAt;
  return {
    kind: "run",
    id: `run:${run.id}`,
    at,
    when: whenLabel(at, timeZone),
    line: `${run.agent} · ${jobLabel(run.job)}`,
    agent: run.agent,
    hue: hueOf(run.agent),
    status: runStatusLabel(run),
    summary: prose(run.summary),
    thread: threadLink(run.threadUrl),
  };
}

/** A question the owner answered in the last day, while its department hasn't picked the answer up yet. */
function answeredRow(run: Run, timeZone: string): DoneEntry {
  const at = run.decidedAt ?? run.updatedAt;
  return {
    kind: "run",
    id: `run:${run.id}`,
    at,
    when: whenLabel(at, timeZone),
    line: `You answered ${run.agent} · ${jobLabel(run.job)}`,
    agent: run.agent,
    hue: hueOf(run.agent),
    status: { words: run.status === "running" ? `Answered, ${run.agent} is on it` : `Answered, waiting on ${run.agent}`, tone: "running" },
    summary: run.decision ? prose(run.decision) : [],
    thread: threadLink(run.threadUrl),
  };
}

/** What was done in the last day, newest first: runs finished, memory changed, departments changed, briefs and queue lines. */
export function doneView(input: FrontPageInput): FrontPageView["done"] {
  const { now, timeZone } = input;
  const problems: string[] = [];
  const rows: DoneEntry[] = [];
  if (input.recentRuns.ok)
    rows.push(
      ...input.recentRuns.value
        .filter((run) => FINISHED.includes(run.status) && inLastDay(run.finishedAt ?? run.updatedAt, now))
        .map((run) => finishedRow(run, timeZone)),
    );
  else problems.push(input.recentRuns.message);
  // Answered questions leave Needs you at once; they wait here until the department picks the answer up and finishes.
  if (input.answered?.ok)
    rows.push(
      ...input.answered.value
        .filter(
          (run) =>
            (run.status === "needs_decision" || run.status === "running") &&
            run.decidedAt !== null &&
            !isWaitingOnOwner(run) &&
            inLastDay(run.decidedAt, now),
        )
        .map((run) => answeredRow(run, timeZone)),
    );
  else if (input.answered && !input.answered.ok) problems.push(input.answered.message);
  const memory = input.memory;
  if (memory?.changes.ok)
    rows.push(
      ...memory.changes.value.map((change): DoneEntry => {
        const card = changeCardView(change, input.agents, timeZone);
        return { ...card, kind: "change", at: change.at, line: card.headline, persona: change.after.type === "persona" };
      }),
    );
  else if (memory && !memory.changes.ok) problems.push(memory.changes.message);
  const definitions = input.definitions;
  if (definitions?.changes.ok)
    rows.push(
      ...definitions.changes.value
        .filter((change) => inLastDay(change.at, now))
        .map((change): DoneEntry => {
          const card = definitionCardView(change, timeZone);
          return { ...card, kind: "department", at: change.at, line: card.headline, name: change.name };
        }),
    );
  else if (definitions && !definitions.changes.ok) problems.push(definitions.changes.message);
  if (input.briefs.ok)
    rows.push(
      ...input.briefs.value
        // A queue brief is read through its lines under Needs you and Done, not as a brief.
        .filter((brief) => brief.kind !== "queue" && inLastDay(brief.createdAt, now))
        .map((brief): DoneEntry =>
          // A log brief is the gardener's one line of what got done: the line itself, not a brief to read.
          brief.kind === "log"
            ? {
                kind: "log",
                id: `log:${brief.id}`,
                at: brief.createdAt,
                when: whenLabel(brief.createdAt, timeZone),
                line: markdownWords(brief.body),
                agent: brief.agent,
              }
            : {
                kind: "brief",
                id: `brief:${brief.id}`,
                at: brief.createdAt,
                when: whenLabel(brief.createdAt, timeZone),
                line: brief.title,
                kicker: `${BRIEF_KIND_LABELS[brief.kind]} · ${brief.agent}`,
                href: `#brief-${brief.id}`,
              },
        ),
    );
  else problems.push(input.briefs.message);
  const queue = freshQueue(input);
  if (queue)
    for (const item of queue.items.filter(
      (i) => !queueNeedsOwner(i) && DONE_TIERS.includes(tierOf(i)) && inLastDay(i.since ?? queue.createdAt, now),
    ))
      rows.push({
        kind: "queue",
        id: `queue:${queue.id}:${item.key}`,
        at: item.since ?? queue.createdAt,
        when: whenLabel(item.since ?? queue.createdAt, timeZone),
        line: item.count ? `${item.title} (${item.count})` : item.title,
        app: item.app ?? "",
        href: briefItemHref(item.url),
      });
  rows.sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
  return {
    count: countLabel(
      rows.length,
      (memory?.cut ?? false) ||
        (definitions?.cut ?? false) ||
        (input.finishedCut ?? false) ||
        (input.briefsCut ?? false) ||
        (input.answeredCut ?? false),
    ),
    list: rows.map((row) => ({ ...row, label: doneLabel(row), said: doneSaid(row) })),
    problems,
    more: { href: "/history?days=7", label: memory?.cut ? "See every memory change, and look further back" : "Look further back" },
  };
}

// ---------------------------------------------------------------------------
// Briefs.

function briefView(
  brief: Brief,
  input: FrontPageInput,
  jobs: ReadonlyMap<string, Run>,
  chosen: (briefId: string, itemKey: string | null) => Chosen,
): BriefView {
  const run = jobs.get(brief.runId);
  const slot = briefSlot(run?.job ?? "", brief.title) ?? null;
  const reading = briefReading(brief.body, brief.blocks, input.now);
  return {
    id: brief.id,
    slot,
    kicker: `${slot ? SLOT_LABELS[slot] : BRIEF_KIND_LABELS[brief.kind]} · ${brief.agent}`,
    greeting: slot ? SLOT_GREETINGS[slot] : "",
    title: brief.title,
    when: whenLabel(brief.createdAt, input.timeZone),
    minutes: `${reading.minutes} min read`,
    lead: reading.lead,
    sections: reading.sections,
    visuals: reading.visuals,
    thread: run ? threadLink(run.threadUrl) : null,
    chosen: chosen(brief.id, null),
    items: brief.items.map((item) => ({
      key: item.key,
      title: item.title,
      href: briefItemHref(item.url),
      source: item.source?.name ?? "",
      summary: prose(item.summary ?? ""),
      chosen: chosen(brief.id, item.key),
    })),
  };
}

/** The briefs to read: the morning and evening ones first, then any other the agents wrote; queue briefs are read above. */
export function briefsView(input: FrontPageInput): FrontPageView["briefs"] {
  if (!input.briefs.ok) return { note: "", list: input.briefs };
  const jobs = new Map((input.recentRuns.ok ? input.recentRuns.value : []).map((run) => [run.id, run]));
  const chosen = chosenReactions(input.reactions ?? []);
  const views = input.briefs.value
    .filter((brief) => brief.kind !== "queue" && brief.kind !== "log")
    .map((brief) => briefView(brief, input, jobs, chosen));
  const ordered = [...views.filter((v) => v.slot), ...views.filter((v) => !v.slot)];
  return {
    note: input.briefsCut ? `The newest ${views.length} of the last 24 hours; each department's page has the rest.` : "",
    list: { ok: true, value: ordered },
  };
}

// ---------------------------------------------------------------------------
// The page.

/** The way to the More page's parts, with what waits there. */
export function moreLinks(input: FrontPageInput): FrontPageView["more"] {
  const waiting = input.inbox.ok ? input.inbox.value.filter(waitsOnMore).length : 0;
  const views = (input.views ?? []).map((view) => ({
    href: `/views/${encodeURIComponent(view.name)}`,
    label: view.removed ? `${view.title} (removed)` : view.title,
    count: "",
    attention: false,
  }));
  return {
    links: [
      ...views,
      { href: "/more#inbox", label: "Proposals", count: waiting ? String(waiting) : "", attention: waiting > 0 },
      { href: "/more#departments", label: "Departments", count: "", attention: false },
      { href: "/more#this-week", label: "This week and health", count: "", attention: false },
      { href: "/more#memory-log", label: "Memory log", count: "", attention: false },
      { href: "/more#exchanges", label: "Exchanges", count: "", attention: false },
      { href: "/more#connections", label: "Connections", count: "", attention: false },
      { href: "/history", label: "Memory history and setting", count: "", attention: false },
      { href: "/spend", label: "Spend", count: "", attention: false },
    ],
  };
}

/** Everything the owner page shows, from what the server loaded. */
export function frontPageView(input: FrontPageInput): FrontPageView {
  const needsYou = needsYouView(input);
  return {
    masthead: {
      sky: skyOf(input.now, input.timeZone),
      dateline: editionDate(input.now, input.timeZone),
      headline: needsYou.count === 0 && needsYou.problems.length ? "Part of this page couldn't be loaded" : needsHeadline(needsYou.count),
    },
    needsYou,
    done: doneView(input),
    briefs: briefsView(input),
    more: moreLinks(input),
  };
}

/** The words for each section, as the shared screens name them. */
export const SECTION_WORDS = {
  needsYou: ownerSection("needs-you"),
  done: ownerSection("done"),
  briefs: ownerSection("briefs"),
} as const;
