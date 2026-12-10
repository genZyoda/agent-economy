// The owner's screens, shared by the front page (web/, React) and Life
// Journey (desktop/, plain DOM): what each section of the owner page is, in
// what order, with what words; which brief is the morning one and which the
// evening one; how a brief's Markdown splits into its sections; and how the
// rows that need the owner rank. Both clients draw these with their own
// elements; the rules live here once, with tests (tests/screens-model.test.ts and
// desktop/test/briefs.test.ts).
//
// Pure: no I/O, no framework, no DOM.
import { FENCE, FENCE_CLOSE } from "./markdown.ts";
import { QUEUE_TIERS, type QueueNeed, type QueueTier } from "./mirror.ts";

/** The owner page's three sections, in the order they show. */
export const OWNER_SECTIONS = [
  {
    id: "needs-you",
    title: "Needs you",
    dek: "What is stopped until you answer. Each row says what it holds up.",
    empty: "Nothing is waiting on you. When an agent needs a decision, it shows up here.",
  },
  {
    id: "done",
    title: "Done in the last 24 hours",
    dek: "What your agents finished, what changed in memory, and what they published. Open a line for the rest.",
    empty: "Nothing finished in the last 24 hours.",
  },
  {
    id: "briefs",
    title: "Briefs",
    dek: "Your morning and evening briefs, to read.",
    empty: "No brief came in during the last 24 hours. Your morning and evening briefs land here.",
  },
] as const;
export type OwnerSectionId = (typeof OWNER_SECTIONS)[number]["id"];

/** One section's words, by id. */
export function ownerSection(id: OwnerSectionId) {
  const found = OWNER_SECTIONS.find((section) => section.id === id);
  if (!found) throw new Error(`No section ${id}`);
  return found;
}

// ---------------------------------------------------------------------------
// The briefs.

/** The two briefs the owner's routines write each day. */
export type BriefSlot = "morning" | "night";

/** What each brief is called on screen. */
export const SLOT_LABELS: Readonly<Record<BriefSlot, string>> = { morning: "Morning brief", night: "Evening brief" };

/** The greeting at the top of each. */
export const SLOT_GREETINGS: Readonly<Record<BriefSlot, string>> = { morning: "Good morning.", night: "Good evening." };

/** Which brief a published one is: by its run's job, else by its title; undefined when it is neither. */
export function briefSlot(job: string, title: string): BriefSlot | undefined {
  if (/morning-brief/.test(job) || /^morning brief\b/i.test(title)) return "morning";
  if (/night-brief|evening-brief/.test(job) || /^(night brief|evening brief|evening check-in)\b/i.test(title)) return "night";
  return undefined;
}

/** A section heading as an id: lowercase words joined by dashes. */
export const sectionKey = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "section";

/**
 * A brief's Markdown body cut into its "## " sections, as source text. The
 * brief's own "# " title and an italic byline before the first section are
 * left out; text before the first heading is an untitled section. A "## "
 * inside fenced code is not a section: fences open and close as the reader's do.
 */
