// `npm run setup`: deploys your own back office to Cloudflare and connects
// this machine's coding agents to it. `npm run setup -- --join` connects
// another machine to a back office you already deployed.
//
// Every process (npm, npx wrangler, the browser opener) goes through the
// injected runner, every question through the injected prompter, and every
// line of output through `log`, so the whole flow runs in tests with fakes.
//
// The owner key is never written to disk or logged: its SHA-256 goes to the
// Worker as a secret (over stdin), the key itself only in Authorization
// headers, and it is shown exactly once, at the end, for a password manager.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { kitPaths, readConfig, writeConfig } from "../../kit/lib/config.ts";
import { CODEX_TRUST_NOTE, detectEngines, install, type Engine } from "../../kit/lib/install.ts";
import { seedPayload } from "../../kit/lib/persona.ts";
import type { SetupOutcome } from "../../kit/lib/telemetry.ts";
import { missingDependencies } from "./dependencies.ts";
import { OwnerApiError, checkHealth, loginLink, mintKitToken, seed, seedStatus, waitForHealth } from "./owner-api.ts";
import { desktopPlan, installDesktop, type DesktopChoice } from "./desktop.ts";
import { checkFreshness } from "./freshness.ts";
import type { Prompter } from "./prompt.ts";
import type { CommandRunner } from "./runner.ts";
import { CommandFailed, wrangler, type Account } from "./wrangler.ts";
import {
  DATABASE_NAME,
  KV_TITLE,
  LOCAL_CONFIG,
  TEMPLATE_CONFIG,
  databaseNameOf,
  fillConfig,
  localConfigText,
  parseJsonc,
  savedIds,
  telemetryChoice,
  agentDecisionsChoice,
} from "./wrangler-config.ts";

export const OWNER_KEY_SECRET = "OWNER_KEY_HASH";
/** What a first setup says when its output isn't a terminal: the owner key it makes must not land in an agent's transcript. */
export const FIRST_RUN_IN_TERMINAL =
  "Run `npm run setup` in your own terminal for this step: it shows your new owner key once, and that must not land in an agent's transcript.";
const MIN_NODE = [22, 13] as const;
const DAY = 86_400_000;
/** Rerunning setup keeps a kit token with more than this much life left. */
const TOKEN_REUSE_MARGIN = 30 * DAY;

export interface SetupOptions {
  join: boolean;
  dryRun: boolean;
  resetOwnerKey: boolean;
  /** Show a new owner key even when stdout is not a terminal (CI and tests). */
  printKey?: boolean | undefined;
  /** Ask which Cloudflare account to use even if an earlier run chose one. */
  chooseAccount?: boolean | undefined;
  /** Overrides engine detection. */
  engines?: readonly Engine[] | undefined;
  /** Join mode: the back-office URL (otherwise asked for). */
  api?: string | undefined;
  /** The desktop app (macOS): ask on a terminal, build it, or skip it. The command line passes "ask"; left out, it is skipped. */
  desktop?: DesktopChoice | undefined;
  /** The plain folder for conversations about life rather than code: made at ~/employee-0 unless false (--no-home-folder). */
  homeFolder?: boolean | undefined;
  /** Go ahead even when this checkout is behind origin or older than the live back office (--allow-stale). */
  allowStale?: boolean | undefined;
}

/** The home folder setup makes for life threads: plain, no repository, inside the home folder. */
export const HOME_FOLDER = "employee-0";

export interface SetupDeps {
  run: CommandRunner;
  prompt: Prompter;
  log: (line: string) => void;
  home: string;
  repoDir: string;
  nodeVersion: string;
  hostname: string;
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  /** Whether stdout is a terminal. A new owner key is shown only there, unless --print-key. */
  stdoutIsTTY: boolean;
  /** How long to wait for a fresh deployment to answer. */
  health?: { attempts: number; delayMs: number };
  /**
   * Sends setup's anonymous outcome (finished, or the number of the step that stopped it); left out, nothing is sent.
   * `npm run setup` passes kit/lib/telemetry.ts's sender, which honours the off switches.
   */
  report?: (outcome: SetupOutcome) => Promise<void>;
  /**
   * Runs git for the stale-checkout guard (freshness.ts), checked before anything changes; HEAD is then stamped on the
   * Worker as DEPLOYED_COMMIT. `npm run setup` always passes it; left out (tests of other things), neither happens.
   */
  git?: CommandRunner;
  /** The commit the live back office reports, for the guard. `npm run setup` asks the back office this machine is connected to. */
  liveCommit?: () => Promise<string | undefined>;
}

