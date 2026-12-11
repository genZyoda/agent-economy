// Setup's one anonymous report: whether `npm run setup` finished, or which
// step stopped it and what kind of failure it was (a class from a fixed list),
// with the OS, CPU type, the Node major version, which engines it set up and
// whether an agent or a person ran it. Never error text, paths, names or
// addresses. The fields
// are the SetupReport schema in worker/src/models/telemetry.ts (the kit has
// no dependencies, so it can't import Zod; tests/telemetry-model.test.ts
// checks this payload against that schema). Off with
// AGENT_ECONOMY_TELEMETRY=off, DO_NOT_TRACK=1, in CI, or when the deployment's
// local config says TELEMETRY "off" (setup's --no-telemetry writes that). It
// waits at most a few seconds and never fails setup. AGENT_ECONOMY_TELEMETRY_URL
// points it at another collector (https, or http on this machine).
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { kitPaths } from "./config.ts";

/** Kept equal to TELEMETRY_ENDPOINT in worker/src/models/telemetry.ts (a test checks it). */
export const SETUP_TELEMETRY_ENDPOINT = "https://agent-economy-telemetry.pages.dev/v1/report";
/** Kept equal to SETUP_SCHEMA_VERSION in the Worker's model (a test checks it). */
export const SETUP_SCHEMA = 2;

/** Kept equal to the Worker model's lists of the same names (a test checks them). */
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
const TIMEOUT_MS = 3000;
const OFF_WORDS = new Set(["off", "0", "false", "no", "disabled"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const saysOff = (value: string | undefined) => value !== undefined && OFF_WORDS.has(value.trim().toLowerCase());

/** Whether this machine's environment turns setup's report off. Mirrors machineTelemetryOff in the Worker's model. */
export function machineTelemetryOff(env: Readonly<Record<string, string | undefined>>): boolean {
  if (saysOff(env.AGENT_ECONOMY_TELEMETRY)) return true;
  const dnt = env.DO_NOT_TRACK?.trim();
  if (dnt && !saysOff(dnt)) return true;
  return Boolean(env.CI?.trim());
}

export interface SetupOutcome {
  mode: "deploy" | "join";
  /** Whether it finished. */
  ok: boolean;
  /** The 1-based step that stopped it; 0 when it finished or stopped before its first step. */
  failedStep: number;
  steps: number;
  /** Where it stopped ("none" when it finished). */
  stage: InstallStage;
  /** What kind of failure it was ("none" when it finished). Never the error's text. */
  errorClass: ErrorClass;
  /** An agent following INSTALL.md (`--agent`), or a person at a terminal. */
  via: "agent" | "terminal";
  engines: readonly string[];
}

export interface SetupReportContext {
  home: string;
  version: string;
  platform: string;
  arch: string;
  nodeVersion: string;
}

const pick = <T extends string>(list: readonly T[], value: string, fallback: T): T => list.find((item) => item === value) ?? fallback;

/** The setup report's payload: only numbers, yes/no and fixed words. */
export function setupReport(outcome: SetupOutcome, context: SetupReportContext & { installId: string }) {
  const os = pick(["darwin", "linux", "win32", "other"] as const, context.platform, "other");
  const arch = pick(["arm64", "x64", "other"] as const, context.arch, "other");
  const nodeMajor = Number.parseInt(context.nodeVersion.replace(/^v/, ""), 10);
  const version = /^v?(\d{1,4}\.\d{1,4}\.\d{1,4})/.exec(context.version.trim())?.[1] ?? "0.0.0";
  return {
    schema: SETUP_SCHEMA,
    kind: "setup",
    installId: context.installId,
    version,
    mode: outcome.mode,
    outcome: outcome.ok ? "ok" : "failed",
    failedStep: outcome.ok ? 0 : Math.min(50, Math.max(0, Math.trunc(outcome.failedStep))),
    steps: Math.min(50, Math.max(1, Math.trunc(outcome.steps))),
    stage: outcome.ok ? "none" : pick(INSTALL_STAGES, outcome.stage, "none"),
    errorClass: outcome.ok ? "none" : pick(ERROR_CLASSES, outcome.errorClass, "unknown"),
    via: outcome.via === "agent" ? "agent" : "terminal",
    os,
    arch,
    nodeMajor: Number.isFinite(nodeMajor) ? Math.min(1000, Math.max(0, nodeMajor)) : 0,
    engines: {
      claude: outcome.engines.includes("claude"),
      codex: outcome.engines.includes("codex"),
      opencode: outcome.engines.includes("opencode"),
    },
  };
}

/** This machine's random install id, kept (0600) in the kit's folder; made on first use. */
export function machineInstallId(home: string): string {
  const { dir } = kitPaths(home);
  const path = join(dir, "telemetry-id");
  try {
    const saved = readFileSync(path, "utf8").trim();
    if (UUID.test(saved)) return saved;
  } catch {
    // Not made yet.
  }
  const id = randomUUID();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(path, `${id}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return id;
}

/** Where setup's report goes: AGENT_ECONOMY_TELEMETRY_URL when it is https (or http on this machine), else the default. */
export function setupReportTarget(env: Readonly<Record<string, string | undefined>>): string {
  const own = env.AGENT_ECONOMY_TELEMETRY_URL?.trim();
  if (!own) return SETUP_TELEMETRY_ENDPOINT;
  try {
    const url = new URL(own);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    return url.protocol === "https:" || (url.protocol === "http:" && local) ? url.toString() : SETUP_TELEMETRY_ENDPOINT;
  } catch {
    return SETUP_TELEMETRY_ENDPOINT;
  }
}

/** What setup tells the person before it starts, while the report is on. */
export const SETUP_REPORT_NOTICE = [
  "Anonymous install report (on): when setup ends it sends the agent-economy maintainer whether it finished,",
  "the step and kind of failure that stopped it (a fixed word, never the error text), your OS and CPU type,",
  "Node's major version, which of Claude Code, Codex and OpenCode it set up, the version and a random id.",
  "Never names, emails, paths, keys, account ids or anything you typed. Your back office then sends anonymous",
  "daily counts (docs/privacy.md, Usage numbers), and your agents file scrubbed reports about problems with agent-economy itself,",
  "which become public issues on its GitHub repository (docs/privacy.md, Agent reports). To turn all of it off, run setup with",
  "--no-telemetry (or set AGENT_ECONOMY_TELEMETRY=off) on the machine you deploy from; on a machine you join, that turns",
  "off this machine's report.",
];

/** Sends setup's report unless it's turned off; resolves (never rejects) within a few seconds. */
export async function sendSetupReport(
  outcome: SetupOutcome,
  context: SetupReportContext & { env: Readonly<Record<string, string | undefined>>; localConfigOff: boolean },
): Promise<void> {
  if (context.localConfigOff || machineTelemetryOff(context.env)) return;
  try {
    const body = JSON.stringify(setupReport(outcome, { ...context, installId: machineInstallId(context.home) }));
    const response = await fetch(setupReportTarget(context.env), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await response.body?.cancel();
  } catch {
    // Dropped: setup's outcome never depends on it.
  }
}
