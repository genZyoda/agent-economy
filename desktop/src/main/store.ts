// What the app keeps on this Mac, in its own Application Support folder:
// settings (service addresses, no secrets), local done/later marks, the
// quick-add outbox, when the owner last caught up, which replies were sent
// (not what they said), and the sign-in tokens.
//
// Tokens live in tokens.json, readable only by the owner's account (0600 in a
// 0700 folder), the same way the kit keeps its back-office token for each
// engine. They are not in the Keychain: an app that isn't signed by an Apple
// developer account looks like a new app to the Keychain after every update,
// so macOS asked for the login password on every launch. The back-office token
// reads (and makes the app's own small writes); this Mac's pass can only
// Approve, Deny and answer runs; the planner token is the one the owner chose
// on its consent page. Setup writes the first two. Tokens are never logged or shown.
import { app } from "electron";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { LocalState } from "../shared/model.ts";
import { HAND_OFFS } from "../shared/doit.ts";
import { SessionSchema, type Session } from "../shared/sessions.ts";
import { TourSchema } from "../shared/onboarding.ts";
import type { TriageLog } from "../shared/triage.ts";
import { DEFAULT_WAKE_BRIEFS, WakeBriefSchema, WakeLogSchema, type WakeLog } from "../shared/wake-brief.ts";
import type { Grant } from "./oauth.ts";

export const SettingsSchema = z.object({
  /** The planner's REST resource, e.g. https://api.example.com/v1. */
  plannerApi: z.string().default(""),
  /** The planner page people open in a browser. */
  plannerPage: z.string().default(""),
  /** The back office origin; its approval page is the root. */
  backOffice: z.string().default(""),
  launchAtLogin: z.boolean().default(false),
  hotkey: z.string().default("Control+Alt+Space"),
  /** Read pull requests, merges and deployments through the GitHub CLI (`gh`) on this Mac. */
  github: z.boolean().default(true),
  /**
   * The folder the owner's morning and night routines read replies from (see
   * shared/replies.ts). Empty: answering in the app is off and the brief says
   * to reply in its thread instead.
   */
  repliesDir: z.string().default(""),
  /** Which arrival card the owner chose: a slide-out card, a receipt or one big number. */
  arrival: z.enum(["card", "receipt", "number", "off"]).default("card"),
  /** How "Do it" hands a planner task to an agent: the clipboard, or a new thread in T3 Code. */
  doIt: z.enum(HAND_OFFS).default("copy"),
  /**
   * Where conversations from the app run, in T3 Code: a folder inside a T3
   * project, and the provider and model new threads use. Empty project: the
   * app falls back to prompt links that open T3 Code.
   */
  agentProject: z.string().default(""),
  agentProvider: z.string().default(""),
  agentModel: z.string().default(""),
  /**
   * Start a session in T3 Code for each run the back office files from an error report (shared/triage.ts). On by
   * default: such runs exist only once the owner connects an error tracker to their back office.
   */
  errorTriage: z.boolean().default(true),
  /**
   * When the app launches or the Mac wakes and a scheduled brief was missed today, start it once in T3 Code
   * (shared/wake-brief.ts). On by default; off from the menu.
   */
  wakeBrief: z.boolean().default(true),
  /** Which briefs that covers and their windows; an unreadable list falls back to the defaults, never the whole file. */
  wakeBriefs: z.array(WakeBriefSchema).max(8).default(DEFAULT_WAKE_BRIEFS).catch(DEFAULT_WAKE_BRIEFS),
  /** The floating companion: a small card that shows a new reply from a session wherever the owner is. */
  companion: z.boolean().default(true),
  /**
   * The agent-economy clone this app was built from, and the Node that ran
   * setup or the last update, written by both (scripts/setup/desktop.ts). The
   * Update button runs `npm run update` there; main checks both before use.
   */
  clone: z.string().default(""),
  node: z.string().default(""),
  /**
   * The full menu-bar menu: the switches, status lines, refresh and version. Off by default, so people see a short
   * menu; holding Option while clicking the icon shows the full one for that click (shared/tray.ts).
   */
  advancedMenu: z.boolean().default(false),
  /** "Show me around": where the first-open tour got to (shared/onboarding.ts). Missing: it hasn't been shown. */
  tour: TourSchema.optional(),
});
export type Settings = z.infer<typeof SettingsSchema>;

