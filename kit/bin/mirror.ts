#!/usr/bin/env -S node --experimental-strip-types --no-warnings
// The agent-economy kit CLI. Zero dependencies; Node >= 22.13.
//
//   mirror status                  versions, kit token, install state; proves the token works
//   mirror install [--engines claude,codex,opencode] [--dry-run]
//   mirror uninstall [--dry-run]
//   mirror sync                    pull the persona + roster and rewrite managed files
//   mirror remember <namespace> <text…> [--type fact] [--pinned] [--as DEPARTMENT]
//   mirror doctor                  check each step of getting started; changes nothing
//   mirror export [--out DIR]      write your memory, departments and persona as markdown
//   mirror usage [--days 90] [--all] [--dry-run]  send what each engine session used (sync does this hourly)
//   mirror integrations [--dry-run]  send the apps this machine's harnesses are connected to (the hooks do this as you work)
//   mirror pending [--min N]       captured turns waiting for the gardener; exit 2 below N owner turns
//   mirror updates [status|check|on|off]  the once-a-day check for a newer release
//
// The kit token comes from `npm run setup` (or `npm run setup -- --join` on
// another machine). Every command accepts --home DIR (default: your home).
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { MirrorApiError, mirrorRequest, readSpool } from "../lib/api.ts";
import { RECONNECT_HINT, kitPaths, readConfig, readJson, usableConfig, writeOwnerJson } from "../lib/config.ts";
import { formatChecks, runDoctor } from "../lib/doctor.ts";
import { fetchExport, renderExport, writeExport } from "../lib/export.ts";
import { CODEX_TRUST_NOTE, detectEngines, install, parseEngines, readManifest, uninstall } from "../lib/install.ts";
import { isRecord } from "../lib/json.ts";
import { normalizePersona } from "../lib/persona.ts";
import { kitRelease, releasePage } from "../lib/release.ts";
import { availableUpdate, checkForUpdates, readUpdateState, writeUpdateState } from "../lib/updates.ts";
import { syncUsage } from "../lib/usage.ts";
import { syncIntegrations } from "../lib/integrations.ts";

const USAGE = `Usage: mirror <command> [options]

Commands:
  status                               Show versions, the kit token and install state, and test the back office
  install [--engines LIST] [--dry-run] Install hooks, instructions, agents and MCP entries (merges, never clobbers)
  uninstall [--dry-run]                Remove exactly what install added
  sync [--quiet]                       Fetch the persona and roster, rewrite managed blocks and agents
  remember <namespace> <text…>         Save a memory [--type TYPE] [--pinned] [--as DEPARTMENT]
  doctor                               Check Node, the kit token, the back office and each engine's files
  export [--out DIR]                   Write your memory, departments and persona as markdown and JSON
                                       (default: ~/agent-economy-export-DATE)
  integrations [--dry-run]             List the apps this machine's harnesses are connected to and send their names
                                       and statuses (the hooks do this as you work); --dry-run only prints them
  usage [--days N] [--all] [--dry-run] Send each engine session's token totals from its logs (sync does this hourly);
                                       --all resends everything in the window, --dry-run only prints what it found
  pending [--min N]                    Turns waiting for the gardener; exits 2 when fewer than N owner turns wait,
                                       so a schedule can run the gardener only when a batch is due
  updates [status|check|on|off]        The daily check for a newer release (GitHub only; on by default):
                                       show what it found, check now, or turn it and its notice on or off

Options:
  --home DIR    Use DIR instead of your home directory
  --engines     Comma list of claude, codex, opencode (default: the ones installed on this machine)

Connecting a machine (minting its kit token) is done by setup, from your clone:
  npm run setup            on the machine you deploy from
  npm run setup -- --join  on any other machine`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    home: { type: "string" },
    engines: { type: "string" },
    "dry-run": { type: "boolean", default: false },
    quiet: { type: "boolean", default: false },
    type: { type: "string", default: "fact" },
    pinned: { type: "boolean", default: false },
    as: { type: "string" },
    out: { type: "string" },
    days: { type: "string" },
    all: { type: "boolean", default: false },
    min: { type: "string" },
    help: { type: "boolean", short: "h", default: false },
  },
});