export function briefSections(body: string): { heading: string; text: string }[] {
  const out: { heading: string; lines: string[] }[] = [];
  let cur: { heading: string; lines: string[] } | undefined;
  let fence: string | undefined;
  for (const raw of body.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.replace(/\s+$/, "");
    if (fence) {
      const close = line.match(FENCE_CLOSE)?.[1];
      if (close && close[0] === fence[0] && close.length >= fence.length) fence = undefined;
    } else if (FENCE.test(line)) {
      fence = line.match(FENCE)?.[1];
    } else {
      const h2 = /^##\s+(.+)$/.exec(line);
      if (h2?.[1]) {
        cur = { heading: h2[1].replace(/\*\*/g, "").trim(), lines: [] };
        out.push(cur);
        continue;
      }
      if (/^#\s/.test(line)) continue;
      if (!cur && (!line.trim() || /^\*[^*].*\*$/.test(line.trim()))) continue;
    }
    if (!cur) {
      cur = { heading: "", lines: [] };
      out.push(cur);
    }
    cur.lines.push(raw);
  }
  return out.map((s) => ({ heading: s.heading, text: s.lines.join("\n") }));
}

/** About how long some text takes to read, at 230 words a minute; at least a minute. */
export const readingMinutes = (words: string) => Math.max(1, Math.round(words.split(/\s+/).filter(Boolean).length / 230));

// ---------------------------------------------------------------------------
// Needs you, and done.

/** The window both sections look back over. */
export const DAY_MS = 86_400_000;

/** Whether a time falls in the last 24 hours before now. */
export function inLastDay(iso: string | null | undefined, nowIso: string): boolean {
  if (!iso) return false;
  const at = Date.parse(iso);
  const now = Date.parse(nowIso);
  return Number.isFinite(at) && at <= now + 60_000 && now - at <= DAY_MS;
}

/** The queue brief's tiers that need the owner, highest first: these are rows under "Needs you". */
export const NEEDS_TIERS: readonly QueueTier[] = ["waiting", "deadline", "blocks", "decision"];

/** The queue brief's lines that report what was done for the owner (a merged pull request, a count): rows under "Done". */
export const DONE_TIERS: readonly QueueTier[] = ["done", "fyi"];

/** A queue line's tier: the one it gives, else a line marked with a need ranks as a decision, and any other as a count. */
export const queueTierOf = (item: { tier?: QueueTier; need?: QueueNeed }): QueueTier => item.tier ?? (item.need ? "decision" : "fyi");

/** Whether a queue line needs the owner: it asks a question only they can answer (`need`), or its tier needs them. */
export const queueNeedsOwner = (item: { tier?: QueueTier; need?: QueueNeed }): boolean =>
  item.need !== undefined || NEEDS_TIERS.includes(queueTierOf(item));

/** The question a queue line marked with `need` asks, as a short tag. */
export const NEED_LABELS: Readonly<Record<QueueNeed, string>> = {
  merge: "Ready to merge",
  money: "Money",
  publish: "Publishing",
};

/** What a line marked with `need` holds up, when it doesn't say. */
export const NEED_BLOCKS: Readonly<Record<QueueNeed, string>> = {
  merge: "It ships once you merge it.",
  money: "Only you decide about money.",
  publish: "Only you decide what goes public.",
};

/** What a queue line holds up, when its line doesn't say: from why it needs the owner. */
export const TIER_BLOCKS: Readonly<Record<QueueTier, string>> = {
  waiting: "Someone is waiting on your reply.",
  deadline: "It has a deadline.",
  blocks: "Other work waits on it.",
  decision: "It needs your decision.",
  fading: "It goes stale if left.",
  housekeeping: "Housekeeping.",
  fyi: "For your information.",
  event: "On today's calendar.",
  done: "Done.",
};

/** A queue line's tier as a short tag. */
export const TIER_LABELS: Readonly<Record<QueueTier, string>> = {
  waiting: "Waiting on you",
  deadline: "Deadline",
  blocks: "Blocks work",
  decision: "Your decision",
  fading: "Going stale",
  housekeeping: "Housekeeping",
  fyi: "Done for you",
  event: "Today",
  done: "Done for you",
};

/** The kinds of row under "Needs you", most pressing first when two rank the same otherwise. */
export const NEEDS_KINDS = ["run", "item", "queue", "proposals"] as const;
export type NeedsKind = (typeof NEEDS_KINDS)[number];

/** What a row needs for ranking. */
export interface Rankable {
  kind: NeedsKind;
  /** For a queue line, its tier. */
  tier?: QueueTier | null;
  /** When it started waiting (ISO), "" when unknown. */
  since: string;
  id: string;
}

/**
 * The ranking rule for "Needs you": an agent stopped on the owner first (its
 * run can't go on), then the other inbox items, then the queue brief's lines
 * by tier, then the pointer to proposals on More; within a kind, the one
 * waiting longest first; ties by id so the order is stable.
 */
export function compareNeeds(a: Rankable, b: Rankable): number {
  const kind = NEEDS_KINDS.indexOf(a.kind) - NEEDS_KINDS.indexOf(b.kind);
  if (kind !== 0) return kind;
  const tier = QUEUE_TIERS.indexOf(a.tier ?? "fyi") - QUEUE_TIERS.indexOf(b.tier ?? "fyi");
  if (tier !== 0) return tier;
  const since = Date.parse(a.since) - Date.parse(b.since);
  if (Number.isFinite(since) && since !== 0) return since;
  return a.id.localeCompare(b.id);
}

export const rankNeeds = <T extends Rankable>(rows: readonly T[]): T[] => [...rows].sort(compareNeeds);

/** The headline over the page: how many things need the owner, in words. */
export function needsHeadline(count: number): string {
  if (count === 0) return "Nothing needs you right now";
  if (count === 1) return "One thing needs you";
  return `${count} things need you`;
}
