// What the card that slides out of the menu bar says when a morning or night
// brief arrives. Cheeky, but every number in it is counted from real data:
// the open questions, the approvals waiting, pull requests ready to merge and
// the runs that finished. It never invents anything about the owner. Pure.
import type { Digest } from "./digest.ts";

export interface ArrivalCounts {
  questions: number;
  approvals: number;
  readyPulls: number;
  finished: number;
}

export interface Arrival {
  digestId: string;
  slot: Digest["slot"];
  kicker: string;
  headline: string;
  sub: string;
  stats: { n: number; label: string }[];
  minutes: number;
  /** The brief's own sections, in order, for the receipt take. */
  sections: string[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A day-stable pick, so the card doesn't change its mind between refreshes. */
function pick<T>(list: readonly T[], seed: string): T {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const v = list[h % list.length];
  if (v === undefined) throw new Error("empty list");
  return v;
}

export function arrivalCopy(d: Digest, c: ArrivalCounts, minutes: number): Arrival {
  const waiting = c.questions + c.approvals;
  const stats = [
    { n: c.questions, label: c.questions === 1 ? "question for you" : "questions for you" },
    { n: c.approvals, label: c.approvals === 1 ? "approval" : "approvals" },
    { n: c.readyPulls, label: c.readyPulls === 1 ? "PR ready to merge" : "PRs ready to merge" },
    { n: c.finished, label: c.finished === 1 ? "run finished" : "runs finished" },
  ].filter((s) => s.n > 0);
  const journal = d.sections.find((s) => s.questions.length)?.questions.length ?? 0;
  const morning = d.slot === "morning";
  const headlines = morning
    ? waiting === 0
      ? ["Good morning. Nothing needs you. Suspicious, but enjoy it.", "Morning. Your agents have no questions. Write that down."]
      : [
          `Rise and shine: ${plural(waiting, "thing")} ${waiting === 1 ? "is" : "are"} waiting on you.`,
          `Good morning. Your agents left you ${plural(waiting, "decision")} and a cup's worth of reading.`,
          `Morning. ${plural(c.questions, "agent")} ${c.questions === 1 ? "is" : "are"} stuck until you say something.`,
        ].filter((h) => !/^Morning\. 0 /.test(h))
    : waiting === 0
      ? ["Lights down. Nothing is waiting on you tonight.", "Night shift report: all quiet. Go to bed."]
      : [
          `Lights down. ${plural(waiting, "thing")} can wait for tomorrow. Your check-in can't.`,
          `Night shift report: ${plural(c.finished, "run")} done, ${plural(waiting, "thing")} still want you.`,
        ];
  return {
    digestId: d.id,
    slot: d.slot,
    kicker: morning ? "Your morning brief is here" : "Your night brief is here",
    headline: pick(headlines, d.id),
    sub: `${minutes} min read${journal ? ` · ${plural(journal, morning ? "journal question" : "check-in question")} at the end` : ""}`,
    stats,
    minutes,
    sections: d.sections.map((s) => s.heading).filter(Boolean),
  };
}

/** Whether a brief should still announce itself: new since the last card, and published in the last three hours. */
export function shouldArrive(d: Digest | undefined, lastArrivalId: string | null, now: Date): d is Digest {
  return !!d && d.id !== lastArrivalId && now.getTime() - Date.parse(d.createdAt) < 3 * 3_600_000;
}

/** "Later" puts the card away for this long; then it comes back once, if the brief is still unread. */
export const SNOOZE_MS = 2 * 3_600_000;
/** A snoozed card doesn't come back for a brief older than this (a night brief the next morning). */
const SNOOZE_MAX_AGE_MS = 12 * 3_600_000;

export interface Snooze {
  id: string;
  until: string;
}

/** The snooze "Later" leaves: none if this card was already the one comeback, so it returns at most once. */
export function snoozeFor(digestId: string, wasComeback: boolean, now: Date): Snooze | null {
  return wasComeback ? null : { id: digestId, until: new Date(now.getTime() + SNOOZE_MS).toISOString() };
}

/** Whether a snoozed card is due back: its time is up, the brief is still the newest, and it isn't stale. */
export function snoozeDue(d: Digest | undefined, snooze: Snooze | null, now: Date): d is Digest {
  return (
    !!d &&
    !!snooze &&
    snooze.id === d.id &&
    now.getTime() >= Date.parse(snooze.until) &&
    now.getTime() - Date.parse(d.createdAt) < SNOOZE_MAX_AGE_MS
  );
}