const home = values.home ?? homedir();
const [command, ...rest] = positionals;
const log: (line: string) => void = values.quiet ? () => {} : console.log;
const day = 86_400_000;

function requireConfig() {
  const config = usableConfig(home);
  if (config) return config;
  const saved = readConfig(home);
  throw new Error(
    saved
      ? `This machine's kit token expired${Number.isFinite(saved.expiresAt) ? ` on ${new Date(saved.expiresAt).toISOString().slice(0, 10)}` : ""}. ${RECONNECT_HINT}`
      : `This machine has no kit token yet. ${RECONNECT_HINT}`,
  );
}

async function sync() {
  const config = requireConfig();
  const raw = await mirrorRequest(config, "GET", "/persona", { signal: AbortSignal.timeout(15_000) });
  const persona = normalizePersona(raw);
  if (!persona) throw new Error("The back office's persona response was not in the expected shape");
  writeOwnerJson(home, kitPaths(home).persona, persona);
  writeOwnerJson(home, kitPaths(home).lastSync, Date.now());
  const manifest = readManifest(home);
  log(`Persona ${persona.version}: ${persona.agents.length} departments.`);
  if (!manifest.installed) {
    log("The kit is not installed here yet; run `mirror install` to use it.");
    return;
  }
  install({ home, engines: manifest.engines, persona, api: config.api, log });
  // What the engines used since the last sync. Best effort: an older back office without /usage leaves it for later.
  try {
    const result = await syncUsage(config, home);
    if (result.sent) log(`Usage: sent ${result.sent} session totals from ${result.sessions} changed sessions.`);
  } catch (error) {
    log(`Usage: not sent (${error instanceof Error ? error.message : String(error)}). The next sync tries again.`);
  }
  try {
    const result = await syncIntegrations(config, home);
    if (result.sent) log(`Integrations: sent ${result.report.sources.reduce((n, s) => n + s.integrations.length, 0)}.`);
  } catch (error) {
    log(`Integrations: not sent (${error instanceof Error ? error.message : String(error)}). The next sync tries again.`);
  }
}

async function integrations() {
  const dryRun = values["dry-run"];
  const result = await syncIntegrations(dryRun ? undefined : requireConfig(), home, { dryRun, force: !values.quiet });
  for (const s of result.report.sources)
    for (const i of s.integrations)
      log(`${s.source.padEnd(12)} ${i.name.padEnd(28)} ${i.status}${i.kind === "custom" ? " (adapter)" : ""}`);
  if (!result.report.sources.some((s) => s.integrations.length)) log("No integrations found.");
  log(dryRun ? "Dry run: nothing sent." : result.sent ? "Sent to your back office." : "Unchanged since the last send.");
}

async function usage() {
  const days = values.days ? Number(values.days) : undefined;
  if (days !== undefined && (!Number.isInteger(days) || days < 1 || days > 3650))
    throw new Error("--days takes a whole number of days, 1 to 3650.");
  const dryRun = values["dry-run"];
  const result = await syncUsage(dryRun ? undefined : requireConfig(), home, { days, dryRun, all: values.all });
  const byHarness = new Map<string, { sessions: Set<string>; tokens: number }>();
  for (const row of result.rows) {
    const entry = byHarness.get(row.harness) ?? { sessions: new Set<string>(), tokens: 0 };
    entry.sessions.add(row.sessionId);
    entry.tokens += row.inputTokens + row.outputTokens + row.cacheReadTokens + row.cacheWriteTokens;
    byHarness.set(row.harness, entry);
  }
  for (const [harness, entry] of byHarness)
    log(
      `${harness.padEnd(12)} ${String(entry.sessions.size).padStart(6)} sessions  ${entry.tokens.toLocaleString("en-US").padStart(18)} tokens`,
    );
  if (!result.rows.length) log("No new usage since the last send.");
  log(dryRun ? `Dry run: found ${result.rows.length} rows in ${result.sessions} sessions; nothing sent.` : `Sent ${result.sent} rows.`);
}

