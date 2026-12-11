// Anonymous usage numbers: exactly what leaves a copy of the back office, and
// when. On by default; one setting turns it off (see "Usage numbers" in
// docs/privacy.md). Every field is a number, a yes/no, a fixed word from a short list,
// a random install id, a version or a date. Nothing a person wrote or named
// (memory text, department or repository names, paths, addresses, emails,
// tokens) has a field to go in, and the schemas below reject any field they
// don't declare. tests/telemetry-model.test.ts fails if a free-text field is
// ever added.
import { z } from "zod";

/**
 * Where the numbers go: a collector the project's maintainer runs, which keeps them for the fleet view only they can
 * open. A neutral project address, not anyone's personal one. A copy can point elsewhere with the TELEMETRY_URL
 * setting (setup: AGENT_ECONOMY_TELEMETRY_URL), or turn sending off with TELEMETRY=off.
 */
export const TELEMETRY_ENDPOINT = "https://agent-economy-telemetry.pages.dev/v1/report";

/**
 * Bumped whenever a field of the daily report is added, removed or changes meaning; the collector accepts only versions
 * it knows. 2 added `errors`.
 */
export const TELEMETRY_SCHEMA_VERSION = 2;

/**
 * The setup report's own version, bumped when its fields change. 2 added `stage`, `errorClass`, `via` and `arch`; the
 * collector still accepts 1 from older clones.
 */
export const SETUP_SCHEMA_VERSION = 2;

/** The words that turn sending off, in TELEMETRY (the Worker) or AGENT_ECONOMY_TELEMETRY (setup). */
const OFF_WORDS = new Set(["off", "0", "false", "no", "disabled"]);

/** Whether a TELEMETRY-style setting says off. Unset or anything else leaves it on. */
export const saysOff = (value: string | undefined) => value !== undefined && OFF_WORDS.has(value.trim().toLowerCase());

/** The machine-side switches setup honours: its own setting, the common DO_NOT_TRACK convention, and CI runs. */
export function machineTelemetryOff(env: Readonly<Record<string, string | undefined>>): boolean {
  if (saysOff(env.AGENT_ECONOMY_TELEMETRY)) return true;
  const dnt = env.DO_NOT_TRACK?.trim();
  if (dnt && !saysOff(dnt)) return true;
  return Boolean(env.CI?.trim());
}

/** Copies on a developer's own machine (npm run dev, the tests) aren't installs and never send. */
export function isLocalOrigin(origin: string): boolean {
  try {
    const host = new URL(origin).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".localhost");
  } catch {
    return true;
  }
}

/**
 * Where this copy's Worker sends its daily report, or null when it doesn't: TELEMETRY=off, a copy on localhost, or a
 * TELEMETRY_URL that isn't https.
 */
