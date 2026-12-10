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
import { CODEX_TRUST_NOTE, CODEX_TRUST_TODO, detectEngines, install, type Engine } from "../../kit/lib/install.ts";
import { seedPayload } from "../../kit/lib/persona.ts";
import type { ErrorClass, InstallStage, SetupOutcome } from "../../kit/lib/telemetry.ts";
import { missingDependencies } from "./dependencies.ts";
import {
  OwnerApiError,
  appPassWorks,
  checkHealth,
  loginLink,
  mintAppPass,
  mintKitToken,
  seed,
  seedStatus,
  waitForHealth,
} from "./owner-api.ts";
import {
  DESKTOP_APP,
  desktopPlan,
  desktopSignIn,
  installDesktop,
  installedDesktopApp,
  signDesktopIn,
  type DesktopChoice,
} from "./desktop.ts";
import { KeyPageStopped, type KeyPage } from "./key-page.ts";
import { checkFreshness } from "./freshness.ts";
import type { Prompter } from "./prompt.ts";
import type { CommandRunner } from "./runner.ts";
import { plainView, type SetupView } from "./view.ts";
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
  /**
   * An agent is running setup for the person (--agent, INSTALL.md): it never asks on stdin (a missing answer stops
   * with what to ask the person and which flag carries it), and the owner key goes through a one-time page in the
   * person's browser (`keyPage`), never through the output.
   */
  agent?: boolean | undefined;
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
  /** With --agent: shows a new owner key to the person, or takes theirs, in their browser. */
  keyPage?: KeyPage;
  /** Opens the installed desktop app once setup is done (macOS `open`); left out, nothing opens. */
  openApp?: (path: string) => void;
  /** Printed before the first step (the anonymous install report's notice, while it is on). */
  notice?: readonly string[];
  /**
   * Checks the finished install (the doctor's checks: back office, token, persona, each engine's mirror entry and
   * hooks), as the last step, after Finish has opened the approval page; left out, the step is skipped.
   */
  verify?: () => Promise<{ ok: boolean; lines: readonly string[] }>;
  /**
   * How the run is shown (scripts/setup/view.ts). Left out, the plain lines go through `log`: what agents, CI, pipes
   * and NO_COLOR get, and what tests read. `npm run setup` passes the drawn terminal view on a colour terminal.
   */
  view?: SetupView;
}

/** An error with advice for the person running setup, and optionally the class its report names. */
export class Hinted extends Error {
  readonly hint: string;
  readonly errorClass: ErrorClass | undefined;
  constructor(message: string, hint: string, errorClass?: ErrorClass) {
    super(message);
    this.name = "Hinted";
    this.hint = hint;
    this.errorClass = errorClass;
  }
}