async function status() {
  const paths = kitPaths(home);
  const config = readConfig(home);
  if (!config) {
    console.log("Kit token:  MISSING. Hooks are idle: this machine is not connected to a back office.");
    console.log(`            ${RECONNECT_HINT}`);
  } else {
    const known = Number.isFinite(config.expiresAt);
    const expired = !known || config.expiresAt <= Date.now() + 60_000;
    console.log(`Back office: ${config.api}`);
    if (expired) {
      console.log(
        `Kit token:  EXPIRED${known ? ` on ${new Date(config.expiresAt).toISOString()}` : " (no readable expiry)"}. Hooks are idle.`,
      );
      console.log(`            ${RECONNECT_HINT}`);
    } else {
      const daysLeft = Math.floor((config.expiresAt - Date.now()) / day);
      console.log(`Kit token:  valid until ${new Date(config.expiresAt).toISOString()} (${daysLeft} days)`);
      if (daysLeft < 30) console.log(`            Expires soon. ${RECONNECT_HINT}`);
      try {
        // A plain read: recall (GET /context) would mark memories used and write to the memory log.
        await mirrorRequest(config, "GET", "/memories?limit=1", { signal: AbortSignal.timeout(10_000) });
        console.log("API check:  ok (GET /v1/mirror/memories)");
      } catch (error) {
        if (error instanceof MirrorApiError && (error.status === 401 || error.status === 403)) {
          console.log(
            "API check:  REJECTED. The back office no longer accepts this token (a newer one replaced it, or the owner key was replaced).",
          );
          console.log(`            ${RECONNECT_HINT}`);
        } else console.log(`API check:  FAILED: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    }
  }
  const manifest = readManifest(home);
  const kitVersion = manifest.installed ? (kitRelease(paths.kit).version ?? "from before version stamps") : "not installed";
  let backOfficeVersion = "unknown";
  if (config) {
    const health: unknown = await fetch(`${config.api}/v1/health`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    })
      .then((response) => (response.ok ? response.json() : undefined))
      .catch(() => undefined);
    if (isRecord(health) && typeof health.version === "string") backOfficeVersion = health.version;
  }
  console.log(`Versions:   kit ${kitVersion}, back office ${backOfficeVersion}`);
  console.log(`Installed:  ${manifest.installed ? manifest.engines.join(", ") || "(no engines)" : "no (run `mirror install`)"}`);
  const persona = normalizePersona(readJson(paths.persona));
  const lastSync = Number(readJson(paths.lastSync));
  console.log(
    `Persona:    ${persona ? persona.version : "starter templates (never synced)"}${lastSync ? `, last sync ${new Date(lastSync).toISOString()}` : ""}`,
  );
  console.log(`Spool:      ${readSpool(home).length} event(s) waiting`);
}

async function updates(action: string) {
  const state = readUpdateState(home);
  const { version, repository } = kitRelease(kitPaths(home).kit);
  switch (action) {
    case "on":
    case "off":
      writeUpdateState(home, { ...state, enabled: action === "on" });
      log(
        action === "on"
          ? "The daily update check is on."
          : "The daily update check and its notice are off. `mirror updates on` turns them back on.",
      );
      return;
    case "check": {
      const result = await checkForUpdates(home, { repository });
      if (result === "off") log("The update check is off (`mirror updates on`, and unset AGENT_ECONOMY_NO_UPDATE_CHECK).");
      else if (result === "failed") {
        log("Couldn't reach GitHub's releases just now (offline or rate-limited). The next session tries again tomorrow.");
        process.exitCode = 1;
      } else if (result === "none") log("No release found (none published yet, or the repository isn't public).");
      break;
    }
    case "status":
      break;
    default:
      throw new Error("Usage: mirror updates [status|check|on|off]");
  }
  const now = readUpdateState(home);
  const update = availableUpdate(home, version);
  log(`Installed:  ${version ?? (readManifest(home).installed ? "from before version stamps" : "not installed here")}`);
  log(
    `Check:      ${now.enabled && process.env.AGENT_ECONOMY_NO_UPDATE_CHECK !== "1" ? "on" : "off"}${now.checkedAt ? `, last ${new Date(now.checkedAt).toISOString()}` : ""}`,
  );
  log(`Latest:     ${now.latest ? now.latest.version : "none known"}`);
  if (update && repository)
    log(
      `${update.latest.version} is out: ${releasePage(repository, update.latest.version)}. Run \`npm run update\` in your agent-economy clone.`,
    );
}

async function main() {
  if (values.help || !command) {
    console.log(USAGE);
    return;
  }
  switch (command) {
    case "status":
      await status();
      return;
    case "install": {
      const engines = values.engines ? parseEngines(values.engines) : detectEngines(home);
      install({ home, engines, dryRun: values["dry-run"], log });
      if (!values["dry-run"]) {
        if (engines.includes("codex")) log(CODEX_TRUST_NOTE);
        if (!usableConfig(home)) log(`No usable kit token yet, so the hooks stay idle. ${RECONNECT_HINT}`);
      }
      return;
    }
    case "uninstall":
      uninstall({ home, dryRun: values["dry-run"], log });
      return;
    case "sync":
      await sync();
      return;
    case "integrations":
      await integrations();
      return;
    case "usage":
      await usage();
      return;
    case "remember": {
      const [namespace, ...words] = rest;
      const body = words.join(" ").trim();
      if (!namespace || !body) throw new Error("Usage: mirror remember <namespace> <text…>");
      const result = await mirrorRequest(requireConfig(), "POST", "/memories", {
        body: { namespace, type: values.type, body, pinned: values.pinned, source: "mirror-cli", ...(values.as ? { as: values.as } : {}) },
        signal: AbortSignal.timeout(15_000),
      });
      const memory = isRecord(result) ? result.memory : undefined;
      const proposal = isRecord(result) ? result.proposal : undefined;
      if (isRecord(proposal)) console.log(`Proposed for ${namespace}; it waits on your approval page.`);
      else console.log(`Remembered in ${namespace}${isRecord(memory) && typeof memory.id === "string" ? ` (${memory.id})` : ""}.`);
      return;
    }
    case "doctor": {
      const checks = await runDoctor({ home });
      for (const line of formatChecks(checks)) console.log(line);
      if (checks.some((check) => check.level === "fail")) process.exitCode = 1;
      return;
    }
    case "export": {
      // Outside any clone by default: an export is personal data and must never land in a Git working tree.
      // `npm run export` runs from the clone, so a relative --out is taken from where you typed it (INIT_CWD).
      const out = values.out
        ? resolve(process.env.INIT_CWD ?? process.cwd(), values.out)
        : join(home, `agent-economy-export-${new Date().toISOString().slice(0, 10)}`);
      const data = await fetchExport(requireConfig());
      const { complete, ...exported } = data;
      // An unsettled read may be missing memories, so nothing is written and the folder stays free for the retry.
      if (!complete)
        throw new Error(
          "Memory kept changing while it was read (an agent is writing), so nothing was written. Try again when your agents are idle.",
        );
      writeExport(out, renderExport(exported));
      console.log(`Exported ${data.memories.length} memories and ${data.persona.agents.length} departments to ${out}`);
      console.log("Start with README.md there. It is your own memory: keep it somewhere private.");
      return;
    }
    case "pending": {
      const min = values.min === undefined ? 1 : Number(values.min);
      if (!Number.isInteger(min) || min < 1) throw new Error("--min takes a whole number of owner turns, 1 or more.");
      const result = await mirrorRequest(requireConfig(), "GET", "/events?limit=1&maxChars=200", { signal: AbortSignal.timeout(15_000) });
      const pending = isRecord(result) && isRecord(result.pending) ? result.pending : undefined;
      const turns = typeof pending?.turns === "number" ? pending.turns : null;
      const ownerTurns = typeof pending?.ownerTurns === "number" ? pending.ownerTurns : null;
      if (turns === null || ownerTurns === null)
        throw new Error("The back office didn't say how many turns wait; update it with `npm run deploy`.");
      const due = ownerTurns >= min;
      log(
        `${ownerTurns} owner turn(s) of ${turns} captured turn(s) wait for the gardener: ${due ? "a batch is due" : `not due (fewer than ${min})`}.`,
      );
      if (!due) process.exitCode = 2;
      return;
    }
    case "updates":
      await updates(rest[0] ?? "status");
      return;
    default:
      throw new Error(`Unknown command "${command}".\n\n${USAGE}`);
  }
}

main().catch((error) => {
  if (!values.quiet) console.error(`mirror: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
