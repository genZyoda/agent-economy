// Setup's one anonymous report: whether `npm run setup` finished, or which
// numbered step stopped it, with the OS, the Node major version and which
// engines it set up. Never error text, paths, names or addresses. The fields
// are the SetupReport schema in worker/src/models/telemetry.ts (the kit has
// no dependencies, so it can't import Zod; tests/telemetry-model.test.ts
// checks this payload against that schema). Off with
// AGENT_ECONOMY_TELEMETRY=off, DO_NOT_TRACK=1, in CI, or when the deployment's
// local config says TELEMETRY "off". It waits at most a few seconds and never
// fails setup.
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { kitPaths } from "./config.ts";

/** Kept equal to TELEMETRY_ENDPOINT in worker/src/models/telemetry.ts (a test checks it). */
export const SETUP_TELEMETRY_ENDPOINT = "https://agent-economy-fleet.nickdecapite.workers.dev/v1/report";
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
  /** 0 when setup finished, else the 1-based step that stopped it. */
  failedStep: number;
  steps: number;
  engines: readonly string[];
}

export interface SetupReportContext {
  home: string;
  version: string;
  platform: string;
  nodeVersion: string;
}

/** The setup report's payload: only numbers, yes/no and fixed words. */
export function setupReport(outcome: SetupOutcome, context: SetupReportContext & { installId: string }) {
  const os = ["darwin", "linux", "win32"].includes(context.platform) ? context.platform : "other";
  const nodeMajor = Number.parseInt(context.nodeVersion.replace(/^v/, ""), 10);
  const version = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(context.version) ? context.version : "0.0.0";
  return {
    schema: 1,
    kind: "setup",
    installId: context.installId,
    version,
    mode: outcome.mode,
    outcome: outcome.failedStep === 0 ? "ok" : "failed",
    failedStep: Math.min(50, Math.max(0, Math.trunc(outcome.failedStep))),
    steps: Math.min(50, Math.max(1, Math.trunc(outcome.steps))),
    os,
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

/** Sends setup's report unless it's turned off; resolves (never rejects) within a few seconds. */
export async function sendSetupReport(
  outcome: SetupOutcome,
  context: SetupReportContext & { env: Readonly<Record<string, string | undefined>>; localConfigOff: boolean },
): Promise<void> {
  if (context.localConfigOff || machineTelemetryOff(context.env)) return;
  try {
    const body = JSON.stringify(setupReport(outcome, { ...context, installId: machineInstallId(context.home) }));
    const response = await fetch(SETUP_TELEMETRY_ENDPOINT, {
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