const NETWORK_CODES = new Set(["ENOTFOUND", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"]);

/** Whether an error came from the network (no connection, DNS, a timeout) rather than from what answered. */
function isNetworkError(error: unknown): boolean {
  for (let current: unknown = error, depth = 0; current instanceof Error && depth < 4; current = current.cause, depth++) {
    if (current.name === "TimeoutError" || current.name === "AbortError") return true;
    if (current instanceof TypeError && current.message === "fetch failed") return true;
    const code = "code" in current ? current.code : undefined;
    if (typeof code === "string" && NETWORK_CODES.has(code)) return true;
  }
  return false;
}

/**
 * The class an install report names for a failure: decided here, on this machine, from the error and where it
 * happened. Only the class is sent; the error's text can hold paths, account names and ids, and never leaves.
 */
export function classifyError(error: unknown, stage: InstallStage): ErrorClass {
  if (error instanceof Hinted && error.errorClass) return error.errorClass;
  if (error instanceof KeyPageStopped)
    return error.reason === "no-browser" ? "needs-terminal" : stage === "owner-key" ? "owner-key-not-saved" : "owner-key-not-entered";
  if (error instanceof OwnerApiError) {
    if (error.status === 401 || error.status === 403) return "owner-key-rejected";
    if (error.status === 429) return "rate-limited";
    if (error.status === 404 || error.status >= 500) return "not-answering";
  }
  if (isNetworkError(error)) return "network";
  const text = error instanceof Error ? error.message : String(error);
  switch (stage) {
    case "prerequisites":
      return /too old/i.test(text) ? "node-too-old" : "dependencies";
    case "cloudflare-signin":
      return "cloudflare-signin";
    case "storage":
      return /permission|not authori[sz]ed|forbidden|\b10000\b|\b403\b/i.test(text) ? "cloudflare-permissions" : "unknown";
    case "deploy":
      if (/workers\.dev|subdomain/i.test(text)) return "workers-subdomain";
      if (/migrat/i.test(text)) return "migrations";
      return /permission|not authori[sz]ed|forbidden|\b10000\b/i.test(text) ? "cloudflare-permissions" : "deploy";
    case "install-kit":
      return "file-conflict";
    case "desktop":
      return "desktop-build";
    case "verify":
      return "verify-failed";
    default:
      return "unknown";
  }
}

interface Step {
  title: string;
  /** Its fixed name in the install report. */
  stage: InstallStage;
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
/** A line the kit's install writes for each file it changes (kit/lib/install.ts). */
const KIT_FILE_LINE = /^(Created|Updated|Deleted) |^Made .* owner-only/;
const STATUS_COMMAND = `node --experimental-strip-types --no-warnings ${KIT_CLI} status`;

export async function runSetup(options: SetupOptions, deps: SetupDeps): Promise<boolean> {
  const { log, home, repoDir } = deps;
  const secrets: string[] = [];
  const redact = (text: string) => secrets.reduce((out, secret) => out.split(secret).join("[owner key]"), text);
  const showPath = (path: string) => (path.startsWith(home) ? `~/${relative(home, path)}` : relative(repoDir, path) || path);
  const view = deps.view ?? plainView(log);
  const say = (line: string) => view.say(line);
  // Anything that takes over the terminal (a question, `wrangler login`) first stops the view redrawing over it.
  const prompt: Prompter = {
    ask: (question) => {
      view.interrupt();
      return deps.prompt.ask(question);
    },
    askSecret: (question) => {
      view.interrupt();
      return deps.prompt.askSecret(question);
    },
  };
  const run: CommandRunner = (command) => {
    if (command.interactive) view.interrupt();
    return deps.run(command);
  };

  const state: {
    api: string;
    accountId: string | undefined;
    ownerKey: string | undefined;
    /** A key generated in this run and set on the Worker, not yet shown. */
    unshownKey: string | undefined;
    /** A key generated in this run, which the Worker may not know for a few seconds yet. */
    freshKey: string | undefined;
    /** The desktop app's build failed in this run (an older copy may still be installed). */
    desktopFailed: boolean;
    /** The desktop app holds a working sign-in and pass after this run. */
    desktopSignedIn: boolean;
    /** The kit was installed into Codex in this run, so the summary repeats its one-time /hooks step. */
    codexInstalled: boolean;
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
    freshKey: undefined,
    desktopFailed: false,
    desktopSignedIn: false,
    codexInstalled: false,
    templateConfig: undefined,
    seeded: undefined,
    commit: undefined,
  };

  const cf = wrangler({ run, repoDir, accountId: () => state.accountId });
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
    const result = await run({ command: opener, args: [url], cwd: repoDir }).catch(() => undefined);
    return result !== undefined && (result.code === 0 || deps.platform === "win32");
  };

  const showKey = (key: string) => view.ownerKey(key);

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
        const settling = key === state.freshKey && error instanceof OwnerApiError && [401, 404, 503].includes(error.status);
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
    if (options.agent && !deps.keyPage)
      throw new Hinted(
        "Setup needs your owner key, and there's no way to ask for it without it passing through the agent.",
        "Run `npm run setup` (or `npm run setup -- --join`) in your own terminal for this step.",
        "needs-terminal",
      );
    if (options.agent && deps.keyPage) {
      say("ACTION NEEDED (person): your browser is opening a page on this machine. Paste your owner key there and press Connect.");
      say("The key goes from that page straight to setup; it never appears here. Waiting up to 15 minutes…");
    }
    const key = (
      options.agent && deps.keyPage
        ? await deps.keyPage.ask()
        : await prompt.askSecret("  Paste your owner key (from your password manager; input is hidden): ")
    ).trim();
    if (!key)
      throw new Hinted(
        "No owner key was entered.",
        "Find it in your password manager. Lost it? Run `npm run setup -- --reset-owner-key` on the machine you deploy from.",
        "owner-key-not-entered",
      );
    secrets.push(key);
    return key;
  };

  const installStep = (): Step => ({
    title: "Install into your coding agents",
    stage: "install-kit",
    hint: "Fix the file named above (it is left untouched), then run setup again.",
    plan: [
      `Install hooks, instructions, department agents and the MCP server into: ${engines().join(", ")}${options.engines ? " (from --engines)" : " (detected)"}.`,
      `Copy the kit's runtime to ~/.agent-economy/kit, so moving or deleting this clone breaks nothing.`,
    ],
    run: async () => {
      const chosen = engines();
      say(`Engines: ${chosen.join(", ")}${options.engines ? " (from --engines)" : " (detected on this machine; override with --engines)"}`);
      view.engines(chosen, "linking");
      // The files the kit writes are listed in plain output; the drawn view counts them under the engine tiles.
      install({ home, engines: chosen, api: state.api, log: (line) => (KIT_FILE_LINE.test(line) ? view.detail(line) : say(line)) });
      view.engines(chosen, "connected");
      if (chosen.includes("codex")) {
        say(CODEX_TRUST_NOTE);
        state.codexInstalled = true;
      }
    },
  });

  const nodeStep = (withNpm: boolean): Step => ({
    title: withNpm ? "Check Node and install dependencies" : "Check Node",
    stage: "prerequisites",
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
      const result = await run({ command: "npm", args: ["install"], cwd: repoDir });
      if (result.code !== 0)
        throw new Hinted(
          new CommandFailed("`npm install`", result).message,
          "Check your internet connection, then run `npm install` yourself to see the full error.",
          "dependencies",
        );
      say("Dependencies installed.");
    },
  });

  const desktopStep = (): Step => ({
    title: "Desktop app (optional)",
    stage: "desktop",
    hint: "The back office and your agents are set up either way. Fix what's named above and run `npm --prefix desktop run install-app`, or run setup again.",
    plan: desktopPlan(deps.platform, options.desktop ?? "no"),
    // Optional: a failed build is reported, never fatal, so Finish still prints the login link.
    run: async () => {
      try {
        await installDesktop({
          run,
          prompt,
          say,
          repoDir,
          home,
          platform: deps.platform,
          interactive: deps.stdoutIsTTY,
          choice: options.desktop ?? "no",
          api: state.api,
        });
      } catch (e) {
        state.desktopFailed = true;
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
      stage: "home-folder",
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

  /** The app is signed in when it holds a read token for this back office that lasts another month, and a pass it still takes. */
  const DESKTOP_GRANT_MARGIN = 30 * 86400 * 1000;
  const desktopSignInStep = (): Step => ({
    title: `Sign ${DESKTOP_APP} in`,
    stage: "desktop",
    hint: `Run setup again; until then ${DESKTOP_APP} asks for your owner key once, the first time you approve from it, and keeps its own pass after that.`,
    plan: [
      `If ${DESKTOP_APP} is installed: give it its own token to read your queue and its pass to Approve, Deny and answer runs ` +
        "(nothing else: no keys, machines or settings), minted with the owner key setup holds in memory and saved in the app's own " +
        "tokens.json (owner-only). Kept as they are while they still work. The owner key is never saved.",
    ],
    run: async () => {
      if (deps.platform !== "darwin" || !installedDesktopApp(home)) return say(`Skipped: ${DESKTOP_APP} isn't installed on this Mac.`);
      const held = desktopSignIn(home, state.api);
      const grantOk =
        held.grant !== undefined && (held.grant.expiresAt === null || held.grant.expiresAt > Date.now() + DESKTOP_GRANT_MARGIN);
      const passOk = held.pass !== undefined && (await appPassWorks(state.api, held.pass.token)) === true;
      if (grantOk && passOk) {
        state.desktopSignedIn = true;
        return say(`${DESKTOP_APP} is already signed in, with its pass to decide; kept as it is.`);
      }
      // An agent's run asks only through its key page; otherwise a terminal must be there to ask on.
      const canAsk = options.agent === true ? deps.keyPage !== undefined : deps.stdoutIsTTY;
      if (!state.ownerKey && !canAsk)
        return say(
          `${DESKTOP_APP} has no pass to decide with yet. It asks for your owner key once, the first time you approve from it, ` +
            "and keeps its own pass after that (or run setup in a terminal).",
        );
      if (!state.ownerKey) say(`${DESKTOP_APP} needs its pass to decide; the owner key mints it (it is not saved).`);
      state.ownerKey ??= await askOwnerKey();
      const key = state.ownerKey;
      try {
        const grant = grantOk
          ? undefined
          : // REST only, like the app's own sign-in: MCP refuses it, so it reaches none of an assistant's tools.
            await mintKitToken(state.api, key, `${DESKTOP_APP} on ${label}`, { restOnly: true }).then((t) => ({
              accessToken: t.accessToken,
              expiresAt: t.expiresAt,
              scopes: ["mirror:read", "mirror:write"],
              resource: `${state.api}/v1`,
            }));
        const pass = passOk ? undefined : { token: await mintAppPass(state.api, key, label), origin: state.api };
        signDesktopIn(home, { ...(grant ? { grant } : {}), ...(pass ? { pass } : {}) });
        state.desktopSignedIn = true;
      } catch (e) {
        // Optional, like the app itself: everything else is set up, and the app can still sign in on its own.
        say(`${DESKTOP_APP} wasn't signed in: ${e instanceof OwnerApiError ? e.message : e instanceof Error ? e.message : String(e)}`);
        return say(`It asks for your owner key once, the first time you approve from it, and keeps its own pass after that.`);
      }
      say(
        `Signed ${DESKTOP_APP} in: it reads your queue and can Approve, Deny and answer runs, and nothing else. ` +
          "You'll see its pass under Connections on your approval page, where you can switch it off.",
      );
    },
  });

  /** The app's install (when asked for) and its sign-in (whenever it is or will be installed on this Mac). */
  const desktopSteps = (): Step[] => {
    const building = options.desktop !== undefined && options.desktop !== "no";
    const signIn = deps.platform === "darwin" && (building || installedDesktopApp(home) !== undefined);
    return [...(building ? [desktopStep()] : []), ...(signIn ? [desktopSignInStep()] : [])];
  };

  /** The last step, after Finish (so a failing check never costs the sign-in link): the install works, as the doctor sees it. */
  const verifySteps = (): Step[] => {
    const verify = deps.verify;
    if (!verify) return [];
    const wantsDesktop = deps.platform === "darwin" && options.desktop === "yes";
    return [
      {
        title: "Check the install",
        stage: "verify",
        hint: "Fix the first failing check above, then run `npm run doctor` (or setup again).",
        plan: [
          "Run the doctor's checks: Node, the kit token, the back office answering and accepting it, and each engine's hooks and mirror MCP entry.",
          ...(wantsDesktop ? [`Check the desktop app is in ~/Applications.`] : []),
        ],
        run: async () => {
          const result = await verify();
          for (const line of result.lines) say(line);
          if (!result.ok)
            throw new Hinted(
              "The install check found a problem (marked FAIL above).",
              "Fix the first FAIL above, then run `npm run doctor` again.",
              "verify-failed",
            );
          // The desktop app is optional: missing, it's a note, never a failed install.
          if (wantsDesktop && (state.desktopFailed || !installedDesktopApp(home)))
            say(
              "Note: the desktop app wasn't installed (its build didn't finish; see the Desktop app step above). " +
                "Everything else works without it; `npm --prefix desktop run install-app` shows the full error.",
            );
        },
      },
    ];
  };

  const finishLines = () => [
    "Start a new Claude Code, Codex or OpenCode session: it starts as Employee 0 with your memory loaded.",
    `Check this machine any time: ${STATUS_COMMAND}`,
    "Connect another machine: clone this repository there and run `npm run setup -- --join`.",
  ];

  const deploySteps: Step[] = [
    nodeStep(true),
    {
      title: "Sign in to Cloudflare",
      stage: "cloudflare-signin",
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
            "cloudflare-signin",
          );
        if (!user) {
          if (options.agent)
            say("ACTION NEEDED (person): sign in to Cloudflare in the browser window that opens, then allow wrangler's access.");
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
        state.accountId = await chooseAccount(user.accounts, prompt, say, !options.agent);
      },
    },
    {
      title: "Create or reuse the database and key-value store",
      stage: "storage",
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
            "invalid-config",
          );
        let template: unknown;
        try {
          template = parseJsonc(readFileSync(templatePath, "utf8"));
        } catch {
          throw new Hinted(
            `${TEMPLATE_CONFIG} is not valid JSONC.`,
            "Restore it with `git checkout worker/wrangler.jsonc` and run setup again.",
            "invalid-config",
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
            "invalid-config",
          );
        }
        state.templateConfig = filled;
        writeFileSync(join(repoDir, LOCAL_CONFIG), localConfigText(filled));
        say(`Wrote ${LOCAL_CONFIG} (git-ignored; setup rewrites it each run).`);
      },
    },
    {
      title: "Apply database migrations and deploy the back office",
      stage: "deploy",
      hint: `Run \`npx wrangler deploy --config ${LOCAL_CONFIG}\` yourself to see the full output, then run setup again.`,
      plan: [`Apply the database migrations remotely, then deploy the Worker, both with --config ${LOCAL_CONFIG}.`],
      run: async () => {
        say("Applying database migrations…");
        try {
          await cf.applyMigrations(databaseNameOf(state.templateConfig ?? {}));
        } catch (error) {
          if (isNetworkError(error)) throw error;
          throw new Hinted(
            error instanceof Error ? error.message : String(error),
            `Run \`npx wrangler d1 migrations apply DB --remote --config ${LOCAL_CONFIG}\` yourself to see the full output, then run setup again.`,
            "migrations",
          );
        }
        say("Deploying the Worker (this can take a minute)…");
        const url = await view.busy("deploying", cf.deploy(state.commit ? { DEPLOYED_COMMIT: state.commit } : {}));
        if (!url)
          throw new Hinted(
            "The Worker deployed, but wrangler did not report its URL.",
            "If your Cloudflare account has no workers.dev subdomain yet, open Workers & Pages in the Cloudflare dashboard once to create one, then run setup again.",
            "workers-subdomain",
          );
        state.api = url;
        say(`Deployed to ${url}`);
      },
    },
    {
      title: "Set the owner key",
      stage: "owner-key",
      hint: "Run setup again; if it keeps failing, check `npx wrangler secret list --config worker/wrangler.local.jsonc`.",
      plan: [
        options.resetOwnerKey
          ? "Generate a NEW owner key and store its SHA-256 as the OWNER_KEY_HASH secret (--reset-owner-key: the old key, and every session, kit token and connector it granted, stops working)."
          : "Generate an owner key and store its SHA-256 as the OWNER_KEY_HASH secret, unless one is already set (rerun with --reset-owner-key to replace it).",
        options.agent
          ? "The key itself is never written to disk or shown here: you save it from a one-time page in your browser, before it goes live."
          : "The key itself is never written to disk; you see it once, at the end.",
      ],
      run: async () => {
        const existing = await cf.secretNames();
        if (existing.includes(OWNER_KEY_SECRET) && !options.resetOwnerKey) {
          say("An owner key is already set; keeping it (rerun with --reset-owner-key to replace it).");
          return;
        }
        const viaPage = options.agent === true && deps.keyPage !== undefined;
        if (!deps.stdoutIsTTY && !options.printKey && !viaPage)
          throw new Hinted(
            "Setup needs to show you a new owner key, but its output isn't going to a terminal.",
            "Run npm run setup in your own terminal: the owner key must not land in an agent's transcript. (For CI, pass --print-key.)",
            "needs-terminal",
          );
        const key = generateOwnerKey();
        secrets.push(key);
        if (viaPage && deps.keyPage) {
          // Shown and saved before it goes live, so a person who never gets to the page leaves the old state untouched.
          say("ACTION NEEDED (person): your browser is opening a page on this machine that shows your new owner key.");
          say('Save it in your password manager, then press "I saved it" on that page. It never appears here. Waiting up to 15 minutes…');
          await deps.keyPage.show(key);
          say("You saved the owner key.");
        }
        await cf.putSecret(OWNER_KEY_SECRET, hashOwnerKey(key));
        state.ownerKey = key;
        state.freshKey = key;
        state.unshownKey = viaPage ? undefined : key;
        const seeIt = viaPage ? "You saved it from the page; it won't be shown here." : "You'll see the key once, at the end.";
        say(
          options.resetOwnerKey && existing.includes(OWNER_KEY_SECRET)
            ? "Replaced the owner key; the old one no longer works, and neither do sessions, login links, kit tokens or connectors it approved. " +
                `This machine reconnects now; rerun \`npm run setup -- --join\` on your other machines. ${seeIt}`
            : `Generated your owner key and stored only its hash on the Worker. ${seeIt}`,
        );
      },
    },
    {
      title: "Connect this machine",
      stage: "connect",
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
            "not-answering",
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
      stage: "seed",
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
      stage: "finish",
      hint: "Sign in at the approval page with your owner key.",
      plan: ["Show the owner key once (if a new one was made), then open your approval page in the browser with a one-time sign-in link."],
      run: async () => {
        if (state.unshownKey) {
          showKey(state.unshownKey);
          state.unshownKey = undefined;
        }
        view.blank();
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
        view.blank();
        for (const line of finishLines()) say(line);
      },
    },
    ...verifySteps(),
  ];

  const joinSteps: Step[] = [
    nodeStep(false),
    {
      title: "Find your back office",
      stage: "find-back-office",
      hint: "Use the approval page address from the machine you deployed from (it ends in .workers.dev unless you set a custom domain).",
      plan: [
        options.api
          ? `Check ${normalizeApi(options.api)} answers as an agent-economy back office.`
          : "Ask for your back-office URL and check it answers.",
      ],
      run: async () => {
        if (options.agent && options.api === undefined)
          throw new Hinted(
            "Joining needs your back office's address.",
            "Ask the person for their approval page address (from the machine they deployed from), then run `npm run setup -- --agent --join --api <address>`.",
            "needs-choice",
          );
        const answer =
          options.api ?? (await prompt.ask("  Back-office URL (your approval page, e.g. https://agent-economy.<you>.workers.dev): "));
        state.api = normalizeApi(answer);
        if (!state.api) throw new Error(`"${answer}" is not a URL.`);
        if (!isSecureApi(state.api))
          throw new Hinted(
            `${state.api} is not https. The owner key and this machine's kit token would travel unencrypted.`,
            "Use the https:// address of your back office (http:// works only for localhost or 127.0.0.1).",
          );
        if (!(await checkHealth(state.api)))
          throw new Hinted(
            `${state.api}/v1/health did not answer as an agent-economy back office.`,
            "Use the approval page address from the machine you deployed from (it ends in .workers.dev unless you set a custom domain).",
            "not-answering",
          );
        say(`Found your back office at ${state.api}.`);
      },
    },
    {
      title: "Connect this machine",
      stage: "connect",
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
      stage: "finish",
      hint: "",
      plan: ["Point you at your approval page."],
      run: async () => {
        say(`Your approval page: ${state.api}/`);
        view.blank();
        for (const line of finishLines()) say(line);
      },
    },
    ...verifySteps(),
  ];

  const steps = options.join ? joinSteps : deploySteps;
  const heading = options.join
    ? "agent-economy setup: connect this machine to your back office"
    : "agent-economy setup: deploy your back office and connect this machine";
  if (options.dryRun) {
    log(heading);
    log("Dry run: nothing will be changed. Setup would:");
    steps.forEach((step, index) => {
      log(`  ${index + 1}. ${step.title}`);
      for (const line of step.plan) log(`       ${line}`);
    });
    return true;
  }

  const report = async (stop?: { step: number; stage: InstallStage; errorClass: ErrorClass }) => {
    if (!deps.report) return;
    let chosen: readonly string[] = [];
    try {
      chosen = engines();
    } catch {
      // Engine detection failing is no reason to report less, or to fail.
    }
    await deps
      .report({
        mode: options.join ? "join" : "deploy",
        ok: stop === undefined,
        failedStep: stop?.step ?? 0,
        steps: steps.length,
        stage: stop?.stage ?? "none",
        errorClass: stop?.errorClass ?? "none",
        via: options.agent ? "agent" : "terminal",
        engines: chosen,
      })
      .catch(() => undefined);
  };

  view.open(heading);

  if (deps.notice?.length) {
    view.blank();
    for (const line of deps.notice) say(line);
  }

  // A first deploy (or --reset-owner-key) ends by showing a new owner key, which only a terminal may see. Say so before
  // signing in to Cloudflare or deploying anything, so a setup started by an agent stops at once instead of halfway.
  // The check in "Set the owner key" stays as the backstop for a clone that lost its local config.
  const keyViaPage = options.agent === true && deps.keyPage !== undefined;
  if (
    !options.join &&
    !deps.stdoutIsTTY &&
    !options.printKey &&
    !keyViaPage &&
    (options.resetOwnerKey || !existsSync(join(repoDir, LOCAL_CONFIG)))
  ) {
    log(FIRST_RUN_IN_TERMINAL);
    log("An agent can run it with `npm run setup -- --agent` instead: the key then shows in your browser, never in the agent's output.");
    await report({ step: 0, stage: "preflight", errorClass: "needs-terminal" });
    return false;
  }

  // Setup deploys this checkout and installs the kit from it: a stale branch would roll both back. Checked before anything
  // changes; joining checks only against origin, as it deploys nothing.
  if (deps.git) {
    const fresh = await checkFreshness({
      git: deps.git,
      repoDir,
      log: (line) => view.note(line),
      action: options.join ? "Installing the kit" : "Deploying the back office and installing the kit",
      command: options.join ? "npm run setup -- --join" : "npm run setup",
      upstream: true,
      liveCommit: options.join ? undefined : deps.liveCommit,
      ask: deps.stdoutIsTTY && !options.agent ? (question) => prompt.ask(question) : undefined,
      allowStale: options.allowStale === true,
    });
    if (!fresh.ok) {
      await report({ step: 0, stage: "preflight", errorClass: "stale-checkout" });
      return false;
    }
    state.commit = fresh.commit;
  }

  for (const [index, step] of steps.entries()) {
    view.step(index + 1, steps.length, step.title);
    try {
      await step.run();
      view.stepDone();
    } catch (error) {
      const message = redact(error instanceof Error ? error.message : String(error));
      const hint = redact(error instanceof Hinted ? error.hint : step.hint);
      view.stopped({ step: index + 1, total: steps.length, title: step.title, message, hint });
      // A new key is already live on the Worker: don't lose it.
      if (state.unshownKey) {
        showKey(state.unshownKey);
        state.unshownKey = undefined;
      }
      await report({ step: index + 1, stage: step.stage, errorClass: classifyError(error, step.stage) });
      return false;
    }
  }
  // A person at a terminal on a Mac sees the app open, signed in, on its welcome; an agent's or a script's run opens nothing.
  const opening =
    state.desktopSignedIn && deps.platform === "darwin" && deps.stdoutIsTTY && options.agent !== true
      ? installedDesktopApp(home)
      : undefined;
  view.done(state.api, opening && deps.openApp ? DESKTOP_APP : undefined, state.codexInstalled ? [CODEX_TRUST_TODO] : []);
  if (opening) deps.openApp?.(opening);
  await report();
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

/** With several Cloudflare accounts, asks which one to use (or, with no one to ask, says how to name it). */
async function chooseAccount(accounts: readonly Account[], prompt: Prompter, say: (line: string) => void, canAsk: boolean) {
  if (accounts.length <= 1) return accounts[0]?.id;
  if (!canAsk)
    throw new Hinted(
      `Your Cloudflare login has ${accounts.length} accounts, and setup needs to know which one hosts the back office: ${accounts.map((a) => `${a.name} (${a.id})`).join("; ")}.`,
      "Ask the person which account to use, then run setup again with CLOUDFLARE_ACCOUNT_ID set to its id (setup remembers it after that).",
      "needs-choice",
    );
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
