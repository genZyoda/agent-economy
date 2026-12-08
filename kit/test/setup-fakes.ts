// Fakes for testing `npm run setup` in-process: a command runner that plays
// wrangler and npm, a fake back office with the owner endpoints, a scripted
// prompter, and a throwaway repository with worker/wrangler.jsonc.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { Prompter } from "../../scripts/setup/prompt.ts";
import type { Command, CommandResult, CommandRunner } from "../../scripts/setup/runner.ts";
import type { SetupDeps, SetupOptions } from "../../scripts/setup/run.ts";
import { fakeApi, tempHome } from "./helpers.ts";

export const TEMPLATE = `// The Worker's configuration (checked in, with placeholder ids).
{
  "$schema": "../node_modules/wrangler/config-schema.json",
  "name": "agent-economy",
  "main": "src/index.ts", // the entry point
  "compatibility_date": "2026-11-01",
  /* bindings */
  "d1_databases": [
    { "binding": "DB", "database_name": "agent-economy", "database_id": "00000000-0000-0000-0000-000000000000", "migrations_dir": "migrations" },
  ],
  "kv_namespaces": [{ "binding": "OAUTH_KV", "id": "00000000000000000000000000000000" }],
  "vars": { "NOTE": "a // inside a string stays, and so does ,}" },
}
`;

