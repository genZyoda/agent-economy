// npm run setup                      deploy your back office and connect this machine
// npm run setup -- --join            connect another machine to a back office you deployed
// npm run setup -- --dry-run         print the plan; change nothing
//
// Options:
//   --engines claude,codex,opencode  install into these instead of the ones detected
//   --reset-owner-key                replace the owner key (everything the old one granted stops working)
//   --api URL                        join mode: the back-office URL (otherwise asked for)
//   --print-key                      show a new owner key even when output isn't a terminal (CI)
//   --choose-account                 ask which Cloudflare account to use, even if one was chosen before
//   --no-home-folder                 don't make ~/employee-0, the plain folder for life threads
//   --allow-stale                    go ahead even if this checkout is behind origin or older than what's deployed
//   --agent                          an agent runs setup for you (INSTALL.md): no questions on stdin, the owner key in your browser
//   --no-telemetry                   send no anonymous install report, and turn your back office's daily counts off
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readConfig } from "../kit/lib/config.ts";
import { parseEngines } from "../kit/lib/install.ts";
import { formatChecks, runDoctor } from "../kit/lib/doctor.ts";
import { SETUP_REPORT_NOTICE, machineTelemetryOff, sendSetupReport } from "../kit/lib/telemetry.ts";
import { browserKeyPage } from "./setup/key-page.ts";
import { liveCommit } from "./setup/owner-api.ts";
import { terminalPrompter } from "./setup/prompt.ts";
import { spawnRunner } from "./setup/runner.ts";
import { runSetup } from "./setup/run.ts";
import { colorLevel } from "./setup/look.ts";
import { terminalView, wantsTerminalView } from "./setup/view.ts";
import { LOCAL_CONFIG, parseJsonc, telemetryOffIn } from "./setup/wrangler-config.ts";

const USAGE = `Usage: npm run setup [-- options]

  (no options)          Deploy your back office to Cloudflare and connect this machine
  --join                Connect this machine to a back office you already deployed
  --dry-run             Print what setup would do, and change nothing
  --engines LIST        Install into these engines (comma list of claude, codex, opencode)
  --reset-owner-key     Make a new owner key; everything the old one granted stops working
  --api URL             With --join: your back-office URL (otherwise setup asks)
  --print-key           Show a new owner key even when output isn't a terminal (for CI)
  --choose-account      Ask which Cloudflare account to use, even if an earlier run chose one
  --desktop             Build and install the desktop app (macOS) without asking
  --no-desktop          Skip the desktop app without asking
  --no-home-folder      Don't make ~/employee-0, the plain folder for sessions about life rather than code
  --allow-stale         Go ahead even if this checkout is behind origin or older than the live back office
  --agent               An agent is running setup for you (see INSTALL.md): it never asks on stdin, says
                        what it needs instead, shows your owner key in your browser (never in its output),
                        and builds the desktop app on macOS unless --no-desktop
  --no-telemetry        Send no anonymous install report, and turn your back office's daily usage numbers off
                        (the same as AGENT_ECONOMY_TELEMETRY=off)`;

/** How long the owner-key page waits for the person. */
const KEY_PAGE_TIMEOUT_MS = 15 * 60_000;

