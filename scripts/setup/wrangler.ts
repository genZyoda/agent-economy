// The wrangler commands setup runs, always as `npx wrangler …` from the repo
// (so the version pinned in package.json is used), through the injected
// runner. JSON output is parsed wherever wrangler offers it.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isArray, isRecord, parseJson } from "../../kit/lib/json.ts";
import type { CommandResult, CommandRunner } from "./runner.ts";
import { LOCAL_CONFIG } from "./wrangler-config.ts";

export class CommandFailed extends Error {
  readonly result: CommandResult;
  constructor(what: string, result: CommandResult) {
    super(`${what} failed (exit ${result.code})${tail(result) ? `:\n${tail(result)}` : ""}`);
    this.name = "CommandFailed";
    this.result = result;
  }
}

/** The last lines of a command's output, for error messages. */
function tail(result: CommandResult) {
  const text = `${result.stderr}\n${result.stdout}`.trim();
  return text.split("\n").slice(-12).join("\n");
}

/**
 * Pulls the JSON document out of wrangler's stdout, which can carry a banner
 * or warnings around it (a "[warn] …" line looks like an array, so each
 * candidate block of lines is tried until one parses).
 */
export function parseJsonOutput(stdout: string): unknown {
  const lines = stdout.split("\n");
  for (let first = 0; first < lines.length; first++) {
    if (!/^\s*[[{]/.test(lines[first] ?? "")) continue;
    for (let last = lines.length; last > first; last--) {
      try {
        return parseJson(lines.slice(first, last).join("\n"));
      } catch {
        // Not this block; try a shorter or later one.
      }
    }
  }
  throw new Error("wrangler did not print the JSON it was asked for");
}

export interface Account {
  id: string;
  name: string;
}

export interface Wrangler {
  /** The signed-in user's accounts, or undefined when not signed in. */
  whoami(): Promise<{ email: string; accounts: Account[] } | undefined>;
  login(): Promise<void>;
  listDatabases(): Promise<Array<{ name: string; id: string }>>;
  createDatabase(name: string): Promise<void>;
  listNamespaces(): Promise<Array<{ title: string; id: string }>>;
  createNamespace(title: string): Promise<void>;
  applyMigrations(database: string): Promise<void>;
  /** Deploys (with these extra plain-text vars, e.g. DEPLOYED_COMMIT) and returns the Worker's URL (undefined if wrangler did not report one). */
  deploy(vars?: Readonly<Record<string, string>>): Promise<string | undefined>;
  secretNames(): Promise<string[]>;
  putSecret(name: string, value: string): Promise<void>;
}

const str = (value: unknown) => (typeof value === "string" ? value : "");

export function wrangler({
  run,
  repoDir,
  accountId,
}: {
  run: CommandRunner;
  repoDir: string;
  accountId?: () => string | undefined;
}): Wrangler {
  const exec = async (what: string, args: readonly string[], extra: { input?: string; env?: Record<string, string> } = {}) => {
    const account = accountId?.();
    const env = { ...(account ? { CLOUDFLARE_ACCOUNT_ID: account } : {}), ...extra.env };
    const result = await run({ command: "npx", args: ["wrangler", ...args], cwd: repoDir, input: extra.input, env });
    if (result.code !== 0) throw new CommandFailed(what, result);
    return result;
  };
  const withConfig = ["--config", LOCAL_CONFIG] as const;

  return {
    async whoami() {
      const result = await run({ command: "npx", args: ["wrangler", "whoami", "--json"], cwd: repoDir });
      if (result.code !== 0) return undefined;
      let parsed: unknown;
      try {
        parsed = parseJsonOutput(result.stdout);
      } catch {
        return undefined;
      }
      if (!isRecord(parsed) || parsed.loggedIn === false) return undefined;
      const accounts = (isArray(parsed.accounts) ? parsed.accounts : []).flatMap((account) =>
        isRecord(account) && typeof account.id === "string" ? [{ id: account.id, name: str(account.name) || account.id }] : [],
      );
      return { email: str(parsed.email), accounts };
    },
    async login() {
      const result = await run({ command: "npx", args: ["wrangler", "login"], cwd: repoDir, interactive: true });
      if (result.code !== 0) throw new CommandFailed("`npx wrangler login`", result);
    },
    async listDatabases() {
      const parsed = parseJsonOutput((await exec("`npx wrangler d1 list --json`", ["d1", "list", "--json"])).stdout);
      if (!isArray(parsed)) throw new Error("`npx wrangler d1 list --json` did not print a list");
      return parsed.flatMap((db) =>
        isRecord(db) && typeof db.name === "string" && typeof db.uuid === "string" ? [{ name: db.name, id: db.uuid }] : [],
      );
    },
    async createDatabase(name) {
      await exec(`\`npx wrangler d1 create ${name}\``, ["d1", "create", name]);
    },
    async listNamespaces() {
      // `kv namespace list` always prints JSON.
      const parsed = parseJsonOutput((await exec("`npx wrangler kv namespace list`", ["kv", "namespace", "list"])).stdout);
      if (!isArray(parsed)) throw new Error("`npx wrangler kv namespace list` did not print a list");
      return parsed.flatMap((ns) =>
        isRecord(ns) && typeof ns.title === "string" && typeof ns.id === "string" ? [{ title: ns.title, id: ns.id }] : [],
      );
    },
    async createNamespace(title) {
      await exec(`\`npx wrangler kv namespace create ${title}\``, ["kv", "namespace", "create", title]);
    },
    async applyMigrations(database) {
      // Non-interactive, so wrangler skips its confirmation prompt (it still takes a backup).
      await exec("Applying database migrations", ["d1", "migrations", "apply", database, "--remote", ...withConfig]);
    },
    async deploy(vars = {}) {
      // Wrangler writes structured results (including the deployed URLs) to this file.
      const dir = mkdtempSync(join(tmpdir(), "agent-economy-deploy-"));
      const outputFile = join(dir, "output.jsonl");
      try {
        const result = await exec(
          "`npx wrangler deploy`",
          ["deploy", ...withConfig, ...Object.entries(vars).flatMap(([name, value]) => ["--var", `${name}:${value}`])],
          { env: { WRANGLER_OUTPUT_FILE_PATH: outputFile } },
        );
        return deployedUrl(readOutputFile(outputFile), result.stdout);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    async secretNames() {
      const parsed = parseJsonOutput(
        (await exec("`npx wrangler secret list`", ["secret", "list", "--format", "json", ...withConfig])).stdout,
      );
      if (!isArray(parsed)) throw new Error("`npx wrangler secret list` did not print a list");
      return parsed.flatMap((secret) => (isRecord(secret) && typeof secret.name === "string" ? [secret.name] : []));
    },
    async putSecret(name, value) {
      // The value goes over stdin, never on the command line.
      await exec(`\`npx wrangler secret put ${name}\``, ["secret", "put", name, ...withConfig], { input: value });
    },
  };
}

function readOutputFile(path: string): unknown[] {
  try {
    return readFileSync(path, "utf8")
      .split("\n")
      .filter((line) => line.trim())
      .flatMap((line) => {
        try {
          return [parseJson(line)];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
}

/** The deployed URL: from wrangler's output file when it has one, else the first workers.dev URL printed. */
export function deployedUrl(entries: readonly unknown[], stdout: string) {
  for (const entry of entries) {
    if (!isRecord(entry) || entry.type !== "deploy" || !isArray(entry.targets)) continue;
    const target = entry.targets.find((value): value is string => typeof value === "string" && /^https?:\/\//.test(value));
    if (target) return target.replace(/\/+$/, "");
  }
  return /https:\/\/[a-z0-9.-]+\.workers\.dev/i.exec(stdout)?.[0];
}
