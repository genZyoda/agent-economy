// A missed brief, started when the Mac wakes. The owner's morning and night
// briefs run on a schedule in their agent app; when the Mac is asleep at that
// time the run is simply missed. So when the app launches, or the Mac wakes or
// unlocks, and a brief's window is open (after its time, before it goes stale)
// and the back office has no run of that job today, the app starts it once,
// in a session in the owner's agent app. Nothing runs a model, and nothing
// polls anything but the back office the app already reads, until then. At
// most once per brief per day (a failed start is retried a few times), and the
// routine checks again itself, so a late scheduled run and a wake can't both
// write a brief. The owner turns it off in the menu. Pure, tested.

import { z } from "zod";
import type { MissedRun } from "./catchup.ts";
import { dayOf, minutesOf } from "./dates.ts";

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const JOB = /^[a-z][a-z0-9-]{0,59}$/;

/** One scheduled brief: its back-office job, the scheduled task's title, and its window in local time. */
export const WakeBriefSchema = z
  .object({
    job: z.string().regex(JOB),
    title: z
      .string()
      .min(1)
      .max(80)
      .regex(/^[^"\n\r]+$/),
    /** When it is scheduled ("HH:MM", this Mac's time). */
    at: z.string().regex(TIME),
    /** After this it is too late to be worth starting ("HH:MM", same day). */
    until: z.string().regex(TIME),
  })
  .refine((b) => minutesOf(b.until) > minutesOf(b.at), { message: "until must be later than at" });
export type WakeBrief = z.infer<typeof WakeBriefSchema>;

/** The briefs the kit's routines and the owner's schedule use, by default. */
export const DEFAULT_WAKE_BRIEFS: WakeBrief[] = [
  { job: "morning-brief", title: "Morning brief", at: "08:00", until: "14:00" },
  { job: "night-brief", title: "Night brief", at: "19:30", until: "23:59" },
];

/** Minutes after the scheduled time before a wake counts: the scheduled run files its run first when the Mac is awake. */
export const WAKE_GRACE_MIN = 10;
/** A start that failed (the agent app closed, say) is tried again after this long, at most this many times a day. */
export const WAKE_RETRY_MS = 10 * 60_000;
export const WAKE_TRIES_PER_DAY = 3;

/** Statuses that mean today's run happened or is happening: anything but failed. */
const RAN = new Set<MissedRun["status"]>(["running", "done", "needs_decision"]);

/** What the app remembers per job: the day it last tried, how often, and whether a session started. */
export interface WakeAttempt {
  day: string;
  at: string;
  tries: number;
  started: boolean;
}
export type WakeLog = Record<string, WakeAttempt>;

export const WakeLogSchema: z.ZodType<WakeLog> = z.record(
  z.string(),
  z.object({ day: z.string(), at: z.string(), tries: z.number().int().min(0), started: z.boolean() }),
);

/** Whether a run of this job started today (this Mac's day) and didn't fail. */
export function ranToday(job: string, runs: readonly MissedRun[], now: Date): boolean {
  const today = dayOf(now);
  return runs.some((r) => r.job === job && RAN.has(r.status) && dayOf(new Date(r.startedAt)) === today);
}

/** Whether the brief's window is open now: from its time plus the grace until its end, this Mac's time. */
export function windowOpen(b: WakeBrief, now: Date): boolean {
  const m = now.getHours() * 60 + now.getMinutes();
  return m >= minutesOf(b.at) + WAKE_GRACE_MIN && m < minutesOf(b.until);
}

/**
 * The briefs to start now. `runs` must be the back office's runs as of a
 * refresh that answered (never an empty list from one that failed), reaching
 * back past this morning.
 */
export function wakeBriefsDue(briefs: readonly WakeBrief[], runs: readonly MissedRun[], log: Readonly<WakeLog>, now: Date): WakeBrief[] {
  const today = dayOf(now);
  return briefs.filter((b) => {
    if (!windowOpen(b, now) || ranToday(b.job, runs, now)) return false;
    const tried = log[b.job];
    if (!tried || tried.day !== today) return true;
    if (tried.started || tried.tries >= WAKE_TRIES_PER_DAY) return false;
    return now.getTime() - Date.parse(tried.at) >= WAKE_RETRY_MS;
  });
}

/** The log with this attempt recorded: one entry per job, for today. */
export function logWakeBrief(log: Readonly<WakeLog>, job: string, started: boolean, now: Date): WakeLog {
  const today = dayOf(now);
  const prev = log[job];
  const tries = prev && prev.day === today ? prev.tries + 1 : 1;
  return { ...log, [job]: { day: today, at: now.toISOString(), tries, started } };
}

/**
 * Whether a failed start certainly started nothing: T3 Code wasn't running or
 * isn't installed. Any other failure (a timeout, an odd reply) may have come
 * after the thread was made, so it counts as started and is never retried:
 * one missed brief is better than two.
 */
export function nothingStarted(message: string): boolean {
  return /T3 Code isn't running|t3 command isn't installed/.test(message);
}

/** What the app says while it starts one: "Starting your morning brief…". */
export function startingLine(b: WakeBrief): string {
  return `Starting your ${b.title.charAt(0).toLowerCase()}${b.title.slice(1)}…`;
}

/**
 * The opening message of the session that starts the brief, written here from
 * the brief's settings alone. It starts the scheduled task itself, so the
 * brief's prompt has one home and the brief lands where it always does.
 */
export function wakeBriefOpening(b: WakeBrief, now: Date): string {
  const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  return [
    `My Mac was asleep at ${b.at}, so my scheduled "${b.title}" didn't run today (${dayOf(now)}). It's ${time} now and I've just opened my laptop.`,
    "",
    `Start that scheduled task now, the same task that runs on the schedule, so the brief runs with its own prompt and posts where it always does. In T3 Code, list_scheduled_tasks finds the task by its title and run_scheduled_task_now starts it in its own thread.`,
    `Before you start it, check my back office (list_runs, job ${b.job}): if a ${b.job} run started today and is running, done or waiting on me, it already ran, so don't start it again.`,
    "Don't write the brief yourself here. End with one line saying whether you started it.",
  ].join("\n");
}
