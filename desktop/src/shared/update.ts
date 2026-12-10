// "Update available": what the app shows about a newer agent-economy release,
// worked out from two files the kit and `npm run update` keep in
// ~/.agent-economy (the app never asks GitHub itself):
//
// - updates.json, written by the kit's once-a-day check (kit/lib/updates.ts):
//   whether the check is on, when it last ran, when a failed one tries again,
//   and the newest release it found with its notes.
// - last-update.json, written by `npm run update` (scripts/update/run.ts):
//   whether the last update worked, and its one-line message.
//
// Anything malformed counts as nothing known. Pure code; main reads the files
// and checks the clone, the renderer draws the view.
import { z } from "zod";

export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** Kept well under what a window needs; the kit caps notes at 20,000 characters too. */
const MAX_NOTES = 20_000;

export type Version = readonly [number, number, number];

/** `1.2.3` (or `v1.2.3`), stable releases only; undefined for anything else. */
export function parseVersion(text: string): Version | undefined {
  const match = /^v?(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.exec(text.trim());
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Whether `latest` is newer than `current`; false when either isn't X.Y.Z. */
export function isNewer(latest: string, current: string): boolean {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  if (!a || !b) return false;
  return (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) > 0;
}

const LatestSchema = z.object({
  version: z.string().refine((v) => parseVersion(v) !== undefined),
  notes: z.string().catch(""),
  publishedAt: z.string().catch(""),
});

const UpdatesFileSchema = z.object({
  enabled: z.boolean().catch(true),
  checkedAt: z.number().catch(0),
  /** After a failed check, when the kit tries again (sooner than a day). */
  retryAt: z.number().optional().catch(undefined),
  latest: LatestSchema.optional().catch(undefined),
});
export type UpdatesFile = z.infer<typeof UpdatesFileSchema>;

const LastUpdateSchema = z.object({
  ok: z.boolean(),
  from: z.string().optional(),
  to: z.string().optional(),
  finishedAt: z.string().refine((s) => !Number.isNaN(Date.parse(s))),
  message: z.string().max(4000),
  /** Where a failed update stopped, as `npm run update`'s fixed word; older records have none. */
  step: z
    .string()
    .regex(/^[a-z][a-z-]{0,39}$/)
    .optional()
    .catch(undefined),
});
export type LastUpdate = z.infer<typeof LastUpdateSchema>;

/** updates.json as the kit wrote it, or undefined when it is missing or isn't one. */
export function parseUpdatesFile(raw: unknown): UpdatesFile | undefined {
  const parsed = UpdatesFileSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const { latest } = parsed.data;
  return latest ? { ...parsed.data, latest: { ...latest, notes: latest.notes.slice(0, MAX_NOTES) } } : parsed.data;
}

/** last-update.json as `npm run update` wrote it, or undefined. */
export function parseLastUpdate(raw: unknown): LastUpdate | undefined {
  const parsed = LastUpdateSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Whether the app should start the kit's own check: only when the kit's file
 * says the check is on and its answer is a day old, or a failed check's retry
 * time has come. A missing file means the
 * kit hasn't checked (or was told not to with its environment switch, which a
 * session sets and the app can't see), so the app leaves it to the kit.
 */
export function checkDue(updates: UpdatesFile | undefined, now: number): boolean {
  if (!updates) return false;
  return updates.enabled && now >= (updates.retryAt ?? updates.checkedAt + CHECK_INTERVAL_MS);
}

/** The kit's first retry after a failed check; the app starts the kit's check at most this often. */
export const RETRY_MS = 60 * 60 * 1000;

/**
 * Whether the app should start the kit's check now: when it is due by the kit's
 * file and the app hasn't started one in the last hour (`startedAt`, epoch ms),
 * so a check that is slow to write its answer isn't started twice.
 */
export function kitCheckDue(updates: UpdatesFile | undefined, now: number, startedAt: number): boolean {
  return now - startedAt >= RETRY_MS && checkDue(updates, now);
}

/** The newer release the kit's check found, when the check is on and it is newer than this app. */
export function availableRelease(updates: UpdatesFile | undefined, appVersion: string) {
  const latest = updates?.enabled ? updates.latest : undefined;
  return latest && isNewer(latest.version, appVersion) ? latest : undefined;
}

/** Whether a last-update record is one the owner hasn't been shown yet. */
export function unseenResult(last: LastUpdate | undefined, shownAt: string | null): boolean {
  return !!last && (!shownAt || Date.parse(last.finishedAt) > Date.parse(shownAt));
}

/** Stops that are the owner's own choice or state, not a fault in agent-economy: never reported. */
const NOT_A_FAULT: ReadonlySet<string> = new Set(["confirm", "local-changes"]);
const VERSION_TEXT = /^v?\d{1,4}\.\d{1,4}\.\d{1,4}$/;

/** The report the app files about a failed update (the back office scrubs it before it leaves). */
export interface UpdateFailureReport {
  kind: "bug";
  area: "update";
  source: "app";
  title: string;
  body: string;
}

/**
 * The one report about an update that stopped, or undefined: only a failure with a named step that is a fault (not
 * the owner declining, or their own local changes), and only one that finished after the last failure reported.
 */
export function updateFailureReport(last: LastUpdate | undefined, reportedAt: string | null): UpdateFailureReport | undefined {
  if (!last || last.ok || !last.step || NOT_A_FAULT.has(last.step)) return undefined;
  if (reportedAt && Date.parse(last.finishedAt) <= Date.parse(reportedAt)) return undefined;
  const version = (v: string | undefined) => (v && VERSION_TEXT.test(v.trim()) ? v.trim() : "unknown");
  return {
    kind: "bug",
    area: "update",
    source: "app",
    title: `Update stopped at ${last.step}`,
    body: [
      `\`npm run update\` stopped at the \`${last.step}\` step, updating from ${version(last.from)} to ${version(last.to)}.`,
      "",
      "What it said:",
      "",
      last.message,
    ].join("\n"),
  };
}

export interface UpdateView {
  /** The newer release, when there is one. */
  available?: { version: string; current: string; notes: string; publishedAt: string };
  /** Whether the Update button can run here (the settings name a usable clone and Node). */
  canRun: boolean;
  /** The version an update started from this app is moving to, while it runs. */
  running?: string;
  /** What the last update said, shown once. */
  result?: { ok: boolean; message: string };
  /** The log of an update started from this app, to show in Finder. */
  log?: string;
}

export interface UpdateInputs {
  updates: UpdatesFile | undefined;
  appVersion: string;
  /** The clone and Node in the settings passed main's checks. */
  runnable: boolean;
  running?: string | undefined;
  result?: LastUpdate | undefined;
  log?: string | undefined;
}

/** What the window and the tray show about updates. */
export function updateView(i: UpdateInputs): UpdateView {
  const latest = availableRelease(i.updates, i.appVersion);
  return {
    ...(latest
      ? { available: { version: latest.version, current: i.appVersion, notes: latest.notes, publishedAt: latest.publishedAt } }
      : {}),
    canRun: i.runnable,
    ...(i.running ? { running: i.running } : {}),
    ...(i.result && !i.running ? { result: { ok: i.result.ok, message: i.result.message } } : {}),
    ...(i.log && (i.running || (i.result && !i.result.ok)) ? { log: i.log } : {}),
  };
}

/** What the confirm dialog in main says before anything runs. */
export function confirmUpdateText(version: string, current: string): { message: string; detail: string } {
  return {
    message: `Update agent-economy to ${version}?`,
    detail: [
      `You have ${current}. This runs \`npm run update\` in your agent-economy clone, which:`,
      "• moves the clone to the release (never over your own changes),",
      "• applies its database migrations and redeploys your back office, if this Mac is the one that deploys it,",
      "• reinstalls the kit for your agents,",
      "• rebuilds Life Journey, which quits and reopens on its own.",
      "",
      "It takes a few minutes. What it does goes to a log you can open from the window.",
    ].join("\n"),
  };
}

/** The tray's line for an available update. */
export const trayUpdateLabel = (v: UpdateView): string | undefined =>
  v.running ? `Updating to ${v.running}…` : v.available ? `Update available: ${v.available.version}…` : undefined;
