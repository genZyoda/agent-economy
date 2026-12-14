// The queue's data model, shared by the main process, the renderer and the
// tests. Everything here is plain data: no Electron, no network.
import type { DecisionBrief } from "./briefs.ts";
import type { CatchUpData } from "./catchup.ts";
import type { Digest } from "./digest.ts";

/**
 * The app an item comes from, as a short slug. Each one is a folder in the
 * rail. "agents" is the back office itself; "planner" is the optional items
 * API connector; anything else (gmail, x, calendar, slack…) arrives through
 * a queue brief that the owner's own agents write.
 */
export type SourceId = string;
export const AGENTS = "agents";
export const PLANNER = "planner";
export const SOURCE_SLUG = /^[a-z][a-z0-9-]{0,31}$/;

/**
 * Product's ranking rule, highest first:
 * 1 someone is stopped on you, 2 a deadline within 48 hours, 3 it blocks your
 * own work, 4 agent decisions, 5 fresh but fading, 6 housekeeping.
 */
export const TIERS = [1, 2, 3, 4, 5, 6] as const;
export type Tier = (typeof TIERS)[number];

export const TIER_NAMES: Record<Tier, string> = {
  1: "Someone is stopped on you",
  2: "Deadline within 48 hours",
  3: "Blocks your own work",
  4: "Agent decision",
  5: "Fresh, fades soon",
  6: "Housekeeping",
};

/**
 * Whether an item counts toward zero. FYI, finished work and reading never
 * count, so zero is reachable.
 */
export type Group = "needs-you" | "fyi";

export type Effort = "quick" | "medium" | "long";

export interface QueueItem {
  /** Stable across refreshes: `${source}:${id in that source}`. */
  id: string;
  source: SourceId;
  group: Group;
  tier: Tier;
  title: string;
  /** Why it ranks where it does, in a few words. */
  why: string;
  detail: string;
  /** The department that raised it, for agent items. */
  by?: string;
  /** Where the main action goes. Always http(s). */
  url?: string;
  actionLabel: string;
  /** When it started waiting on the owner (ISO). Older ranks first within a tier. */
  since: string;
  effort?: Effort;
  /** A planner item the app may complete when it holds write access. */
  planner?: { id: string; version: number };
  /** Agent items: answered or decided only when the owner presses Send answer, Approve or Deny, through the approval page's own session. */
  approvalOnly?: boolean;
  /** Overdue routines this item bundles; each can be started by pasting its prompt into an agent session. */
  routines?: { agent: string; routine: string; label: string }[];
  /** Everything the detail pane needs to decide without opening anything else. */
  brief?: DecisionBrief;
}

/** One block on today's day strip and calendar. */
export interface DayEvent {
  id: string;
  /** HH:MM, 24-hour, in the owner's day. */
  time: string;
  minutes: number;
  title: string;
  source: SourceId;
  url?: string;
}

/** Handled-for-you numbers. None of them count toward zero. */
export interface Tallies {
  jobsDone: number;
  toRead: number;
  /** FYI lines from the queue brief, e.g. 21 · Emails filed. */
  fyi: { source: SourceId; title: string; count: number }[];
}

export type SourceState = "ok" | "signed-out" | "unavailable" | "error";

export interface SourceStatus {
  state: SourceState;
  /** Short, shown to the owner. Never a token or response body. */
  message?: string;
}

export interface IntegrationStatus extends SourceStatus {
  /** What the harness calls it, e.g. Gmail. */
  name: string;
  /** mcp: an MCP server or connector; custom: a source an adapter provides. */
  kind: "mcp" | "custom";
  /** Its own icon as a checked data URI (src/shared/icons.ts), when one was found. */
  icon?: string;
}

/** An integration the owner removed: hidden from the rail and the briefs until restored. */
export interface HiddenIntegration {
  id: SourceId;
  name: string;
  icon?: string;
}

/** What the sources returned, before local done/later state is applied. */
export interface Snapshot {
  /** The owner's calendar day, YYYY-MM-DD. */
  day: string;
  asOf: string;
  /**
   * When the oldest answer shown was read: a source served from the last refresh's answers (the planner or GitHub
   * between their reads) counts from when it was read, so "seen" never moves past what was actually looked at.
   * Missing means every source was read at `asOf`.
   */
  readAsOf?: string;
  items: QueueItem[];
  events: DayEvent[];
  tallies: Tallies;
  status: {
    backOffice: SourceStatus;
    /** The newest queue brief from the owner's agents, which feeds the app folders. */
    queueBrief: SourceStatus;
    /** Optional connectors the owner set up on this Mac, by source id. */
    connectors: Record<SourceId, SourceStatus>;
    /**
     * The integrations the owner's harnesses are connected to (MCP servers and connectors, and adapters such as X
     * through T3 Code's Grok), as the kit reported them to the back office, by folder slug. The briefs fill their folders.
     */
    integrations?: Record<SourceId, IntegrationStatus>;
    /** The integrations the owner removed, for the Hidden list where they can be restored. */
    hiddenIntegrations?: HiddenIntegration[];
  };
  /** Every source with something to show or set up, for the rail. */
  sources: SourceId[];
  approvalPageUrl?: string;
  plannerUrl?: string;
  /** What happened lately, for "Since you last looked". */
  catchUp: CatchUpData;
  /** The morning and night briefs, newest first (today's and the days before). */
  digests: Digest[];
}

/** What the owner did on this Mac. Kept locally, never sent anywhere. */
export interface LocalState {
  /** Item id -> the day it was marked done. */
  done: Record<string, string>;
  /** Item id -> ISO time it comes back. */
  later: Record<string, string>;
}

/** The ranked view the window and tray draw. */
export interface QueueView {
  snapshot: Snapshot;
  /** Open items, ranked. Includes FYI items after the counted ones. */
  ranked: QueueItem[];
  /** Items that count toward zero and are still open. */
  count: number;
  /** Counted items handled today on this Mac. */
  clearedToday: number;
  countBySource: Record<SourceId, number>;
}