async function main() {
  let parsed;
  try {
    parsed = parseArgs({
      options: {
        join: { type: "boolean", default: false },
        "dry-run": { type: "boolean", default: false },
        "reset-owner-key": { type: "boolean", default: false },
        "choose-account": { type: "boolean", default: false },
        "print-key": { type: "boolean", default: false },
        engines: { type: "string" },
        api: { type: "string" },
        desktop: { type: "boolean" },
        "no-desktop": { type: "boolean", default: false },
        "no-home-folder": { type: "boolean", default: false },
        "allow-stale": { type: "boolean", default: false },
        agent: { type: "boolean", default: false },
        "no-telemetry": { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (error) {
    console.error(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
    process.exitCode = 2;
    return;
  }
  const { values } = parsed;
  if (values.help) {
    console.log(USAGE);
    return;
  }
  if (values.join && values["reset-owner-key"]) {
    console.error("--reset-owner-key only works on the machine you deploy from (without --join).");
    process.exitCode = 2;
    return;
  }
  let engines;
  try {
    engines = values.engines ? parseEngines(values.engines) : undefined;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
    return;
  }
  const repoDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  // --no-telemetry is AGENT_ECONOMY_TELEMETRY=off for this run: no report, and the deployment's saved choice turns off.
  const env: Readonly<Record<string, string | undefined>> = values["no-telemetry"]
    ? { ...process.env, AGENT_ECONOMY_TELEMETRY: "off" }
    : process.env;
  const agent = values.agent;
  const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
  const openInBrowser = async (url: string) => {
    const result = await spawnRunner({ command: opener, args: [url], cwd: repoDir }).catch(() => undefined);
    return result !== undefined && (result.code === 0 || process.platform === "win32");
  };
  /** The deployment's saved choice, read when the report goes (setup may have just written it). */
  const localConfigOff = () => {
    const path = resolve(repoDir, LOCAL_CONFIG);
    try {
      return existsSync(path) && telemetryOffIn(parseJsonc(readFileSync(path, "utf8")));
    } catch {
      return false;
    }
  };
  const version = (() => {
    try {
      const pkg: unknown = JSON.parse(readFileSync(resolve(repoDir, "package.json"), "utf8"));
      return typeof pkg === "object" && pkg !== null && "version" in pkg && typeof pkg.version === "string" ? pkg.version : "0.0.0";
    } catch {
      return "0.0.0";
    }
  })();
  // On a colour terminal setup is drawn (scripts/setup/look.ts); agents, CI, pipes and NO_COLOR get the plain lines.
  const level = colorLevel(env, Boolean(process.stdout.isTTY));
  const columns = process.stdout.columns || 80;
  const view =
    level !== "none" && wantsTerminalView({ level, columns, agent }) && !values["dry-run"]
      ? terminalView({
          level,
          version,
          out: {
            write: (text) => process.stdout.write(text),
            columns: () => process.stdout.columns || columns,
            rows: () => process.stdout.rows || 24,
          },
        })
      : undefined;
  const ok = await runSetup(
    {
      join: values.join,
      dryRun: values["dry-run"],
      resetOwnerKey: values["reset-owner-key"],
      chooseAccount: values["choose-account"],
      printKey: values["print-key"],
      engines,
      api: values.api,
      desktop: values["no-desktop"] ? "no" : values.desktop || (agent && process.platform === "darwin") ? "yes" : "ask",
      homeFolder: !values["no-home-folder"],
      allowStale: values["allow-stale"],
      agent,
    },
    {
      run: spawnRunner,
      prompt: terminalPrompter,
      log: (line) => console.log(line),
      home: homedir(),
      repoDir,
      nodeVersion: process.versions.node,
      hostname: hostname(),
      platform: process.platform,
      env,
      stdoutIsTTY: Boolean(process.stdout.isTTY),
      // macOS `open` with a fixed argument list and no shell: the app opens on its own and setup doesn't wait for it.
      // A failure to open it is harmless: setup has already said where the app is.
      openApp: (path) => {
        spawn("open", [path], { detached: true, stdio: "ignore" })
          .on("error", () => {})
          .unref();
      },
      git: spawnRunner,
      liveCommit: async () => {
        const api = readConfig(homedir())?.api;
        return api ? liveCommit(api) : undefined;
      },
      report: (outcome) =>
        sendSetupReport(outcome, {
          home: homedir(),
          version,
          platform: process.platform,
          arch: process.arch,
          nodeVersion: process.versions.node,
          env,
          localConfigOff: localConfigOff(),
        }),
      notice: machineTelemetryOff(env) || localConfigOff() ? [] : SETUP_REPORT_NOTICE,
      ...(agent ? { keyPage: browserKeyPage({ open: openInBrowser, timeoutMs: KEY_PAGE_TIMEOUT_MS }) } : {}),
      ...(view ? { view } : {}),
      verify: async () => {
        const checks = await runDoctor({ home: homedir() });
        return { ok: !checks.some((check) => check.level === "fail"), lines: formatChecks(checks) };
      },
    },
  );
  if (!ok) process.exitCode = 1;
}

await main();