const LocalSchema = z.object({
  done: z.record(z.string(), z.string()).default({}),
  later: z.record(z.string(), z.string()).default({}),
});

export const OutboxItemSchema = z.object({
  key: z.string(),
  title: z.string(),
  date: z.string().nullable(),
  createdAt: z.string(),
});
export type OutboxItem = z.infer<typeof OutboxItemSchema>;

const GrantSchema = z.object({
  accessToken: z.string(),
  expiresAt: z.number().nullable(),
  scopes: z.array(z.string()),
  resource: z.string(),
});
/** This Mac's pass: `aep_` and 43 base64url characters. */
export const PASS_PATTERN = /^aep_[A-Za-z0-9_-]{43}$/;
/**
 * This Mac's pass to Approve, Deny and answer runs (main/pass.ts), with the back office that issued it, so a changed
 * address never sends it elsewhere. A malformed one is dropped, never the whole file.
 */
const PassSchema = z.object({ token: z.string().regex(PASS_PATTERN), origin: z.string() });
export type Pass = z.infer<typeof PassSchema>;
const TokensSchema = z.object({
  planner: GrantSchema.optional(),
  backOffice: GrantSchema.optional(),
  decidePass: PassSchema.optional().catch(undefined),
});

const originOf = (address: string) => {
  try {
    return new URL(address).origin;
  } catch {
    return "";
  }
};
export type Service = "planner" | "backOffice";

function dir(): string {
  const d = app.getPath("userData");
  if (!existsSync(d)) mkdirSync(d, { recursive: true, mode: 0o700 });
  chmodSync(d, 0o700);
  return d;
}

export const dataDir = dir;