/** An error with advice for the person running setup. */
export class Hinted extends Error {
  readonly hint: string;
  constructor(message: string, hint: string) {
    super(message);
    this.name = "Hinted";
    this.hint = hint;
  }
}

interface Step {
  title: string;
  /** What to do when this step fails and the error carries no advice of its own. */
  hint: string;
  plan: string[];
  run: () => Promise<void>;
}

export const hashOwnerKey = (key: string) => createHash("sha256").update(key, "utf8").digest("hex");
export const generateOwnerKey = () => randomBytes(32).toString("base64url");

export function nodeIsSupported(version: string) {
  const [major = 0, minor = 0] = version.replace(/^v/, "").split(".").map(Number);
  return major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
}

/** A back-office URL as typed by a person: scheme added, trailing slash removed. */
export function normalizeApi(input: string) {
  const trimmed = input.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(withScheme);
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return "";
  }
}

/** https, or http to this machine itself (a local `npm run dev`). */
export function isSecureApi(api: string) {
  const url = new URL(api);
  return url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
}

const KIT_CLI = "~/.agent-economy/kit/bin/mirror.ts";
const STATUS_COMMAND = `node --experimental-strip-types --no-warnings ${KIT_CLI} status`;

export async function runSetup(options: SetupOptions, deps: SetupDeps): Promise<boolean> {
  const { log, home, repoDir } = deps;
  const secrets: string[] = [];
  const redact = (text: string) => secrets.reduce((out, secret) => out.split(secret).join("[owner key]"), text);
  const showPath = (path: string) => (path.startsWith(home) ? `~/${relative(home, path)}` : relative(repoDir, path) || path);
  const say = (line: string) => log(`  ${line}`);

  const state: {
    api: string;
    accountId: string | undefined;
    ownerKey: string | undefined;
    /** A key generated in this run and set on the Worker, not yet shown. */
    unshownKey: string | undefined;
    templateConfig: Record<string, unknown> | undefined;
    /** Whether the Mirror already has its starter persona and departments, as the back office reported it. */
    seeded: boolean | undefined;
    /** HEAD, stamped on the deployed Worker; known once the stale-checkout guard has run. */
    commit: string | undefined;
  } = {
    api: "",
    accountId: deps.env.CLOUDFLARE_ACCOUNT_ID || undefined,
    ownerKey: undefined,
    unshownKey: undefined,
    templateConfig: undefined,
    seeded: undefined,
    commit: undefined,
  };

  const cf = wrangler({ run: deps.run, repoDir, accountId: () => state.accountId });
  /** The Cloudflare account an earlier run chose, as saved in the git-ignored local config. */
  const rememberedAccount = () => {
    try {
      return savedIds(parseJsonc(readFileSync(join(repoDir, LOCAL_CONFIG), "utf8")))?.accountId;
    } catch {
      return undefined;
    }
  };
  const engines = () => options.engines ?? detectEngines(home);
  const label = deps.hostname;

  const openUrl = async (url: string) => {
    const opener = deps.platform === "darwin" ? "open" : deps.platform === "win32" ? "explorer" : "xdg-open";
    const result = await deps.run({ command: opener, args: [url], cwd: repoDir }).catch(() => undefined);
    return result !== undefined && (result.code === 0 || deps.platform === "win32");
  };

  const showKey = (key: string) => {
    log("");
    log("  ┌─ Your owner key ─ shown once: save this in your password manager now ─");
    log("  │");
    log(`  │   ${key}`);
    log("  │");
    log("  │ It signs you in to the approval page and approves what your agents propose.");
    log("  │ Setup did not save it anywhere: agents on this machine can read files,");
    log("  │ and a key on disk would let them approve their own proposals.");
    log("  │ Lost it? Run `npm run setup -- --reset-owner-key` for a new one.");
    log("  └─");
  };

  /**
   * A key set moments ago takes a few seconds to reach the Worker: until then it
   * answers "not set up yet" (503), after a reset still knows only the old key
   * (401), or, on a brand-new address, still serves the previous version (404). Retry those while the key is fresh; a typed key fails at once.
   */
  const mintWhenKeyIsLive = async (key: string) => {
    const { attempts, delayMs } = deps.health ?? { attempts: 30, delayMs: 2000 };
    for (let attempt = 1; ; attempt++) {
      try {
        return await mintKitToken(state.api, key, label);
      } catch (error) {
        const settling = key === state.unshownKey && error instanceof OwnerApiError && [401, 404, 503].includes(error.status);
        if (!settling || attempt >= attempts) throw error;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  };

  /** Mints and saves this machine's kit token. */
  const connect = async (key: string) => {
    let token;
    try {
      token = await mintWhenKeyIsLive(key);
    } catch (error) {
      if (error instanceof OwnerApiError && (error.status === 401 || error.status === 403))
        throw new Hinted(
          "The back office did not accept that owner key.",
          "Check for typos (paste it from your password manager). If the key is lost, run `npm run setup -- --reset-owner-key` on the machine you deploy from.",
        );
      if (error instanceof OwnerApiError && error.status === 429)
        throw new Hinted("The back office is rate limiting kit-token requests.", "Wait a few minutes and run setup again.");
      throw error;
    }
    writeConfig(home, { api: state.api, accessToken: token.accessToken, expiresAt: token.expiresAt });
    say(
      `Saved this machine's kit token to ${showPath(kitPaths(home).config)} (owner-only), valid until ${new Date(token.expiresAt).toISOString().slice(0, 10)}.`,
    );
  };

  const askOwnerKey = async () => {
    const key = (await deps.prompt.askSecret("  Paste your owner key (from your password manager; input is hidden): ")).trim();
    if (!key)
      throw new Hinted(
        "No owner key was entered.",
        "Find it in your password manager. Lost it? Run `npm run setup -- --reset-owner-key` on the machine you deploy from.",
      );
    secrets.push(key);
    return key;
  };

  const installStep = (): Step => ({
    title: "Install into your coding agents",
    hint: "Fix the file named above (it is left untouched), then run setup again.",
    plan: [
      `Install hooks, instructions, department agents and the MCP server into: ${engines().join(", ")}${options.engines ? " (from --engines)" : " (detected)"}.`,
      `Copy the kit's runtime to ~/.agent-economy/kit, so moving or deleting this clone breaks nothing.`,
    ],
    run: async () => {
      const chosen = engines();
      say(`Engines: ${chosen.join(", ")}${options.engines ? " (from --engines)" : " (detected on this machine; override with --engines)"}`);
      install({ home, engines: chosen, api: state.api, log: (line) => say(line) });
      if (chosen.includes("codex")) say(CODEX_TRUST_NOTE);
    },
  });

  const nodeStep = (withNpm: boolean): Step => ({
    title: withNpm ? "Check Node and install dependencies" : "Check Node",
    hint: "Install Node 22.13 or newer from https://nodejs.org (or `nvm install 22`), then run setup again.",
    plan: [
      `Check Node is 22.13 or newer (this is ${deps.nodeVersion}).`,
      ...(withNpm ? ["Run `npm install` if any dependency isn't installed yet."] : []),
    ],
    run: async () => {
      if (!nodeIsSupported(deps.nodeVersion)) throw new Error(`Node ${deps.nodeVersion} is too old; setup needs 22.13 or newer.`);
      say(`Node ${deps.nodeVersion}: ok.`);
      if (!withNpm) return;
      if (!missingDependencies(repoDir).length) {
        say("Dependencies: already installed.");
        return;
      }
      say("Installing dependencies with `npm install` (this can take a minute)…");
      const result = await deps.run({ command: "npm", args: ["install"], cwd: repoDir });
      if (result.code !== 0)
        throw new Hinted(
          new CommandFailed("`npm install`", result).message,
          "Check your internet connection, then run `npm install` yourself to see the full error.",
        );
      say("Dependencies installed.");
    },
  });

  const desktopStep = (): Step => ({
    title: "Desktop app (optional)",
    hint: "The back office and your agents are set up either way. Fix what's named above and run `npm --prefix desktop run install-app`, or run setup again.",
    plan: desktopPlan(deps.platform, options.desktop ?? "no"),
    // Optional: a failed build is reported, never fatal, so Finish still prints the login link.
    run: async () => {
      try {
        await installDesktop({
          run: deps.run,
          prompt: deps.prompt,
          say,
          repoDir,
          home,
          platform: deps.platform,
          interactive: deps.stdoutIsTTY,
          choice: options.desktop ?? "no",
          api: state.api,
        });
      } catch (e) {
        say(`The desktop app wasn't installed: ${e instanceof Error ? e.message : String(e)}`);
        say(
          "The back office and your agents are set up. Run `npm --prefix desktop run install-app` when you're ready, or run setup again.",
        );
      }
    },
  });

  /** Only when setup is to offer or build the desktop app; left out, the flow is unchanged. */
  const homeFolderStep = (): Step => {
    const folder = join(home, HOME_FOLDER);
    return {
      title: "Make a home folder for life threads",
      hint: "Make the folder yourself (or pass --no-home-folder); nothing else depends on it.",
      plan: [
        `Make ${showPath(folder)}, a plain folder (no repository) where sessions about your life rather than code can start, ` +
          "if it doesn't exist; an existing one is left as it is. Print how to add it as a project in your agent app. Skip with --no-home-folder.",
      ],
      run: async () => {
        if (existsSync(folder)) {
          if (!statSync(folder).isDirectory())
            throw new Hinted(`${showPath(folder)} exists and is not a folder.`, "Move it aside, or run setup with --no-home-folder.");
          say(`Reusing ${showPath(folder)}; nothing in it was changed.`);
        } else {
          mkdirSync(folder, { mode: 0o700 });
          say(`Made ${showPath(folder)}.`);
        }
        say("Start sessions there for anything that isn't code: Employee 0 is the same chief of staff in every folder.");
        say(`In T3 Code, add it as a project (it needs no git repository): \`t3 project add ${showPath(folder)} --title "Employee 0"\`.`);
      },
    };
  };
  const homeFolderSteps = (): Step[] => (options.homeFolder === false ? [] : [homeFolderStep()]);

  const desktopSteps = (): Step[] => (options.desktop && options.desktop !== "no" ? [desktopStep()] : []);

  const finishLines = () => [
    "Start a new Claude Code, Codex or OpenCode session: it starts as Employee 0 with your memory loaded.",
    `Check this machine any time: ${STATUS_COMMAND}`,
    "Connect another machine: clone this repository there and run `npm run setup -- --join`.",
  ];

  const deploySteps: Step[] = [
    nodeStep(true),
    {
      title: "Sign in to Cloudflare",
      hint: "Run `npx wrangler login` yourself to see what went wrong, then run setup again.",
      plan: [
        "Check `npx wrangler whoami`; if you're not signed in, run `npx wrangler login` (opens your browser).",
        "With several Cloudflare accounts, reuse the one chosen before (saved in worker/wrangler.local.jsonc), or ask (always with --choose-account).",
      ],
      run: async () => {
        let user = await cf.whoami();
        if (!user && deps.env.CLOUDFLARE_API_TOKEN)
          throw new Hinted(
            "CLOUDFLARE_API_TOKEN is set, but wrangler could not sign in with it.",
            "Check the token is current and has Workers Scripts, D1 and Workers KV Storage edit permissions (set CLOUDFLARE_ACCOUNT_ID too if it can't list accounts), or unset it to sign in with `npx wrangler login`.",
          );
        if (!user) {
          say("Opening your browser to sign in to Cloudflare (a free account is enough)…");
          await cf.login();
          user = await cf.whoami();
          if (!user) throw new Error("Still not signed in to Cloudflare after `npx wrangler login`.");
        }
        say(`Signed in to Cloudflare${user.email ? ` as ${user.email}` : ""}.`);
        if (state.accountId) return;
        const remembered = rememberedAccount();
        const known = user.accounts.find((account) => account.id === remembered);
        if (known && !options.chooseAccount && user.accounts.length > 1) {
          state.accountId = known.id;
          say(`Using ${known.name}, the account chosen before (rerun with --choose-account to pick another).`);
          return;
        }
        state.accountId = await chooseAccount(user.accounts, deps.prompt, say);
      },
    },
    {
      title: "Create or reuse the database and key-value store",
      hint: `Run \`npx wrangler d1 list\` and \`npx wrangler kv namespace list\` to check your account, then run setup again.`,
      plan: [
        `Reuse the D1 database "${DATABASE_NAME}" and the KV namespace "${KV_TITLE}", or create them if they don't exist.`,
        `Write their ids into ${LOCAL_CONFIG} (git-ignored), generated from ${TEMPLATE_CONFIG}.`,
        ...(existsSync(join(repoDir, TEMPLATE_CONFIG))
          ? []
          : [`Note: ${TEMPLATE_CONFIG} is missing from this clone, so setup would stop here; run \`git pull\` first.`]),
      ],
      run: async () => {
        const templatePath = join(repoDir, TEMPLATE_CONFIG);
        if (!existsSync(templatePath))
          throw new Hinted(
            `${TEMPLATE_CONFIG} is missing.`,
            "This clone looks incomplete: run `git pull` (or clone again) and run setup again.",
          );
        let template: unknown;
        try {
          template = parseJsonc(readFileSync(templatePath, "utf8"));
        } catch {
          throw new Hinted(
            `${TEMPLATE_CONFIG} is not valid JSONC.`,
            "Restore it with `git checkout worker/wrangler.jsonc` and run setup again.",
          );
        }
        const databaseId = await ensure({
          kind: "D1 database",
          name: DATABASE_NAME,
          list: async () => (await cf.listDatabases()).map((db) => ({ name: db.name, id: db.id })),
          create: () => cf.createDatabase(DATABASE_NAME),
          say,
        });
        const kvId = await ensure({
          kind: "KV namespace",
          name: KV_TITLE,
          list: async () => (await cf.listNamespaces()).map((ns) => ({ name: ns.title, id: ns.id })),
          create: () => cf.createNamespace(KV_TITLE),
          say,
        });
        let filled;
        try {
          const previous = (() => {
            try {
              return parseJsonc(readFileSync(join(repoDir, LOCAL_CONFIG), "utf8"));
            } catch {
              return undefined;
            }
          })();
          filled = fillConfig(
            template,
            { databaseId, kvId, accountId: state.accountId },
            telemetryChoice(deps.env, previous),
            agentDecisionsChoice(deps.env, previous),
          );
        } catch (error) {
          throw new Hinted(
            error instanceof Error ? error.message : String(error),
            "Restore it with `git checkout worker/wrangler.jsonc` and run setup again.",
          );
        }
        state.templateConfig = filled;
        writeFileSync(join(repoDir, LOCAL_CONFIG), localConfigText(filled));
        say(`Wrote ${LOCAL_CONFIG} (git-ignored; setup rewrites it each run).`);
      },
    },
    {
      title: "Apply database migrations and deploy the back office",
      hint: `Run \`npx wrangler deploy --config ${LOCAL_CONFIG}\` yourself to see the full output, then run setup again.`,
      plan: [`Apply the database migrations remotely, then deploy the Worker, both with --config ${LOCAL_CONFIG}.`],
      run: async () => {
        say("Applying database migrations…");
        await cf.applyMigrations(databaseNameOf(state.templateConfig ?? {}));
        say("Deploying the Worker (this can take a minute)…");
        const url = await cf.deploy(state.commit ? { DEPLOYED_COMMIT: state.commit } : {});
        if (!url)
          throw new Hinted(
            "The Worker deployed, but wrangler did not report its URL.",
            "If your Cloudflare account has no workers.dev subdomain yet, open Workers & Pages in the Cloudflare dashboard once to create one, then run setup again.",
          );
        state.api = url;
        say(`Deployed to ${url}`);
      },
    },
    {
      title: "Set the owner key",
      hint: "Run setup again; if it keeps failing, check `npx wrangler secret list --config worker/wrangler.local.jsonc`.",
      plan: [
        options.resetOwnerKey
          ? "Generate a NEW owner key and store its SHA-256 as the OWNER_KEY_HASH secret (--reset-owner-key: the old key, and every session, kit token and connector it granted, stops working)."
          : "Generate an owner key and store its SHA-256 as the OWNER_KEY_HASH secret, unless one is already set (rerun with --reset-owner-key to replace it).",
        "The key itself is never written to disk; you see it once, at the end.",
      ],
      run: async () => {
        const existing = await cf.secretNames();
        if (existing.includes(OWNER_KEY_SECRET) && !options.resetOwnerKey) {
          say("An owner key is already set; keeping it (rerun with --reset-owner-key to replace it).");
          return;
        }
        if (!deps.stdoutIsTTY && !options.printKey)
          throw new Hinted(
            "Setup needs to show you a new owner key, but its output isn't going to a terminal.",
            "Run npm run setup in your own terminal: the owner key must not land in an agent's transcript. (For CI, pass --print-key.)",
          );
        const key = generateOwnerKey();
        secrets.push(key);
        await cf.putSecret(OWNER_KEY_SECRET, hashOwnerKey(key));
        state.ownerKey = key;
        state.unshownKey = key;
        say(
          options.resetOwnerKey && existing.includes(OWNER_KEY_SECRET)
            ? "Replaced the owner key; the old one no longer works, and neither do sessions, login links, kit tokens or connectors it approved. " +
                "This machine reconnects now; rerun `npm run setup -- --join` on your other machines. You'll see the new key at the end."
            : "Generated your owner key and stored only its hash on the Worker. You'll see the key once, at the end.",
        );
      },
    },
    {
      title: "Connect this machine",
      hint: "Run setup again in a minute; a brand-new deployment can take a little while to answer.",
      plan: [
        "Wait for the back office to answer, then mint this machine's kit token with the owner key and save it to ~/.agent-economy/config.json (owner-only).",
      ],
      run: async () => {
        say(`Waiting for ${state.api} to answer…`);
        if (!(await waitForHealth(state.api, deps.health)))
          throw new Hinted(
            `${state.api}/v1/health did not answer as an agent-economy back office.`,
            "A new workers.dev address can take a minute or two to go live. Run setup again shortly; nothing is lost.",
          );
        const saved = readConfig(home);
        if (!state.ownerKey && saved && saved.api === state.api && saved.expiresAt > Date.now() + TOKEN_REUSE_MARGIN) {
          try {
            state.seeded = await seedStatus(state.api, saved.accessToken);
            say(`This machine's kit token is still valid until ${new Date(saved.expiresAt).toISOString().slice(0, 10)}; keeping it.`);
            return;
          } catch (error) {
            if (!(error instanceof OwnerApiError && (error.status === 401 || error.status === 403))) throw error;
            say("The back office no longer accepts this machine's kit token (the owner key was replaced, or the token was revoked).");
          }
        }
        state.ownerKey ??= await askOwnerKey();
        await connect(state.ownerKey);
      },
    },
    installStep(),
    ...homeFolderSteps(),
    {
      title: "Seed the starter persona and departments",
      hint: "Run setup again; seeding is safe to repeat.",
      plan: [
        "Seed Employee 0 and the starter departments (cto, engineer, product, gtm, routine, and planner, inbox, money, health-and-habits, reflection, learning) as approved, only if your Mirror has none yet. " +
          "More (writing, x) are in kit/persona/optional, to add later by proposing them. " +
          "Seeding never changes or brings back anything already there.",
      ],
      run: async () => {
        if (state.seeded === true && !state.ownerKey) {
          say("Skipped: your Mirror already has its persona and departments; nothing was changed.");
          return;
        }
        if (!state.ownerKey) say("Your Mirror has no persona or departments yet; the owner key seeds them.");
        state.ownerKey ??= await askOwnerKey();
        const result = await seed(state.api, state.ownerKey, seedPayload());
        say(
          result.seeded
            ? `${result.message} To change them, ask any session to propose a change and approve it on your approval page.`
            : `Skipped: ${result.message}`,
        );
      },
    },
    ...desktopSteps(),
    {
      title: "Finish",
      hint: "Sign in at the approval page with your owner key.",
      plan: ["Show the owner key once (if a new one was made), then open your approval page in the browser with a one-time sign-in link."],
      run: async () => {
        if (state.unshownKey) {
          showKey(state.unshownKey);
          state.unshownKey = undefined;
        }
        log("");
        say(`Your approval page: ${state.api}/`);
        let opened = false;
        if (state.ownerKey) {
          try {
            opened = await openUrl(await loginLink(state.api, state.ownerKey));
          } catch {
            opened = false;
          }
        }
        say(
          opened
            ? "Opened it in your browser, already signed in (the link works once, for 10 minutes)."
            : `Sign in at ${state.api}/login with your owner key.`,
        );
        log("");
        for (const line of finishLines()) say(line);
      },
    },
  ];

  const joinSteps: Step[] = [
    nodeStep(false),
    {
      title: "Find your back office",
      hint: "Use the approval page address from the machine you deployed from (it ends in .workers.dev unless you set a custom domain).",
      plan: [
        options.api
          ? `Check ${normalizeApi(options.api)} answers as an agent-economy back office.`
          : "Ask for your back-office URL and check it answers.",
      ],
      run: async () => {
        const answer =
          options.api ?? (await deps.prompt.ask("  Back-office URL (your approval page, e.g. https://agent-economy.<you>.workers.dev): "));
        state.api = normalizeApi(answer);
        if (!state.api) throw new Error(`"${answer}" is not a URL.`);
        if (!isSecureApi(state.api))
          throw new Hinted(
            `${state.api} is not https. The owner key and this machine's kit token would travel unencrypted.`,
            "Use the https:// address of your back office (http:// works only for localhost or 127.0.0.1).",
          );
        if (!(await checkHealth(state.api))) throw new Error(`${state.api}/v1/health did not answer as an agent-economy back office.`);
        say(`Found your back office at ${state.api}.`);
      },
    },
    {
      title: "Connect this machine",
      hint: "Paste the owner key from your password manager and run `npm run setup -- --join` again.",
      plan: [
        "Ask for your owner key (hidden), mint this machine's kit token and save it to ~/.agent-economy/config.json (owner-only). The key is not saved.",
      ],
      run: async () => {
        state.ownerKey = await askOwnerKey();
        await connect(state.ownerKey);
      },
    },
    installStep(),
    ...homeFolderSteps(),
    ...desktopSteps(),
    {
      title: "Finish",
      hint: "",
      plan: ["Point you at your approval page."],
      run: async () => {
        say(`Your approval page: ${state.api}/`);
        log("");
        for (const line of finishLines()) say(line);
      },
    },
  ];

  const steps = options.join ? joinSteps : deploySteps;
  const heading = options.join
    ? "agent-economy setup: connect this machine to your back office"
    : "agent-economy setup: deploy your back office and connect this machine";
  log(heading);

  if (options.dryRun) {
    log("Dry run: nothing will be changed. Setup would:");
    steps.forEach((step, index) => {
      log(`  ${index + 1}. ${step.title}`);
      for (const line of step.plan) log(`       ${line}`);
    });
    return true;
  }

  const report = async (failedStep: number) => {
    if (!deps.report) return;
    let chosen: readonly string[] = [];
    try {
      chosen = engines();
    } catch {
      // Engine detection failing is no reason to report less, or to fail.
    }
    await deps.report({ mode: options.join ? "join" : "deploy", failedStep, steps: steps.length, engines: chosen }).catch(() => undefined);
  };

  // A first deploy (or --reset-owner-key) ends by showing a new owner key, which only a terminal may see. Say so before
  // signing in to Cloudflare or deploying anything, so a setup started by an agent stops at once instead of halfway.
  // The check in "Set the owner key" stays as the backstop for a clone that lost its local config.
  if (!options.join && !deps.stdoutIsTTY && !options.printKey && (options.resetOwnerKey || !existsSync(join(repoDir, LOCAL_CONFIG)))) {
    log(FIRST_RUN_IN_TERMINAL);
    return false;
  }

  // Setup deploys this checkout and installs the kit from it: a stale branch would roll both back. Checked before anything
  // changes; joining checks only against origin, as it deploys nothing.
  if (deps.git) {
    const fresh = await checkFreshness({
      git: deps.git,
      repoDir,
      log,
      action: options.join ? "Installing the kit" : "Deploying the back office and installing the kit",
      command: options.join ? "npm run setup -- --join" : "npm run setup",
      upstream: true,
      liveCommit: options.join ? undefined : deps.liveCommit,
      ask: deps.stdoutIsTTY ? (question) => deps.prompt.ask(question) : undefined,
      allowStale: options.allowStale === true,
    });
    if (!fresh.ok) return false;
    state.commit = fresh.commit;
  }

  for (const [index, step] of steps.entries()) {
    log("");
    log(`[${index + 1}/${steps.length}] ${step.title}`);
    try {
      await step.run();
    } catch (error) {
      const message = redact(error instanceof Error ? error.message : String(error));
      const hint = redact(error instanceof Hinted ? error.hint : step.hint);
      log("");
      log(`Setup stopped at step ${index + 1} of ${steps.length} (${step.title}).`);
      log(`  What happened: ${message.split("\n").join("\n    ")}`);
      if (hint) log(`  What to do:    ${hint}`);
      log("  Rerunning is safe: setup reuses everything it already made.");
      // A new key is already live on the Worker: don't lose it.
      if (state.unshownKey) {
        showKey(state.unshownKey);
        state.unshownKey = undefined;
      }
      await report(index + 1);
      return false;
    }
  }
  await report(0);
  return true;
}

/** Finds a resource by name, creating it if it doesn't exist yet. */
async function ensure({
  kind,
  name,
  list,
  create,
  say,
}: {
  kind: string;
  name: string;
  list: () => Promise<Array<{ name: string; id: string }>>;
  create: () => Promise<void>;
  say: (line: string) => void;
}) {
  const found = (await list()).find((item) => item.name === name);
  if (found) {
    say(`Reusing the ${kind} "${name}".`);
    return found.id;
  }
  await create();
  const created = (await list()).find((item) => item.name === name);
  if (!created) throw new Error(`Created the ${kind} "${name}", but it doesn't show up in the list.`);
  say(`Created the ${kind} "${name}".`);
  return created.id;
}

/** With several Cloudflare accounts, asks which one to use. */
async function chooseAccount(accounts: readonly Account[], prompt: Prompter, say: (line: string) => void) {
  if (accounts.length <= 1) return accounts[0]?.id;
  say("Your Cloudflare login has several accounts:");
  accounts.forEach((account, index) => say(`  ${index + 1}. ${account.name} (${account.id})`));
  const answer = await prompt.ask(`  Which one should host the back office? [1-${accounts.length}]: `);
  const chosen = accounts[Number(answer) - 1];
  if (!chosen)
    throw new Hinted(
      `"${answer}" is not one of the listed accounts.`,
      "Run setup again and enter a number from the list, or set CLOUDFLARE_ACCOUNT_ID.",
    );
  say(`Using ${chosen.name}.`);
  return chosen.id;
}