/** A throwaway clone: worker/wrangler.jsonc, and wrangler already installed unless `withNodeModules` is false. */
export function tempRepo(
  t: TestContext,
  { withNodeModules = true, template = TEMPLATE }: { withNodeModules?: boolean; template?: string | null } = {},
) {
  const repo = mkdtempSync(join(tmpdir(), "agent-economy-repo-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  mkdirSync(join(repo, "worker"), { recursive: true });
  if (template !== null) writeFileSync(join(repo, "worker", "wrangler.jsonc"), template);
  if (withNodeModules) {
    mkdirSync(join(repo, "node_modules", ".bin"), { recursive: true });
    writeFileSync(join(repo, "node_modules", ".bin", "wrangler"), "");
  }
  return repo;
}

/** What the fake Cloudflare account holds; persists across setup runs in one test. */
export interface Cloud {
  loggedIn: boolean;
  accounts: Array<{ id: string; name: string }>;
  databases: Array<{ name: string; uuid: string }>;
  namespaces: Array<{ title: string; id: string }>;
  secrets: Map<string, string>;
  deployed: number;
  workerUrl: string;
  /** Make the command whose args start with this fail. */
  failOn?: string;
}

export interface FakeRunner {
  run: CommandRunner;
  calls: Command[];
  cloud: Cloud;
  /** The calls as "command arg arg…" strings. */
  lines: () => string[];
}

const ok = (stdout = ""): CommandResult => ({ code: 0, stdout, stderr: "" });

export function fakeRunner(cloud: Cloud): FakeRunner {
  const calls: Command[] = [];
  const run: CommandRunner = async (command) => {
    calls.push(command);
    const line = [command.command, ...command.args].join(" ");
    if (cloud.failOn && line.includes(cloud.failOn)) return { code: 1, stdout: "", stderr: `✘ [ERROR] ${cloud.failOn} broke` };
    if (command.command === "npm") return ok("added 300 packages");
    if (command.command === "open" || command.command === "xdg-open") return ok();
    if (command.command !== "npx" || command.args[0] !== "wrangler") return { code: 127, stdout: "", stderr: `unknown command ${line}` };
    const args = command.args.slice(1);
    const sub = args.slice(0, 3).join(" ");
    if (args[0] === "whoami")
      return cloud.loggedIn
        ? ok(JSON.stringify({ loggedIn: true, email: "owner@example.com", accounts: cloud.accounts }))
        : { code: 1, stdout: '{"loggedIn":false}', stderr: "" };
    if (args[0] === "login") {
      cloud.loggedIn = true;
      return ok();
    }
    if (sub.startsWith("d1 list"))
      return ok(`[warn] banner text\n${JSON.stringify(cloud.databases.map((db) => ({ ...db, created_at: "x" })))}`);
    if (sub.startsWith("d1 create")) {
      cloud.databases.push({ name: args[2] ?? "", uuid: "d1-uuid-1234" });
      return ok("✅ Successfully created DB");
    }
    if (sub.startsWith("d1 migrations apply")) return ok("Migrations applied");
    if (sub === "kv namespace list") return ok(JSON.stringify(cloud.namespaces));
    if (sub === "kv namespace create") {
      cloud.namespaces.push({ title: args[3] ?? "", id: "kv-id-5678" });
      return ok("Success!");
    }
    if (args[0] === "deploy") {
      cloud.deployed++;
      const output = command.env?.WRANGLER_OUTPUT_FILE_PATH;
      if (output) writeFileSync(output, JSON.stringify({ type: "deploy", version: 1, targets: [cloud.workerUrl] }) + "\n");
      return ok(`Uploaded agent-economy\nDeployed agent-economy triggers\n  ${cloud.workerUrl}`);
    }
    if (sub === "secret list --format") return ok(JSON.stringify([...cloud.secrets.keys()].map((name) => ({ name, type: "secret_text" }))));
    if (sub.startsWith("secret put")) {
      cloud.secrets.set(args[2] ?? "", (command.input ?? "").trim());
      return ok("✨ Success! Uploaded secret");
    }
    return { code: 1, stdout: "", stderr: `fake wrangler: unexpected ${line}` };
  };
  return { run, calls, cloud, lines: () => calls.map((c) => [c.command, ...c.args].join(" ")) };
}

export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** A fake back office with health and the owner endpoints, checking the owner key against the fake cloud's secret. */
export async function fakeBackOffice(
  t: TestContext,
  cloud: () => Cloud | undefined,
  {
    ownerKeyHash,
    settling = 0,
    settlingStatus = 503,
  }: {
    ownerKeyHash?: () => string | undefined;
    /** How many kit-token requests answer "not set up yet" first, like a secret that hasn't reached the Worker. */
    settling?: number;
    /** What those early requests answer: 503 (key not set yet) or 404 (the address still serves the previous version). */
    settlingStatus?: 503 | 404;
  } = {},
) {
  let minted = 0;
  let unsettled = settling;
  let seeded = false;
  /** Each kit token with the owner-key hash it was minted under: a new key ends the old tokens, as on the Worker. */
  const tokens = new Map<string, string | undefined>();
  let passesMinted = 0;
  const passes = new Map<string, string | undefined>();
  const expected = () => ownerKeyHash?.() ?? cloud()?.secrets.get("OWNER_KEY_HASH");
  const authorized = (header: unknown) => {
    const match = typeof header === "string" ? /^Owner (\S+)$/.exec(header) : null;
    return Boolean(match?.[1] && sha256(match[1]) === expected());
  };
  const denied = { status: 401, json: { error: { code: "unauthorized", message: "Owner key required" } } };
  const api = await fakeApi(t, {
    "GET /v1/health": () => ({ json: { ok: true, name: "agent-economy", version: "0.1.0" } }),
    "POST /v1/owner/kit-token": (request) => {
      if (unsettled > 0) {
        unsettled--;
        return settlingStatus === 404
          ? { status: 404, json: { error: { code: "not_found", message: "Not found." } } }
          : { status: 503, json: { error: { code: "unavailable", message: "The owner key is not set up yet. Run npm run setup." } } };
      }
      if (!authorized(request.headers.authorization)) return denied;
      minted++;
      tokens.set(`kit-token-${minted}`, expected());
      return {
        json: {
          accessToken: `kit-token-${minted}`,
          expiresAt: new Date(Date.now() + 365 * 86400_000).toISOString(),
          scopes: ["mirror:read", "mirror:write"],
        },
      };
    },
    // The desktop app's pass, as the Worker issues it: re-issuing for a Mac ends the earlier one.
    "POST /v1/owner/app-pass": (request) => {
      if (!authorized(request.headers.authorization)) return denied;
      passesMinted++;
      const pass = `aep_${String(passesMinted).padStart(43, "0")}`;
      passes.set(pass, expected());
      return { json: { pass, id: `pass-${passesMinted}`, label: "x" } };
    },
    "GET /v1/app-pass": (request) => {
      const token = /^Bearer (\S+)$/.exec(String(request.headers.authorization ?? ""))?.[1] ?? "";
      return passes.has(token) && passes.get(token) === expected()
        ? { json: { ok: true, label: "x" } }
        : { status: 401, json: { error: { code: "invalid_token", message: "The access token is invalid or has expired." } } };
    },
    "POST /v1/owner/login-link": (request) =>
      authorized(request.headers.authorization)
        ? { json: { url: `${api.url}/login/link?token=abc`, expiresAt: new Date(Date.now() + 600_000).toISOString() } }
        : denied,
    "POST /v1/owner/seed": (request) => {
      if (!authorized(request.headers.authorization)) return denied;
      const created = !seeded;
      seeded = true;
      return {
        json: created
          ? { seeded: true, message: "Seeded 8 persona sections and 7 departments.", persona: 8, agents: 7 }
          : { seeded: false, message: "The Mirror was seeded before; nothing was changed.", persona: 0, agents: 0 },
      };
    },
    "GET /v1/mirror/seed-status": (request) => {
      const token = /^Bearer (\S+)$/.exec(String(request.headers.authorization ?? ""))?.[1] ?? "";
      if (!tokens.has(token) || tokens.get(token) !== expected())
        return { status: 401, json: { error: { code: "invalid_token", message: "The access token is invalid or has expired." } } };
      return { json: { seeded } };
    },
  });
  return api;
}

/** A prompter with scripted answers; records the questions. */
export function scriptedPrompter(answers: { ask?: string[]; secret?: string[] } = {}) {
  const asked: string[] = [];
  const ask = [...(answers.ask ?? [])];
  const secret = [...(answers.secret ?? [])];
  const prompt: Prompter = {
    ask: async (question) => {
      asked.push(question);
      return ask.shift() ?? "";
    },
    askSecret: async (question) => {
      asked.push(question);
      return secret.shift() ?? "";
    },
  };
  return { prompt, asked };
}

export function newCloud(workerUrl: string): Cloud {
  return {
    loggedIn: false,
    accounts: [{ id: "acc-1", name: "My account" }],
    databases: [],
    namespaces: [],
    secrets: new Map(),
    deployed: 0,
    workerUrl,
  };
}

export const OPTIONS: SetupOptions = { join: false, dryRun: false, resetOwnerKey: false };

/** Everything setup needs, faked, writing into throwaway dirs. `output` collects every log line. */
export function setupDeps(
  t: TestContext,
  { runner, prompt, repo, home = tempHome(t) }: { runner: FakeRunner; prompt: Prompter; repo: string; home?: string },
) {
  const output: string[] = [];
  const deps: SetupDeps = {
    run: runner.run,
    prompt,
    log: (line) => output.push(line),
    home,
    repoDir: repo,
    nodeVersion: "22.13.0",
    hostname: "test-laptop",
    platform: "darwin",
    env: {},
    stdoutIsTTY: true,
    health: { attempts: 2, delayMs: 10 },
  };
  return { deps, output, home };
}