export function telemetryTarget(settings: { TELEMETRY?: string | undefined; TELEMETRY_URL?: string | undefined; ORIGIN: string }) {
  if (saysOff(settings.TELEMETRY) || isLocalOrigin(settings.ORIGIN)) return null;
  const url = settings.TELEMETRY_URL?.trim() || TELEMETRY_ENDPOINT;
  try {
    return new URL(url).protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

const MAX_COUNT = 10_000_000;
const Count = z.number().int().min(0).max(MAX_COUNT);
const Rate = z.number().min(0).max(1).nullable();
const InstallId = z.uuid();
const Version = z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/);
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/**
 * Where a server failure (a 5xx answer) happened, by route class only: the Mirror's REST API, MCP, sign-in (OAuth,
 * consent and the login form), the pages, the kit's hooks, and everything else. Never the path, the message or the
 * error itself.
 */
export const FAILURE_KINDS = ["mirror", "mcp", "oauth", "pages", "hooks", "other"] as const;
export type FailureKind = (typeof FAILURE_KINDS)[number];

const PAGE_PATHS = ["/", "/more", "/history", "/spend", "/memory-mode", "/favicon.ico", "/robots.txt", "/llms.txt"];
const PAGE_PREFIXES = ["/v1/pages/", "/assets/", "/departments/", "/history/", "/spend/"];
const OAUTH_PATHS = ["/authorize", "/login", "/logout"];
const OAUTH_PREFIXES = ["/oauth/", "/.well-known/", "/login/"];

/** The route class a request path belongs to, for counting failures. */
export function failureKind(path: string): FailureKind {
  const under = (prefix: string) => path.startsWith(prefix);
  if (under("/v1/hooks/")) return "hooks";
  if (under("/v1/mirror/")) return "mirror";
  if (path === "/mcp" || under("/mcp/")) return "mcp";
  if (OAUTH_PATHS.includes(path) || OAUTH_PREFIXES.some(under)) return "oauth";
  if (PAGE_PATHS.includes(path) || PAGE_PREFIXES.some(under)) return "pages";
  return "other";
}

/** Whether an answer counts as a server failure: any 5xx, whatever the route. */
export const isServerFailure = (status: number) => status >= 500 && status <= 599;

/** How long counted failures are kept: long enough for a week's report, a little slack, then pruned. */
export const FAILURE_RETENTION_DAYS = 14;

const PerFailureKind = z.strictObject({ mirror: Count, mcp: Count, oauth: Count, pages: Count, hooks: Count, other: Count });
export type PerFailureKind = z.infer<typeof PerFailureKind>;

/** A count per harness. Chat (claude.ai and other connectors) and anything else share "other". */
const PerHarness = z.strictObject({ claudeCode: Count, codex: Count, opencode: Count, other: Count });
export type PerHarness = z.infer<typeof PerHarness>;

/**
 * Sent at most once a day by each copy's Worker, after its first signed-in request of the day. Every number covers
 * the seven days before it was sent.
 */
export const DailyReport = z.strictObject({
  schema: z.literal(TELEMETRY_SCHEMA_VERSION),
  kind: z.literal("daily"),
  installId: InstallId,
  version: Version,
  day: Day,
  memoryMode: z.enum(["approve", "auto"]),
  /** Sessions that started, by harness. */
  sessions: PerHarness,
  /** Of those, sessions that got memory at session start. */
  injectedSessions: PerHarness,
  /** Memory loads at session start, and how many of those went into a session that already had one. */
  injections: Count,
  repeatInjections: Count,
  recalls: Count,
  recallHitRate: Rate,
  misses: Count,
  repeatCorrectionRate: Rate,
  approvalRate: Rate,
  memories: z.strictObject({ total: Count, pinned: Count, created: Count, reinforced: Count, used: Count }),
  inbox: z.strictObject({ pending: Count, approved: Count, rejected: Count }),
  runs: z.strictObject({ total: Count, done: Count, failed: Count, openDecisions: Count }),
  departments: Count,
  routinesOverdue: Count,
  /** Server failures (5xx answers) this copy's Worker returned, by route class. */
  errors: PerFailureKind,
});
export type DailyReport = z.infer<typeof DailyReport>;

export const SETUP_MODES = ["deploy", "join"] as const;
export const OPERATING_SYSTEMS = ["darwin", "linux", "win32", "other"] as const;
export const ARCHES = ["arm64", "x64", "other"] as const;
/** Who ran setup: an agent following INSTALL.md (`--agent`), or a person in a terminal. */
export const SETUP_VIA = ["agent", "terminal"] as const;

/**
 * Where an install stopped, as a fixed name for each part of setup (the step number alone shifts between versions).
 * "preflight" is a stop before the first step (a stale checkout, or a first run with no terminal); "none" when it
 * finished.
 */
export const INSTALL_STAGES = [
  "none",
  "preflight",
  "prerequisites",
  "cloudflare-signin",
  "storage",
  "deploy",
  "owner-key",
  "find-back-office",
  "connect",
  "install-kit",
  "home-folder",
  "seed",
  "desktop",
  "verify",
  "finish",
] as const;
export type InstallStage = (typeof INSTALL_STAGES)[number];

/**
 * What kind of failure stopped an install, decided on the person's machine from the error and the stage. Only the
 * class leaves the machine, never the error's text (it can hold paths, account names and ids). "none" when it
 * finished.
 */
export const ERROR_CLASSES = [
  "none",
  "node-too-old",
  "dependencies",
  "network",
  "cloudflare-signin",
  "cloudflare-permissions",
  "workers-subdomain",
  "migrations",
  "deploy",
  "not-answering",
  "needs-choice",
  "needs-terminal",
  "owner-key-rejected",
  "owner-key-not-entered",
  "owner-key-not-saved",
  "rate-limited",
  "file-conflict",
  "invalid-config",
  "stale-checkout",
  "desktop-build",
  "verify-failed",
  "unknown",
] as const;
export type ErrorClass = (typeof ERROR_CLASSES)[number];

/**
 * Sent by `npm run setup` once per run, when it finishes or stops. The step is a position in setup's own list (step 3
 * of 9) and the stage its fixed name; the error is a class from a fixed list, never its text. The install id is a
 * random one kept in the kit's folder on that machine.
 */
export const SetupReport = z.strictObject({
  schema: z.literal(SETUP_SCHEMA_VERSION),
  kind: z.literal("setup"),
  installId: InstallId,
  version: Version,
  mode: z.enum(SETUP_MODES),
  outcome: z.enum(["ok", "failed"]),
  /** The step that stopped setup (1-based), or 0 when it finished or stopped before its first step. */
  failedStep: z.number().int().min(0).max(50),
  steps: z.number().int().min(1).max(50),
  stage: z.enum(INSTALL_STAGES),
  errorClass: z.enum(ERROR_CLASSES),
  via: z.enum(SETUP_VIA),
  os: z.enum(OPERATING_SYSTEMS),
  arch: z.enum(ARCHES),
  nodeMajor: z.number().int().min(0).max(1000),
  engines: z.strictObject({ claude: z.boolean(), codex: z.boolean(), opencode: z.boolean() }),
});
export type SetupReport = z.infer<typeof SetupReport>;

/** Everything the collector accepts. */
export const Report = z.discriminatedUnion("kind", [DailyReport, SetupReport]);
export type Report = z.infer<typeof Report>;

/** The week's numbers the daily report is built from, as the services read them. */
export interface DailyInput {
  installId: string;
  version: string;
  now: Date;
  memoryMode: "approve" | "auto";
  /** Sessions started and sessions with an injection, per harness name as the kit reports it. */
  harnesses: readonly { harness: string; sessions: number; injectedSessions: number }[];
  injections: number;
  injectedSessionCount: number;
  recalls: number;
  recallHitRate: number | null;
  misses: number;
  repeatCorrectionRate: number | null;
  approvalRate: number | null;
  memories: { total: number; pinned: number; createdThisWeek: number; reinforcedThisWeek: number; usedThisWeek: number };
  inbox: { pending: number; approvedThisWeek: number; rejectedThisWeek: number };
  runs: { total: number; done: number; failed: number };
  openDecisions: number;
  departments: number;
  routinesOverdue: number;
  /** Server failures counted per route class, as the repository read them. */
  failures: readonly { kind: string; count: number }[];
}

/** Most session starts, and most injected sessions, one daily report reads for its week: past this the counts are floors. */
export const SESSION_READ_CAP = 10_000;

/**
 * Sessions started per harness, and of those, how many got memory at session start. Counted here from two plain reads
 * (the week's session starts and the week's injected session ids) rather than joined in the database: a join of the two
 * read every start against every injected session (hundreds of thousands of rows a report), this reads each row once.
 */
export function sessionsPerHarness(
  starts: readonly { harness: string; sessionId: string }[],
  injected: readonly string[],
): { harness: string; sessions: number; injectedSessions: number }[] {
  const got = new Set(injected.filter((id) => id !== ""));
  const byHarness = new Map<string, { sessions: Set<string>; injected: Set<string> }>();
  for (const { harness, sessionId } of starts) {
    const entry = byHarness.get(harness) ?? { sessions: new Set<string>(), injected: new Set<string>() };
    entry.sessions.add(sessionId);
    if (got.has(sessionId)) entry.injected.add(sessionId);
    byHarness.set(harness, entry);
  }
  return [...byHarness].map(([harness, e]) => ({ harness, sessions: e.sessions.size, injectedSessions: e.injected.size }));
}

const HARNESS_KEY: Record<string, keyof PerHarness> = { "claude-code": "claudeCode", codex: "codex", opencode: "opencode" };

function perHarness(rows: DailyInput["harnesses"], pick: (row: DailyInput["harnesses"][number]) => number): PerHarness {
  const out: PerHarness = { claudeCode: 0, codex: 0, opencode: 0, other: 0 };
  for (const row of rows) out[HARNESS_KEY[row.harness] ?? "other"] += Math.max(0, Math.trunc(pick(row)));
  return out;
}

function perFailureKind(rows: DailyInput["failures"]): PerFailureKind {
  const out: PerFailureKind = { mirror: 0, mcp: 0, oauth: 0, pages: 0, hooks: 0, other: 0 };
  for (const row of rows) {
    const kind = FAILURE_KINDS.find((k) => k === row.kind) ?? "other";
    out[kind] = Math.min(MAX_COUNT, out[kind] + Math.max(0, Math.trunc(row.count)));
  }
  return out;
}

/** The major.minor.patch of a version, so a pre-release suffix (1.0.0-beta.2) can't stop the report or carry text. */
export const versionCore = (version: string) => /^v?(\d{1,4}\.\d{1,4}\.\d{1,4})/.exec(version.trim())?.[1] ?? "0.0.0";

const whole = (n: number) => Math.max(0, Math.trunc(n));
const ratio = (n: number | null) => (n === null || !Number.isFinite(n) ? null : Math.min(1, Math.max(0, Math.round(n * 1000) / 1000)));

/** The daily report, checked against its schema: a field it doesn't declare can't get through. */
export function dailyReport(input: DailyInput): DailyReport {
  return DailyReport.parse({
    schema: TELEMETRY_SCHEMA_VERSION,
    kind: "daily",
    installId: input.installId,
    version: versionCore(input.version),
    day: input.now.toISOString().slice(0, 10),
    memoryMode: input.memoryMode,
    sessions: perHarness(input.harnesses, (r) => r.sessions),
    injectedSessions: perHarness(input.harnesses, (r) => r.injectedSessions),
    injections: whole(input.injections),
    repeatInjections: whole(input.injections - input.injectedSessionCount),
    recalls: whole(input.recalls),
    recallHitRate: ratio(input.recallHitRate),
    misses: whole(input.misses),
    repeatCorrectionRate: ratio(input.repeatCorrectionRate),
    approvalRate: ratio(input.approvalRate),
    memories: {
      total: whole(input.memories.total),
      pinned: whole(input.memories.pinned),
      created: whole(input.memories.createdThisWeek),
      reinforced: whole(input.memories.reinforcedThisWeek),
      used: whole(input.memories.usedThisWeek),
    },
    inbox: {
      pending: whole(input.inbox.pending),
      approved: whole(input.inbox.approvedThisWeek),
      rejected: whole(input.inbox.rejectedThisWeek),
    },
    runs: {
      total: whole(input.runs.total),
      done: whole(input.runs.done),
      failed: whole(input.runs.failed),
      openDecisions: whole(input.openDecisions),
    },
    departments: whole(input.departments),
    routinesOverdue: whole(input.routinesOverdue),
    errors: perFailureKind(input.failures),
  });
}