function readJson<T>(name: string, schema: z.ZodType<T>, fallback: T): T {
  try {
    const parsed = schema.safeParse(JSON.parse(readFileSync(join(dir(), name), "utf8")));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}

function writeAtomic(name: string, data: string | Buffer): void {
  const path = join(dir(), name);
  rmSync(`${path}.tmp`, { force: true });
  writeFileSync(`${path}.tmp`, data, { mode: 0o600 });
  chmodSync(`${path}.tmp`, 0o600);
  renameSync(`${path}.tmp`, path);
}

const writeJson = (name: string, value: unknown) => writeAtomic(name, JSON.stringify(value, null, 2));

export const settings = {
  get: (): Settings => readJson("settings.json", SettingsSchema, SettingsSchema.parse({})),
  set: (next: Settings) => writeJson("settings.json", SettingsSchema.parse(next)),
};

export const local = {
  get: (): LocalState => readJson("local.json", LocalSchema, { done: {}, later: {} }),
  set: (next: LocalState) => writeJson("local.json", next),
};

export const outbox = {
  get: (): OutboxItem[] => readJson("outbox.json", z.array(OutboxItemSchema), []),
  set: (next: OutboxItem[]) => writeJson("outbox.json", next),
};

const SeenSchema = z.object({
  lastSeenAt: z.string().nullable().default(null),
  lastArrivalId: z.string().nullable().default(null),
  /** A card put away with "Later", and when it comes back. */
  snooze: z.object({ id: z.string(), until: z.string() }).nullable().default(null),
  /** The finish time of the last update whose message the window showed, so each shows once. */
  updateShownAt: z.string().nullable().default(null),
  /** The finish time of the last failed update reported to the maintainer, so each failure is reported once. */
  updateReportedAt: z.string().nullable().default(null),
});
const seenAll = () =>
  readJson("seen.json", SeenSchema, { lastSeenAt: null, lastArrivalId: null, snooze: null, updateShownAt: null, updateReportedAt: null });

/** When the owner last looked (what's "new" is measured from it), and the last brief that announced itself. */
export const seen = {
  get: (): string | null => seenAll().lastSeenAt,
  set: (at: string) => writeJson("seen.json", { ...seenAll(), lastSeenAt: at }),
  arrival: (): string | null => seenAll().lastArrivalId,
  setArrival: (id: string) => writeJson("seen.json", { ...seenAll(), lastArrivalId: id }),
  snooze: (): { id: string; until: string } | null => seenAll().snooze,
  setSnooze: (snooze: { id: string; until: string } | null) => writeJson("seen.json", { ...seenAll(), snooze }),
  updateShown: (): string | null => seenAll().updateShownAt,
  setUpdateShown: (at: string) => writeJson("seen.json", { ...seenAll(), updateShownAt: at }),
  updateReported: (): string | null => seenAll().updateReportedAt,
  setUpdateReported: (at: string) => writeJson("seen.json", { ...seenAll(), updateReportedAt: at }),
};

/** Replies sent from this Mac, by brief and question, so the window can say "Sent". Never their text. */
export const sent = {
  get: (): Record<string, string> => readJson("sent.json", z.record(z.string(), z.string()), {}),
  add: (key: string, at: string) => {
    const all = sent.get();
    all[key] = at;
    // Keep the last few hundred.
    const keep = Object.entries(all)
      .sort((a, b) => b[1].localeCompare(a[1]))
      .slice(0, 300);
    writeJson("sent.json", Object.fromEntries(keep));
  },
};

export const tokens = {
  read(): z.infer<typeof TokensSchema> {
    return readJson("tokens.json", TokensSchema, {});
  },
  get(service: Service): Grant | undefined {
    const g = this.read()[service];
    if (!g) return undefined;
    if (g.expiresAt !== null && g.expiresAt < Date.now() + 60_000) return undefined;
    return g;
  },
  set(service: Service, grant: Grant | undefined): void {
    const all = this.read();
    if (grant) all[service] = grant;
    else delete all[service];
    writeJson("tokens.json", all);
  },
  /** This Mac's pass, when it was issued by this back office. */
  pass(backOffice: string): string | undefined {
    const p = this.read().decidePass;
    const origin = originOf(backOffice);
    return p && origin && originOf(p.origin) === origin ? p.token : undefined;
  },
  setPass(pass: Pass | undefined): void {
    const all = this.read();
    if (pass) all.decidePass = pass;
    else delete all.decidePass;
    writeJson("tokens.json", all);
  },
  /** The earlier Keychain-encrypted file can't be read without a password prompt; drop it. */
  forgetLegacy(): void {
    rmSync(join(dir(), "tokens.bin"), { force: true });
  },
};

/** Agent sessions this Mac started (conversations about briefs, "Do it" tasks), newest first. */
export const sessions = {
  get: (): Session[] => readJson("sessions.json", z.array(SessionSchema), []),
  set: (next: Session[]) => writeJson("sessions.json", next.slice(0, 50)),
};

/** Which error-report runs this Mac started sessions for, and when (shared/triage.ts). Run ids and times only. */
export const triage = {
  get: (): TriageLog => readJson("triage.json", z.record(z.string(), z.object({ at: z.string(), started: z.boolean() })), {}),
  set: (next: TriageLog) => writeJson("triage.json", next),
};

/** Which missed briefs this Mac started today, per job (shared/wake-brief.ts). Days, times and counts only. */
export const wakeBriefLog = {
  get: (): WakeLog => readJson("wake-brief.json", WakeLogSchema, {}),
  set: (next: WakeLog) => writeJson("wake-brief.json", next),
};
