// The way agents check Life Journey: their own copy, like their own browser for
// a website. It never touches the owner's screen, browser, T3 Code, Finder,
// sign-ins or back office.
//
//   npm run test:agent                      # screenshots go to a new temp folder
//   npm run test:agent -- --out=/tmp/shots  # or one you name (never inside the repository)
//   npm run test:agent -- --keep            # keep the temp folder (data, logs) too
//
// It starts a throwaway back office (`wrangler dev` with a temp D1, as
// `npm run test:system` does) seeded with synthetic runs, a brief and
// proposals; launches the app with --agent-test (shared/agent-test.ts): hidden
// windows, no Dock or menu-bar icon, a temp profile and HOME, the synthetic
// `t3` (test/e2e/fake-t3.ts), every request held to this machine and every
// hand-off (links, the sign-in browser, Finder, the clipboard, dialogs)
// written to a log instead of reaching the OS. Then it walks through what the
// owner does, signing in against the local back office the way a browser
// would, checks each step and the hand-off log, saves screenshots and tears
// everything down. Exit 0: every check passed; 1: a check failed; 2: it
// couldn't run (no Electron binary or no wrangler), reported as NOT RUN.
//
// Only the owner checks a real install: the menu bar, launch at login and the keychain.

import { spawn, type ChildProcess } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { argv, env, exit } from "node:process";
import { _electron as electron, type ElectronApplication, type Page } from "playwright-core";
import { z } from "zod";
import {
  AGENT_TEST_FLAG,
  electronArgs,
  HANDOFF_LOG,
  parseHandOffs,
  REFUSED_EXIT,
  strictlyInside,
  type HandOff,
} from "../src/shared/agent-test.ts";
import { externalTarget } from "../src/shared/open.ts";

const HERE = resolve(import.meta.dirname, "..");
const REPO = resolve(HERE, "..");
const ELECTRON = join(HERE, "node_modules", ".bin", "electron");
const WRANGLER = join(REPO, "node_modules", ".bin", "wrangler");
const WORKER_CONFIG = join(REPO, "worker", "wrangler.jsonc");
const FAKE_T3 = join(HERE, "test", "e2e", "fake-t3.ts");
const fakeEngine = (e: "claude" | "codex") => join(HERE, "test", "e2e", `fake-${e}.ts`);
const KEEP = argv.includes("--keep");

// ------------------------------------------------------------------ report

const results: { name: string; ok: boolean; detail: string }[] = [];
function check(name: string, ok: boolean, detail = ""): boolean {
  results.push({ name, ok, detail });
  console.log(`${ok ? "  ok  " : "  FAIL"}  ${name}${detail ? ` (${detail})` : ""}`);
  return ok;
}
function notRun(reason: string): never {
  console.log(`NOT RUN: ${reason}`);
  teardown();
  exit(2);
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: () => Promise<T | undefined> | T | undefined, timeoutMs: number, everyMs = 250): Promise<T | undefined> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const got = await what();
    if (got !== undefined) return got;
    await wait(everyMs);
  }
  return undefined;
}

// ------------------------------------------------------------------ folders

// Declared before anything can call notRun, which tears the back office down.
let worker: ChildProcess | undefined;
let workerLog = "";

const realRepo = realpathSync(REPO);
const tempRoot = realpathSync(tmpdir());
const outArg = argv.find((a) => a.startsWith("--out="));
const OUT = resolve(outArg ? outArg.slice("--out=".length) : mkdtempSync(join(tempRoot, "life-journey-agent-shots-")));
mkdirSync(OUT, { recursive: true });
if (strictlyInside(realpathSync(OUT), realRepo) || realpathSync(OUT) === realRepo) {
  console.error("--out must be outside the repository: screenshots never go into git.");
  exit(1);
}
const work = realpathSync(mkdtempSync(join(tempRoot, "life-journey-agent-")));
const home = join(work, "home");
const dataDir = join(work, "data");
const state = join(work, "wrangler-state");
const wranglerHome = join(work, "wrangler-home");
for (const d of [home, dataDir, state, wranglerHome, join(home, "project"), join(home, "agent-test")]) mkdirSync(d, { recursive: true });
const reportFile = join(home, "agent-test", "report.md");
writeFileSync(reportFile, "# Synthetic report\n");

if (!existsSync(ELECTRON)) notRun("Electron isn't installed; run `npm --prefix desktop ci` first.");
if (!existsSync(WRANGLER)) notRun("wrangler isn't installed; run `npm ci` in the repository first.");

// ------------------------------------------------------------ back office

const ownerKey = randomBytes(32).toString("base64url");
/** A synthetic Sentry integration secret, so a signed issue delivery files an error-report run. */
const hookSecret = randomBytes(24).toString("base64url");

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.on("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const a = server.address();
      const port = typeof a === "object" && a ? a.port : 0;
      server.close(() => done(port));
    });
  });
}

function runQuiet(cmd: string, args: string[], extra: NodeJS.ProcessEnv): Promise<{ code: number; out: string }> {
  return new Promise((done) => {
    const child = spawn(cmd, args, { cwd: REPO, env: extra, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (c: Buffer) => (out += c.toString("utf8")));
    child.stderr.on("data", (c: Buffer) => (out += c.toString("utf8")));
    child.on("close", (code) => done({ code: code ?? 1, out }));
  });
}

async function startBackOffice(): Promise<string> {
  const envFile = join(work, "dev.vars");
  writeFileSync(
    envFile,
    `OWNER_KEY_HASH=${createHash("sha256").update(ownerKey, "utf8").digest("hex")}\nSENTRY_WEBHOOK_SECRET=${hookSecret}\n`,
    { mode: 0o600 },
  );
  // Wrangler keeps preferences and logs under HOME: give it the temp folder.
  const wenv = {
    ...env,
    CI: "1",
    WRANGLER_SEND_METRICS: "false",
    HOME: wranglerHome,
    XDG_CONFIG_HOME: join(wranglerHome, ".config"),
    WRANGLER_LOG_PATH: join(work, "wrangler-logs"),
  };
  const migrated = await runQuiet(
    WRANGLER,
    ["d1", "migrations", "apply", "DB", "--local", "--persist-to", state, "--config", WORKER_CONFIG],
    wenv,
  );
  if (migrated.code !== 0) notRun(`the local D1 didn't migrate:\n${migrated.out.slice(-800)}`);
  const port = await freePort();
  const api = `http://127.0.0.1:${port}`;
  worker = spawn(
    WRANGLER,
    [
      "dev",
      "--config",
      WORKER_CONFIG,
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--persist-to",
      state,
      "--env-file",
      envFile,
      "--local",
    ],
    { cwd: REPO, env: wenv, stdio: ["ignore", "pipe", "pipe"], detached: true },
  );
  worker.stdout?.on("data", (c: Buffer) => (workerLog += c.toString("utf8")));
  worker.stderr?.on("data", (c: Buffer) => (workerLog += c.toString("utf8")));
  const up = await until(
    async () => {
      const r = await fetch(`${api}/v1/health`).catch(() => undefined);
      return r?.ok ? true : undefined;
    },
    120_000,
    1000,
  );
  if (!up) notRun(`wrangler dev didn't answer at ${api}:\n${workerLog.split("\n").slice(-20).join("\n")}`);
  return api;
}

const Json = z.record(z.string(), z.unknown());
async function call(api: string, method: string, path: string, auth: string, body?: unknown): Promise<Record<string, unknown>> {
  const r = await fetch(`${api}${path}`, {
    method,
    headers: { authorization: auth, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const parsed = Json.safeParse(await r.json().catch(() => ({})));
  if (!r.ok) throw new Error(`${method} ${path} answered ${r.status}`);
  return parsed.success ? parsed.data : {};
}
const RunOut = z.object({ run: z.object({ id: z.string() }) });
const ProposalOut = z.object({ proposal: z.object({ id: z.string() }) });

interface Seeded {
  errorRunId: string;
  /** A brief that already ran today, so waking must not start it again. */
  ranBriefJob: string;
  questionRunId: string;
  /** A second waiting run, for full context, Ask and Send answer (the first one is moved to tomorrow by the hover check). */
  askRunId: string;
  threadUrl: string;
  approveId: string;
  denyId: string;
  /** The kit token's header, to read what the back office holds. */
  bearer: string;
  /** This Mac's pass as setup mints it with the owner key, and its id in Connections. */
  setupPass: string;
  setupPassId: string;
}

/** Synthetic runs, a brief and two proposals, written the way agents write them. */
async function seed(api: string): Promise<Seeded> {
  const kit = z
    .object({ accessToken: z.string() })
    .parse(await call(api, "POST", "/v1/owner/kit-token", `Owner ${ownerKey}`, { label: "agent-test" }));
  const bearer = `Bearer ${kit.accessToken}`;
  const threadUrl = "t3-thread://v2/fake/synthetic-question";
  const question = RunOut.parse(
    await call(api, "POST", "/v1/mirror/runs", bearer, {
      agent: "employee-0",
      status: "needs_decision",
      job: "synthetic-question",
      summary: "A synthetic run that needs the owner.",
      needsDecision: "Ship the synthetic widget today or tomorrow?",
      threadUrl,
    }),
  ).run.id;
  const askRun = RunOut.parse(
    await call(api, "POST", "/v1/mirror/runs", bearer, {
      agent: "employee-0",
      status: "needs_decision",
      job: "synthetic-ask",
      summary: "A second synthetic run that needs the owner.",
      needsDecision: "Paint the synthetic gadget red or blue?",
      threadUrl: "t3-thread://v2/fake/synthetic-ask",
    }),
  ).run.id;
  const done = RunOut.parse(
    await call(api, "POST", "/v1/mirror/runs", bearer, {
      agent: "employee-0",
      status: "done",
      job: "synthetic-report",
      summary: "Wrote the synthetic report to ~/agent-test/report.md and posted https://example.com/synthetic-report",
    }),
  ).run.id;
  await call(api, "POST", "/v1/mirror/briefs", bearer, {
    runId: done,
    kind: "digest",
    title: "Morning brief · synthetic",
    body: "# Morning brief\n\n## Today\n\n- **10:00** A synthetic meeting\n\n## Journal\n\n1. What would make today feel finished?\n",
  });
  const propose = async (body: string) =>
    ProposalOut.parse(
      await call(api, "POST", "/v1/mirror/memories", bearer, { namespace: "self", type: "preference", body, source: "agent-test" }),
    ).proposal.id;
  // One synthetic integration, reported the way the kit's hooks report one.
  await call(api, "POST", "/v1/mirror/integrations", bearer, {
    machine: "agent-test",
    sources: [
      {
        source: "claude-code",
        integrations: [{ app: "example-notes", name: "Example Notes", kind: "mcp", status: "ok", lastUsedAt: new Date().toISOString() }],
      },
    ],
  });
  // Today's run of one scheduled brief: the wake check must leave that one alone.
  await call(api, "POST", "/v1/mirror/runs", bearer, {
    agent: "employee-0",
    status: "running",
    job: "synthetic-night-brief",
    summary: "A synthetic brief that is already running today.",
  });
  // Memory applies at once by default; the walkthrough's Approve and Deny (and the tour's "about you" proposals) are
  // for an owner who opted into reviewing each change, so this back office is switched to that, on its own page.
  const mode = await fetch(`${api}/v1/mirror/memory-mode`, {
    method: "POST",
    headers: { cookie: await ownerSession(api), origin: api, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ mode: "approve" }),
  });
  if (!mode.ok) throw new Error(`couldn't switch memory to approve: HTTP ${mode.status}`);
  const approveId = await propose("Synthetic preference: short answers in the morning.");
  const denyId = await propose("Synthetic preference: no meetings on Fridays.");
  // A new issue from a synthetic Sentry integration, signed the way Sentry signs it.
  const delivery = JSON.stringify({
    action: "created",
    data: {
      issue: {
        id: "1",
        shortId: "SYNTHETIC-1",
        title: "TypeError: synthetic failure",
        culprit: "handler in src/synthetic.ts",
        level: "error",
        count: "1",
        project: { slug: "synthetic-api" },
      },
    },
  });
  const hook = await fetch(`${api}/v1/hooks/sentry`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "sentry-hook-resource": "issue",
      "sentry-hook-signature": createHmac("sha256", hookSecret).update(delivery).digest("hex"),
    },
    body: delivery,
  });
  const filed = z.object({ outcome: z.literal("filed"), runId: z.string() }).parse(await hook.json());
  // The pass setup gives the app, minted the way setup mints it.
  const issued = z
    .object({ pass: z.string(), id: z.string() })
    .parse(await call(api, "POST", "/v1/owner/app-pass", `Owner ${ownerKey}`, { label: "agent-test-mac" }));
  return {
    errorRunId: filed.runId,
    ranBriefJob: "synthetic-night-brief",
    questionRunId: question,
    askRunId: askRun,
    threadUrl,
    approveId,
    denyId,
    bearer,
    setupPass: issued.pass,
    setupPassId: issued.id,
  };
}

/** Whether openWindow can make a window that is open now: past the grace after 00:00 and before 23:58. */
function windowFits(now: Date): boolean {
  const m = now.getHours() * 60 + now.getMinutes();
  return m >= 11 && m <= 23 * 60 + 57;
}

/** A brief window that is open now, in this Mac's time: from 30 minutes ago (past the grace) to an hour from now. */
function openWindow(now: Date): { at: string; until: string } {
  const m = now.getHours() * 60 + now.getMinutes();
  const hhmm = (x: number) => `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;
  return { at: hhmm(Math.max(0, m - 30)), until: hhmm(Math.min(23 * 60 + 59, m + 60)) };
}

// ------------------------------------------------- a browser, played by hand

/** Cookies from a response, merged into the jar. */
function keepCookies(jar: Map<string, string>, r: Response): void {
  for (const line of r.headers.getSetCookie()) {
    const [pair] = line.split(";");
    const at = pair?.indexOf("=") ?? -1;
    if (pair && at > 0) jar.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
  }
}
const cookieHeader = (jar: Map<string, string>) => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");

/**
 * What the owner does in the browser for a sign-in, against the local back
 * office only: the login form with the (throwaway) owner key, then Allow on
 * the consent page, then the redirect to the app's loopback port.
 */
async function playBrowserSignIn(api: string, authorizeUrl: string): Promise<string> {
  const target = new URL(authorizeUrl);
  if (target.origin !== api) throw new Error(`sign-in went to ${target.origin}, not the local back office`);
  const jar = new Map<string, string>();
  const login = await fetch(`${api}/login`, {
    method: "POST",
    redirect: "manual",
    headers: { origin: api, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ key: ownerKey, returnTo: target.pathname + target.search }).toString(),
  });
  keepCookies(jar, login);
  const page = await fetch(authorizeUrl, { redirect: "manual", headers: { cookie: cookieHeader(jar) } });
  keepCookies(jar, page);
  const html = await page.text();
  const handle = /name="handle" value="([^"]*)"/.exec(html)?.[1];
  if (!handle) throw new Error(`no consent form (HTTP ${page.status})`);
  const form = new URLSearchParams({ handle: handle.replaceAll("&amp;", "&"), decision: "approve" });
  for (const m of html.matchAll(/name="scope" value="([^"]+)" checked/g)) if (m[1]) form.append("scope", m[1]);
  const allowed = await fetch(`${api}/authorize`, {
    method: "POST",
    redirect: "manual",
    headers: { origin: api, cookie: cookieHeader(jar), "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  const back = allowed.headers.get("location") ?? "";
  if (!back.startsWith("http://127.0.0.1:")) throw new Error(`consent didn't redirect to the app (HTTP ${allowed.status})`);
  const landed = await fetch(back);
  return `${form.getAll("scope").join(" ")} → HTTP ${landed.status}`;
}

/** The test's own approval-page session, signed in once rather than on every poll. */
let statusCookie = "";

/** A run's answer as the back office holds it, read with the approval page's session. */
async function runDecision(api: string, id: string): Promise<string> {
  await inboxStatus(api, "warm-up").catch(() => "");
  const r = await fetch(`${api}/v1/mirror/runs?ids=${encodeURIComponent(id)}&limit=1`, {
    headers: { cookie: statusCookie, accept: "application/json" },
  });
  const runs = z.object({ runs: z.array(z.object({ id: z.string(), decision: z.string() })) }).parse(await r.json()).runs;
  return runs.find((x) => x.id === id)?.decision ?? "";
}

/** The desktop app passes the owner sees in Connections, as the approval page's session reads them. */
async function appPasses(api: string): Promise<string[]> {
  await inboxStatus(api, "warm-up").catch(() => "");
  const r = await fetch(`${api}/v1/connections`, { headers: { cookie: statusCookie, accept: "application/json" } });
  const all = z.object({ connections: z.array(z.object({ id: z.string(), resource: z.string() })) }).parse(await r.json()).connections;
  return all.filter((c) => c.resource === "app").map((c) => c.id);
}

/** The owner switches a pass off on the approval page. */
async function revokeOnPage(api: string, id: string): Promise<number> {
  await inboxStatus(api, "warm-up").catch(() => "");
  const r = await fetch(`${api}/v1/connections/${encodeURIComponent(id)}/revoke`, {
    method: "POST",
    headers: { cookie: statusCookie, origin: api, accept: "application/json" },
  });
  return r.status;
}

const PassFile = z.object({ decidePass: z.object({ token: z.string(), origin: z.string() }).optional() }).passthrough();
const passOnDisk = () => {
  try {
    return PassFile.parse(JSON.parse(readFileSync(join(dataDir, "tokens.json"), "utf8"))).decidePass?.token;
  } catch {
    return undefined;
  }
};

async function inboxStatus(api: string, id: string): Promise<string> {
  return (await inboxItem(api, id)).status;
}

/** An approval-page session for the test's own reads, signed in once through the login form. */
async function ownerSession(api: string): Promise<string> {
  if (!statusCookie) {
    const login = await fetch(`${api}/login`, {
      method: "POST",
      redirect: "manual",
      headers: { origin: api, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ key: ownerKey, returnTo: "/" }).toString(),
    });
    statusCookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  }
  return statusCookie;
}

/** An inbox item's status and, for a memory, the body it would save. */
async function inboxItem(api: string, id: string): Promise<{ status: string; body?: string }> {
  const cookie = await ownerSession(api);
  // The list holds one status at a time (pending unless asked), so a decided item is looked for under each.
  for (const status of ["pending", "approved", "rejected"]) {
    const r = await fetch(`${api}/v1/mirror/inbox?status=${status}&limit=100`, { headers: { cookie, accept: "application/json" } });
    const items = z
      .object({
        items: z.array(
          z.object({ id: z.string(), status: z.string(), payload: z.object({ body: z.string().optional() }).passthrough().optional() }),
        ),
      })
      .safeParse(await r.json().catch(() => ({})));
    if (!items.success) return { status: `HTTP ${r.status}` };
    const found = items.data.items.find((i) => i.id === id);
    if (found) return { status: found.status, ...(found.payload?.body ? { body: found.payload.body } : {}) };
  }
  return { status: "missing" };
}

// ------------------------------------------------------------------ the app

const handOffs = (): HandOff[] => {
  try {
    return parseHandOffs(readFileSync(join(dataDir, HANDOFF_LOG), "utf8"));
  } catch {
    return [];
  }
};

/**
 * How long a refused launch may take. The first launch of a freshly downloaded Electron waits on macOS's
 * Gatekeeper scan of the whole bundle, which can take minutes on a fresh clone; later launches take seconds.
 */
const FIRST_LAUNCH_MS = 240_000;
const LAUNCH_MS = 30_000;
let launched = false;

/** The app with a setup the mode must refuse; returns its exit code, what it printed, and whether it was killed at the limit. */
function launchRefused(
  args: string[],
  extraEnv: NodeJS.ProcessEnv,
): Promise<{ code: number | null; out: string; timedOut: boolean; limitMs: number }> {
  const limit = launched ? LAUNCH_MS : FIRST_LAUNCH_MS;
  launched = true;
  return new Promise((done) => {
    const child = spawn(ELECTRON, electronArgs(".", AGENT_TEST_FLAG, ...args), {
      cwd: HERE,
      env: { ...env, ...extraEnv },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let timedOut = false;
    child.stdout.on("data", (c: Buffer) => (out += c.toString("utf8")));
    child.stderr.on("data", (c: Buffer) => (out += c.toString("utf8")));
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, limit);
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, out, timedOut, limitMs: limit });
    });
  });
}

/** How a refused launch ended, in words: a kill at the limit is a timeout, not a refusal or a crash. */
const ended = (r: { code: number | null; timedOut: boolean; limitMs: number }) =>
  r.timedOut ? `timed out: killed after ${Math.round(r.limitMs / 1000)} s without exiting` : `exit ${r.code}`;

/** Captures the main window, or the first window whose address starts with `prefix`. */
async function shoot(app: ElectronApplication, name: string, prefix = ""): Promise<string> {
  const png = await app.evaluate(async ({ BrowserWindow }, start) => {
    const win = BrowserWindow.getAllWindows().find((w) =>
      start ? w.webContents.getURL().startsWith(start) : w.webContents.getURL().endsWith("/index.html"),
    );
    return win ? (await win.webContents.capturePage()).toPNG().toString("base64") : "";
  }, prefix);
  const file = join(OUT, `${name}.png`);
  if (png) writeFileSync(file, Buffer.from(png, "base64"));
  return png ? file : "";
}

const Visible = z.array(z.object({ url: z.string(), visible: z.boolean(), focused: z.boolean() }));
async function windowsOnScreen(app: ElectronApplication): Promise<string[]> {
  const all = Visible.parse(
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((w) => ({ url: w.webContents.getURL(), visible: w.isVisible(), focused: w.isFocused() })),
    ),
  );
  return all.filter((w) => w.visible || w.focused).map((w) => w.url);
}

async function main(): Promise<void> {
  console.log(`Life Journey agent test (temp folder ${work}, screenshots ${OUT})`);

  console.log("\nGuardrails");
  const refusedRemote = join(work, "refused-remote");
  mkdirSync(refusedRemote);
  writeFileSync(join(refusedRemote, "settings.json"), JSON.stringify({ backOffice: "https://back-office.example.com" }));
  console.log("  (the first launch on a fresh clone can wait a few minutes on macOS checking the downloaded Electron)");
  const remote = await launchRefused([`--data-dir=${refusedRemote}`], { HOME: home });
  check(
    "refuses a back office that isn't on this machine",
    remote.code === REFUSED_EXIT && /on this machine/.test(remote.out),
    ended(remote),
  );
  // A folder outside the temp folder that nothing could write into even if the guard broke.
  const notTemp = await launchRefused(["--data-dir=/"], { HOME: home });
  check(
    "refuses a data folder outside the temp folder",
    notTemp.code === REFUSED_EXIT && /throwaway folder/.test(notTemp.out),
    ended(notTemp),
  );
  const demoData = join(work, "refused-demo");
  mkdirSync(demoData);
  const demo = await launchRefused([`--data-dir=${demoData}`, "--demo"], { HOME: home });
  check("refuses --demo, which would run the visible app", demo.code === REFUSED_EXIT && /--demo/.test(demo.out), ended(demo));

  console.log("\nBack office");
  const api = await startBackOffice();
  check("a throwaway back office answers on this machine", true, api);
  const seeded = await seed(api);
  check("synthetic runs, a brief and two proposals seeded", true);
  check("a signed Sentry delivery filed an error-report run", seeded.errorRunId === "sentry-SYNTHETIC-1", seeded.errorRunId);

  // What setup writes for the app: its pass, 0600 (the read token comes from the browser sign-in below).
  writeFileSync(join(dataDir, "tokens.json"), JSON.stringify({ decidePass: { token: seeded.setupPass, origin: api } }), { mode: 0o600 });
  // A brief window that opens now needs ten minutes after midnight and a minute before it: wait out the edges.
  while (!windowFits(new Date())) {
    console.log("  (waiting for the clock to leave midnight's edge, so a brief window can be open now)");
    await wait(30_000);
  }
  writeFileSync(
    join(dataDir, "settings.json"),
    JSON.stringify({
      backOffice: api,
      github: false,
      arrival: "off",
      doIt: "t3code",
      agentProject: join(home, "project"),
      companion: true,
      // The first walkthrough is the app as it is after the tour; the tour has its own walkthrough below.
      tour: { welcomed: true, steps: { ai: "done", apps: "done", about: "done", proof: "done", brief: "done" } },
      // Two briefs whose windows are open now: one missed today (started on launch), one already running (left alone).
      wakeBrief: true,
      wakeBriefs: [
        { job: "synthetic-morning-brief", title: "Synthetic morning brief", ...openWindow(new Date()) },
        { job: seeded.ranBriefJob, title: "Synthetic night brief", ...openWindow(new Date()) },
      ],
    }),
  );

  console.log("\nThe app, hidden");
  const app = await electron.launch({
    executablePath: ELECTRON,
    cwd: HERE,
    args: electronArgs(".", AGENT_TEST_FLAG, `--data-dir=${dataDir}`, `--t3-bin=${FAKE_T3}`),
    env: {
      ...env,
      HOME: home,
      FAKE_T3_STATE: join(work, "t3.json"),
      FAKE_T3_LATENCY_MS: "200",
      FAKE_T3_SEND_LAG_MS: "500",
      FAKE_T3_REPLY_MS: "1500",
    },
  });
  const errors: string[] = [];
  try {
    const win: Page = await app.firstWindow();
    win.on("pageerror", (e) => errors.push(e.message));
    win.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    await win.waitForSelector(".app, #app", { timeout: 20_000 });
    await wait(1000);

    const shown = await windowsOnScreen(app);
    check("no window is on screen or focused", shown.length === 0, shown.join(", "));
    const os = z.object({ dock: z.boolean(), atLogin: z.boolean(), hotkey: z.boolean(), userData: z.string() }).parse(
      await app.evaluate(({ app: a, globalShortcut }) => ({
        dock: a.dock?.isVisible() ?? false,
        atLogin: a.getLoginItemSettings().openAtLogin,
        hotkey: globalShortcut.isRegistered("Control+Alt+Space"),
        userData: a.getPath("userData"),
      })),
    );
    check("no Dock icon", !os.dock);
    check("not set to launch at login", !os.atLogin);
    check("the owner's quick-add shortcut is left alone", !os.hotkey);
    check("the profile is the throwaway data folder", realpathSync(os.userData) === dataDir, os.userData);
    await shoot(app, "1-signed-out");

    console.log("\nSign in against the local back office");
    await win.locator('[data-signin="backOffice"]').first().click();
    const signInUrl = await until(() => handOffs().find((h) => h.kind === "signIn")?.url, 15_000);
    check("the sign-in browser is a hand-off, not a real browser", !!signInUrl, signInUrl ? new URL(signInUrl).pathname : "none");
    if (signInUrl) {
      const how = await playBrowserSignIn(api, signInUrl).catch((e: unknown) => `failed: ${e instanceof Error ? e.message : String(e)}`);
      check("the login form and consent page complete sign-in", !how.startsWith("failed"), how);
    }
    const queued = await until(
      async () => ((await win.locator(".qi", { hasText: "synthetic widget" }).count()) ? true : undefined),
      30_000,
    );
    check("the queue shows the run that needs a decision", !!queued);
    const queueShot = await shoot(app, "2-queue");

    console.log("\nLive updates (the change feed, no timer)");
    // An agent files a question after the app has loaded: the back office pushes it, and the app shows it within
    // seconds, where the old refresh timer took up to a minute (five while hidden, as here).
    const filedAt = Date.now();
    await call(api, "POST", "/v1/mirror/runs", seeded.bearer, {
      agent: "employee-0",
      status: "needs_decision",
      job: "synthetic-live",
      summary: "A synthetic run filed after launch.",
      needsDecision: "Is the synthetic live update here?",
    });
    const pushed = await until(
      async () => ((await win.locator(".qi", { hasText: "synthetic live update" }).count()) ? true : undefined),
      15_000,
    );
    check("a run filed after launch shows without a refresh, pushed by the back office", !!pushed, `${Date.now() - filedAt} ms`);

    console.log("\nHand-offs");
    await win.locator(".qi", { hasText: "synthetic widget" }).first().click();
    const threadButton = win.locator(`[data-open="${seeded.threadUrl}"]`).first();
    if (await threadButton.count()) {
      await threadButton.click();
      // A run's t3-thread:// link reaches the system as T3 Code's own t3code://threads/… link.
      const expected = externalTarget(seeded.threadUrl)?.link;
      const opened = await until(() => handOffs().find((h) => h.kind === "open" && !!expected && h.url === expected), 5000);
      check("the agent's thread link goes to the log, not T3 Code", !!opened);
    } else check("the agent's thread link goes to the log, not T3 Code", false, "no thread link in the detail");
    await shoot(app, "3-detail");

    // Pin floats the window on every workspace; unpinning must not bring a Dock icon back.
    await win.locator('[data-act="pin"]').first().click();
    await wait(400);
    await win.locator('[data-act="pin"]').first().click();
    await wait(400);
    const dockAfterPin = await app.evaluate(({ app: a }) => a.dock?.isVisible() ?? false);
    const onScreenAfterPin = await windowsOnScreen(app);
    check("pin and unpin leave no Dock icon and no window on screen", !dockAfterPin && onScreenAfterPin.length === 0);

    const since = win.locator('[data-act="since"]').first();
    if (await since.count()) await since.click();
    const revealButton = win.locator(".since [data-reveal]").first();
    if (
      await revealButton.waitFor({ timeout: 5000 }).then(
        () => true,
        () => false,
      )
    ) {
      await revealButton.click();
      const revealed = await until(() => handOffs().find((h) => h.kind === "reveal"), 5000);
      check(
        "Show in Finder goes to the log, inside the throwaway HOME",
        !!revealed && revealed.kind === "reveal" && strictlyInside(revealed.path, home),
        revealed?.kind === "reveal" ? revealed.path : "nothing",
      );
    } else check("Show in Finder goes to the log, inside the throwaway HOME", false, "no file listed");
    const linkButton = win.locator('[data-open^="https://example.com/synthetic-report"]').first();
    if (await linkButton.count()) {
      await linkButton.click();
      const opened = await until(
        () => handOffs().find((h) => h.kind === "open" && h.url.startsWith("https://example.com/synthetic-report")),
        5000,
      );
      check("a web link goes to the log, not the browser", !!opened);
    } else check("a web link goes to the log, not the browser", false, "no link listed");

    console.log("\nA brief, answered into a session (synthetic t3)");
    await win.locator("[data-brief]").first().click();
    const draft = win.locator(".reader textarea[data-draft]").first();
    if (
      await draft.waitFor({ timeout: 5000 }).then(
        () => true,
        () => false,
      )
    ) {
      await draft.fill("Synthetic answer: shipping the widget.");
      await win.locator(".reader [data-send]").first().click();
      // The "Sent" toast points at the Sessions bar, so it must never be what takes that click. Watched from the
      // send on, while the toast is up (it goes after 5 s): the toast and the bar showing together, or the drawer
      // having opened by itself (it shouldn't: nothing opens by itself; the peek bar does).
      const seen = { toast: false, bar: false };
      const together = await until(async () => {
        if (await win.locator(".sess.open").count()) return "drawer" as const;
        const toast = await win.locator(".toast").isVisible();
        const bar = await win.locator(".ss-bar").first().isVisible();
        seen.toast ||= toast;
        seen.bar ||= bar;
        return toast && bar ? ("both" as const) : undefined;
      }, 4500);
      let clickDetail = "";
      if (together === "both") {
        // A short limit, so a click held up until the toast goes away counts as blocked; the drawer opening proves it landed.
        const clicked = await win
          .locator(".ss-bar")
          .first()
          .click({ timeout: 1500 })
          .then(
            () => true,
            () => false,
          );
        const opened = clicked && !!(await until(async () => ((await win.locator(".sess.open").count()) ? true : undefined), 3000));
        clickDetail = !clicked ? "the click was blocked" : opened ? "" : "the click landed but the drawer didn't open";
      } else
        clickDetail =
          together === "drawer"
            ? "the drawer opened by itself, so there was no bar to click"
            : !seen.toast
              ? "no toast showed after sending"
              : !seen.bar
                ? "no Sessions bar showed while the toast was up"
                : "the toast and the bar never showed at the same time";
      check("the Sessions bar takes a click while the sent toast shows, and the drawer opens", clickDetail === "", clickDetail);
      if (!(await win.locator(".sess.open").count())) {
        await win.waitForSelector(".ss-bar, .sess.open", { timeout: 15_000 });
        if (!(await win.locator(".sess.open").count())) await win.locator(".ss-bar").first().click();
      }
      const replied = await until(async () => ((await win.locator(".sess.open .ss-msg:not(.ss-you)").count()) ? true : undefined), 20_000);
      check("the answer starts a session and the agent's reply shows", !!replied);
      await shoot(app, "4-session");
      await win.keyboard.press("Escape").catch(() => undefined);
    } else check("the answer starts a session and the agent's reply shows", false, "no answer box in the brief");

    console.log("\nBack and forward");
    await win.keyboard.press("Escape").catch(() => undefined);
    if (await win.locator('[data-act="closebrief"]').count()) await win.locator('[data-act="closebrief"]').first().click();
    const selectedTitle = async () =>
      (await win
        .locator(".qi.sel")
        .first()
        .getAttribute("aria-label")
        .catch(() => null)) ?? "";
    await win.locator(".qi", { hasText: "synthetic widget" }).first().click();
    await win
      .locator(".qi", { hasText: /approvals? in your inbox/i })
      .first()
      .click();
    const second = await selectedTitle();
    await win.keyboard.press("Meta+BracketLeft");
    const wentBack = await until(async () => ((await selectedTitle()).includes("synthetic widget") ? true : undefined), 5000);
    check("Back (⌘[) returns to the item seen before", !!wentBack);
    await win.keyboard.press("Meta+BracketRight");
    const wentForward = await until(async () => (second && (await selectedTitle()) === second ? true : undefined), 5000);
    check("Forward (⌘]) goes to it again", !!wentForward);

    console.log("\nA row's buttons, from hover (narrow queue)");
    // A narrow queue shows a row's buttons only on the selected row; pointing at another row shows them too, and they act on that row.
    const sizeBefore = await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith("/index.html"));
      const was = w?.getSize() ?? [];
      w?.setSize(1040, 820);
      return was;
    });
    await wait(400);
    const hovered = win.locator(".qi:not(.sel)", { hasText: "synthetic widget" }).first();
    await hovered.hover();
    const laterOnHover = hovered.locator("[data-later]");
    const hoverShown = await laterOnHover.waitFor({ state: "visible", timeout: 3000 }).then(
      () => true,
      () => false,
    );
    const narrow = await win.evaluate(() => (document.querySelector(".list")?.clientWidth ?? 9999) <= 540);
    check(
      "hovering an unselected row in a narrow queue shows its buttons",
      hoverShown && narrow,
      narrow ? "narrow queue" : "queue not narrow; resize the test window",
    );
    await shoot(app, "5-hover-buttons");
    const selBefore = await selectedTitle();
    if (hoverShown) {
      // Pressed from the keyboard: Enter on the focused button acts on its row only, and opens nothing for the selected one.
      const opensBefore = handOffs().filter((h) => h.kind === "open").length;
      await laterOnHover.focus();
      await win.keyboard.press("Enter");
      const toast = await until(
        async () => ((await win.getByText(/Back tomorrow morning: .*synthetic widget/i).count()) ? true : undefined),
        5000,
      );
      await wait(300);
      const opensAfter = handOffs().filter((h) => h.kind === "open").length;
      check(
        "Later on an unselected row acts on that row, not the selected one",
        !!toast && (await selectedTitle()) === selBefore && opensAfter === opensBefore,
        opensAfter === opensBefore ? "" : "Enter also opened the selected item's link",
      );
    } else check("Later on an unselected row acts on that row, not the selected one", false, "no buttons on hover");
    await app.evaluate(({ BrowserWindow }, was) => {
      const [w0, h0] = was;
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith("/index.html"));
      if (w && w0 && h0) w.setSize(w0, h0);
    }, sizeBefore);
    await wait(300);

    console.log("\nApprove with the pass setup gave this Mac; Deny, once it's switched off, through /login and a new pass");
    // Each proposal card's buttons name the inbox item they decide.
    const approve = win.locator(`[data-decide="${seeded.approveId}"][data-how="approve"]`);
    const loginPages = () => app.windows().filter((p) => p.url().startsWith(`${api}/login`));
    // Back to the queue: the brief read above may still be open over it.
    await win.keyboard.press("Escape").catch(() => undefined);
    if (await win.locator('[data-act="closebrief"]').count()) await win.locator('[data-act="closebrief"]').first().click();
    await wait(300);
    await win
      .locator(".qi", { hasText: /approvals? in your inbox|proposal/i })
      .first()
      .click()
      .catch(() => undefined);
    const hasButtons = await approve.waitFor({ timeout: 5000 }).then(
      () => true,
      () => false,
    );
    if (hasButtons) {
      await approve.click();
      const approved = await until(async () => ((await inboxStatus(api, seeded.approveId)) === "approved" ? true : undefined), 20_000);
      check("Approve decides with the pass setup wrote, with no sign-in", !!approved && loginPages().length === 0);

      // The owner switches that pass off on the approval page: the next decision falls back to /login, once.
      check("the owner switches the pass off on the approval page", (await revokeOnPage(api, seeded.setupPassId)) === 200);
      const deny = win.locator(`[data-decide="${seeded.denyId}"][data-how="reject"]`);
      if (await deny.count()) {
        await deny.click();
        const loginPage = await until(() => loginPages()[0], 15_000);
        check(
          "with its pass switched off, Deny asks for the back office's own login, in a hidden window",
          !!loginPage && (await windowsOnScreen(app)).length === 0,
        );
        if (loginPage) {
          await loginPage.locator('input[name="key"]').fill(ownerKey);
          await loginPage.locator('button[type="submit"], form button').first().click();
        }
        const rejected = await until(async () => ((await inboxStatus(api, seeded.denyId)) === "rejected" ? true : undefined), 20_000);
        check("the back office has the other proposal rejected after that one sign-in", !!rejected);
        const fresh = await until(() => {
          const p = passOnDisk();
          return p && p !== seeded.setupPass ? p : undefined;
        }, 10_000);
        check("signed in, the app keeps a new pass of its own", !!fresh && /^aep_/.test(fresh));
        const listed = await appPasses(api);
        check("the new pass is listed in Connections, the old one gone", listed.length === 1 && !listed.includes(seeded.setupPassId));
      } else check("Deny falls back to the back office's own login once the pass is off", false, "no Deny button");
      await shoot(app, "5-decided");
    } else {
      console.log("  NOT RUN  Approve and Deny: this build has no inline decide buttons yet");
    }

    await ownerPageWalkthrough(app, win, api, seeded.bearer);

    console.log("\nRemove an integration, then restore it (one call with the app's own token, no sign-in)");
    const loginWindows = () => app.windows().filter((p) => p.url().startsWith(`${api}/login`)).length;
    const loginsBefore = loginWindows();
    const hiddenIn = async () => {
      const r = z
        .object({ integrations: z.array(z.object({ app: z.string(), hidden: z.boolean() })) })
        .parse(await call(api, "GET", "/v1/mirror/integrations?hidden=include", seeded.bearer));
      return r.integrations.find((i) => i.app === "example-notes")?.hidden;
    };
    await win.keyboard.press("Escape").catch(() => undefined);
    const folder = win.locator(".apw", { hasText: "Example Notes" }).first();
    if (
      await folder.waitFor({ timeout: 10_000 }).then(
        () => true,
        () => false,
      )
    ) {
      const signInsBefore = handOffs().filter((h) => h.kind === "signIn").length;
      await folder.hover();
      const remove = folder.locator('[data-hide="example-notes"]');
      const shown = await remove.waitFor({ state: "visible", timeout: 3000 }).then(
        () => true,
        () => false,
      );
      check("hovering an integration shows its Remove button", shown);
      await remove.click();
      const hidden = await until(async () => ((await hiddenIn()) === true ? true : undefined), 20_000);
      check("Remove hides it in the back office", !!hidden);
      check(
        "with no sign-in window",
        loginWindows() === loginsBefore && handOffs().filter((h) => h.kind === "signIn").length === signInsBefore,
      );
      const gone = await until(
        async () => ((await win.locator(".apw", { hasText: "Example Notes" }).count()) === 0 ? true : undefined),
        10_000,
      );
      check("and it leaves the sidebar", !!gone);
      const toggle = win.locator('.rail [data-act="hiddenlist"]').first();
      const hasToggle = await toggle.waitFor({ timeout: 10_000 }).then(
        () => true,
        () => false,
      );
      check("the sidebar shows a Hidden dropdown with the count", hasToggle && /Hidden\s*1/.test(await toggle.innerText()));
      if (hasToggle) await toggle.click();
      check(
        "opening it lists the removed integration with Restore",
        await win
          .locator('.rail [data-restore="example-notes"]')
          .first()
          .waitFor({ timeout: 5000 })
          .then(
            () => true,
            () => false,
          ),
      );
      await win.locator('[data-act="settings"]').first().click();
      const restore = win.locator('.hidlist [data-restore="example-notes"]').last();
      const listed = await restore.waitFor({ timeout: 10_000 }).then(
        () => true,
        () => false,
      );
      check("Connections lists it under Hidden, with Restore", listed);
      check(
        "Connections says plainly what Remove does and how to disconnect for good",
        (await win.getByText(/Remove switches an integration off for your agents/).count()) > 0 &&
          (await win.locator('[data-act="disconnectclaude"]').count()) > 0,
      );
      await shoot(app, "6-hidden");
      if (listed) {
        await restore.click();
        const back = await until(async () => ((await hiddenIn()) === false ? true : undefined), 20_000);
        check("Restore brings it back in the back office", !!back);
      }
      await win.keyboard.press("Escape").catch(() => undefined);
    } else check("hovering an integration shows its Remove button", false, "no Example Notes folder in the sidebar");

    console.log("\nA run's question: full context, Ask in side sessions, and the answer box");
    await win.keyboard.press("Escape").catch(() => undefined);
    await win.locator(".qi", { hasText: "synthetic gadget" }).first().click();
    const ctxButton = win.locator(`[data-ctx="run"][data-iid="${seeded.askRunId}"]`).first();
    if (
      await ctxButton.waitFor({ timeout: 5000 }).then(
        () => true,
        () => false,
      )
    ) {
      await ctxButton.click();
      const loaded = await until(async () => {
        const text =
          (await win
            .locator(".ictx")
            .first()
            .textContent()
            .catch(() => "")) ?? "";
        return text.includes("thread") ? text : undefined;
      }, 10_000);
      check("Full context loads the run's context from the back office", !!loaded, loaded ?? "nothing");
    } else check("Full context loads the run's context from the back office", false, "no Full context button");
    const askKey = `run:${seeded.askRunId}`;
    const T3Threads = z.object({
      threads: z.record(z.string(), z.object({ title: z.string(), messages: z.array(z.object({ text: z.string() })) })),
    });
    const askThreads = () => {
      try {
        return Object.values(T3Threads.parse(JSON.parse(readFileSync(join(work, "t3.json"), "utf8"))).threads).filter((t) =>
          t.title.startsWith("Ask · "),
        );
      } catch {
        return [];
      }
    };
    const askOpen = win.locator(`[data-ask="${askKey}"]`).first();
    if (await askOpen.count()) {
      await askOpen.click();
      await win.locator(`[data-draft="ask:${askKey}"]`).fill("Synthetic question: what does shipping today risk?");
      await win.locator(`[data-ask-send="new"][data-iid="${seeded.askRunId}"]`).click();
      const first = await until(() => (askThreads().length >= 1 ? askThreads() : undefined), 15_000);
      const opening = first?.[0]?.messages[0]?.text ?? "";
      check(
        "Ask starts a side session titled for the item, asking for its context first",
        opening.includes(`get_item_context (kind "run", id "${seeded.askRunId}")`) && opening.includes("what does shipping today risk"),
        first?.[0]?.title ?? "none",
      );
      const answered = await until(
        async () =>
          (
            await win
              .locator(".iask .ctx")
              .first()
              .textContent()
              .catch(() => "")
          )?.trim()
            ? true
            : undefined,
        30_000,
      );
      check("the side session's answer comes back into the item's pane", !!answered);
      // A second Ask while the first may still be working: its own thread, never queued behind the first.
      await win.locator(`[data-ask="${askKey}"]`).first().click();
      if (!(await win.locator(`[data-draft="ask:${askKey}"]`).count())) await win.locator(`[data-ask="${askKey}"]`).first().click();
      await win.locator(`[data-draft="ask:${askKey}"]`).fill("Synthetic second question.");
      await win.locator(`[data-ask-send="new"][data-iid="${seeded.askRunId}"]`).click();
      const second = await until(() => (askThreads().length >= 2 ? askThreads() : undefined), 15_000);
      check("a second Ask starts a second side session", !!second, String(askThreads().length));
      await shoot(app, "6-ask");
    } else check("Ask starts a side session titled for the item, asking for its context first", false, "no Ask button");
    const answerBox = win.locator(`[data-draft="run:${seeded.askRunId}"]`).first();
    if (await answerBox.count()) {
      const logins = app.windows().filter((p) => p.url().startsWith(`${api}/login`)).length;
      await answerBox.fill("Synthetic answer: ship it tomorrow.");
      await win.locator(`[data-answer-run="${seeded.askRunId}"]`).click();
      const sent = await until(
        async () => ((await runDecision(api, seeded.askRunId)) === "Synthetic answer: ship it tomorrow." ? true : undefined),
        20_000,
      );
      check(
        "Send answer records the owner's answer in the back office with the app's pass, no sign-in",
        !!sent && app.windows().filter((p) => p.url().startsWith(`${api}/login`)).length === logins,
      );
      await shoot(app, "7-answered");
    } else check("Send answer records the owner's answer in the back office with the app's pass, no sign-in", false, "no answer box");

    console.log("\nAn error report starts its own session (synthetic t3)");
    const T3State = z.object({
      threads: z.record(z.string(), z.object({ title: z.string(), messages: z.array(z.object({ text: z.string() })) })),
    });
    const triaged = await until(() => {
      try {
        const st = T3State.parse(JSON.parse(readFileSync(join(work, "t3.json"), "utf8")));
        return Object.values(st.threads).find((t) => t.title.includes(seeded.errorRunId));
      } catch {
        return undefined;
      }
    }, 20_000);
    check("a session started for the error-report run, with no click", !!triaged, triaged?.title ?? "none");
    const opening = triaged?.messages[0]?.text ?? "";
    check(
      "its opening names the run and never the error's own text",
      opening.includes(seeded.errorRunId) && !opening.includes("synthetic failure"),
    );

    console.log("\nA missed brief starts once when the Mac wakes (synthetic t3)");
    const briefThreads = (title: string) => {
      try {
        return Object.values(T3State.parse(JSON.parse(readFileSync(join(work, "t3.json"), "utf8"))).threads).filter((t) =>
          t.title.includes(title),
        );
      } catch {
        return [];
      }
    };
    const missed = await until(() => briefThreads("Synthetic morning brief")[0], 20_000);
    check("the missed brief started a session on launch, with no click", !!missed, missed?.title ?? "none");
    const briefOpening = missed?.messages[0]?.text ?? "";
    check(
      "its opening asks the agent to start the scheduled task itself, once",
      briefOpening.includes('"Synthetic morning brief"') &&
        briefOpening.includes("run_scheduled_task_now") &&
        briefOpening.includes("don't start it again"),
    );
    check("the brief that already ran today was left alone", briefThreads("Synthetic night brief").length === 0);
    const notice = await win
      .locator(".notice")
      .first()
      .textContent({ timeout: 5_000 })
      .catch(() => "");
    check("the window says it is starting the brief", notice === "Starting your synthetic morning brief…", notice ?? "");
    await shoot(app, "8-missed-brief");
    // Wake the Mac twice more: the brief must not start again.
    await app.evaluate(({ powerMonitor }) => {
      powerMonitor.emit("resume");
      powerMonitor.emit("unlock-screen");
    });
    await wait(5_000);
    check(
      "waking again doesn't start it a second time",
      briefThreads("Synthetic morning brief").length === 1,
      String(briefThreads("Synthetic morning brief").length),
    );
    const wakeLog = z
      .record(z.string(), z.object({ started: z.boolean(), tries: z.number() }))
      .safeParse(JSON.parse(readFileSync(join(dataDir, "wake-brief.json"), "utf8")));
    check(
      "the app remembers it started today's brief, for after a restart",
      wakeLog.success && wakeLog.data["synthetic-morning-brief"]?.started === true && wakeLog.data["synthetic-morning-brief"]?.tries === 1,
    );

    console.log("\nAfter the walkthrough");
    const after = await windowsOnScreen(app);
    check("still no window on screen", after.length === 0, after.join(", "));
    const blocked = handOffs().filter((h) => h.kind === "blocked");
    check("nothing tried to leave this machine", blocked.length === 0, blocked.map((b) => (b.kind === "blocked" ? b.url : "")).join(", "));
    const real = errors.filter((e) => !/Autofill|DevTools/.test(e));
    check("no errors in the window", real.length === 0, real.slice(0, 3).join(" | "));
    const tokens = readFileSync(join(dataDir, "tokens.json"), "utf8");
    check("the owner key is nowhere in the app's data", !tokens.includes(ownerKey));
    if (queueShot) console.log(`\nScreenshot: ${queueShot}`);
  } finally {
    await app.close().catch(() => undefined);
  }
  await onboardingWalkthrough(api, seeded);
}

/**
 * The owner page (the back office's own `/`) in Life Journey's hardened window: signed out, it shows the back
 * office's own login there; signed in once, it lands on the owner page, that session serves the app's decisions,
 * a link off the back office goes to the browser (the hand-off log), and opening it again needs no second sign-in.
 */
async function ownerPageWalkthrough(app: ElectronApplication, win: Page, api: string, bearer: string): Promise<void> {
  console.log("\nThe owner page, in its own hardened window on the approval page's session");
  const prefix = `${api}/`;
  const onBackOffice = () => app.windows().filter((p) => p.url().startsWith(prefix));
  const at = (p: Page) => new URL(p.url()).pathname;
  const closeIt = async () => {
    await app.evaluate(({ BrowserWindow }, start) => {
      for (const w of BrowserWindow.getAllWindows()) if (w.webContents.getURL().startsWith(start)) w.close();
    }, prefix);
    await until(() => (onBackOffice().length === 0 ? true : undefined), 5000);
  };
  // Start signed out of the approval page's session, so the window has to show the back office's own login.
  await win.evaluate(() => window.lifeJourney.approvalSignOut());
  await win.keyboard.press("Escape").catch(() => undefined);
  const button = win.locator('[data-act="ownerpage"]').first();
  const hasButton = await button.waitFor({ timeout: 5000 }).then(
    () => true,
    () => false,
  );
  check("the main window has an Owner page button", hasButton);
  if (!hasButton) return;
  await button.click();
  const login = await until(() => onBackOffice().find((p) => at(p) === "/login"), 15_000);
  check(
    "signed out, it opens the back office's own login in a hidden window",
    !!login && (await windowsOnScreen(app)).length === 0,
    login ? at(login) : "no window",
  );
  const persistent = await app.evaluate(({ BrowserWindow }, start) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().startsWith(start));
    return w ? w.webContents.session.isPersistent() : true;
  }, prefix);
  const bare = login
    ? await login.evaluate(() => ({
        bridge: "lifeJourney" in window,
        node: typeof Reflect.get(globalThis, "require") !== "undefined" || typeof Reflect.get(globalThis, "process") !== "undefined",
      }))
    : undefined;
  check(
    "the window has no bridge and no Node, on an in-memory session",
    !!bare && !bare.bridge && !bare.node && !persistent,
    bare ? `bridge ${bare.bridge}, node ${bare.node}, persistent ${persistent}` : "no window",
  );
  if (!login) return;
  await login.locator('input[name="key"]').fill(ownerKey);
  await login.locator('button[type="submit"], form button').first().click();
  const page = await until(() => onBackOffice().find((p) => at(p) === "/"), 15_000);
  check("signed in there, it lands on the owner page", !!page);
  if (!page) return;
  await page.waitForLoadState("load").catch(() => undefined);
  await wait(1500);
  const shot = await shoot(app, "6-owner-page", prefix);
  check("the owner page is captured to the screenshots folder", !!shot, shot);
  // An agent asks something while the page is open: the back office's change feed pushes it, and the page shows it
  // within seconds, with no reload (the mark set here survives) and no timer.
  await page.evaluate(() => Reflect.set(window, "agentTestMark", true));
  const askedAt = Date.now();
  await call(api, "POST", "/v1/mirror/runs", bearer, {
    agent: "employee-0",
    status: "needs_decision",
    job: "synthetic-owner-live",
    summary: "A synthetic run filed while the owner page is open.",
    needsDecision: "Did the owner page update by itself?",
  });
  const appeared = await until(
    async () => ((await page.getByText("Did the owner page update by itself?").count()) ? true : undefined),
    15_000,
  );
  const kept = await page.evaluate(() => Reflect.get(window, "agentTestMark") === true);
  check(
    "a question filed while the owner page is open shows there without a reload, pushed by the back office",
    !!appeared && kept,
    appeared ? `${Date.now() - askedAt} ms` : "not shown",
  );
  const counted = await until(
    async () => ((await win.evaluate(async () => (await window.lifeJourney.getState()).connections.approvalSignedIn)) ? true : undefined),
    5000,
  );
  check("that one sign-in counts for Approve, Deny and answers in this app run", !!counted);
  const link = "https://example.com/owner-page-link";
  await page.evaluate((href) => {
    location.href = href;
  }, link);
  const opened = await until(() => handOffs().find((h) => h.kind === "open" && h.url === link), 5000);
  check("a link off the back office goes to the browser (the log), and the window stays home", !!opened && at(page) === "/");
  // A run's thread, as the page draws it: T3 Code's own deep link, handed to the system through main's allowlist.
  const threadLink = await page.evaluate(() => document.querySelector<HTMLAnchorElement>('a[href^="t3code://threads/"]')?.href ?? "");
  const deep = threadLink || "t3code://threads/fake/synthetic-question";
  // The same link may already be in the log from the main window: wait for a new hand-off, not the earlier one.
  const sentBefore = handOffs().filter((h) => h.kind === "open" && h.url === deep).length;
  await page.evaluate((href) => {
    location.href = href;
  }, deep);
  const toT3 = await until(
    () => (handOffs().filter((h) => h.kind === "open" && h.url === deep).length > sentBefore ? true : undefined),
    5000,
  );
  check(
    "a run's T3 Code thread link on the page goes to T3 Code (the log), and the window stays home",
    !!toT3 && at(page) === "/",
    threadLink ? "the link the page drew" : "no thread link drawn; a synthetic one",
  );
  // A link the page opens in a new window, to one of the back office's own pages, loads here, on this session.
  const opensBefore = handOffs().filter((h) => h.kind === "open").length;
  const windowsBefore = app.windows().length;
  await page.evaluate(() => {
    window.open(`${location.origin}/history`, "_blank");
  });
  const inPlace = await until(() => (at(page) === "/history" ? true : undefined), 5000);
  check(
    "a new-window link to the back office's own page loads in this window, not the browser",
    !!inPlace && app.windows().length === windowsBefore && handOffs().filter((h) => h.kind === "open").length === opensBefore,
    at(page),
  );
  await closeIt();
  await button.click();
  const again = await until(() => onBackOffice()[0], 15_000);
  if (again) await again.waitForLoadState("load").catch(() => undefined);
  await wait(500);
  check("opened again in the same app run, it needs no second sign-in", !!again && at(again) === "/", again ? at(again) : "no window");
  check("still no window on screen", (await windowsOnScreen(app)).length === 0);
  await closeIt();
}

/** The memory proposals waiting in the inbox, as the approval page's session reads them. */
async function pendingBodies(api: string): Promise<{ id: string; namespace: string; body: string }[]> {
  await inboxStatus(api, "warm-up").catch(() => "");
  const r = await fetch(`${api}/v1/mirror/inbox?status=pending&limit=100`, {
    headers: { cookie: statusCookie, accept: "application/json" },
  });
  const items = z
    .object({ items: z.array(z.object({ id: z.string(), namespace: z.string(), payload: z.record(z.string(), z.unknown()) })) })
    .parse(await r.json()).items;
  return items.map((i) => ({ id: i.id, namespace: i.namespace, body: typeof i.payload.body === "string" ? i.payload.body : "" }));
}

/**
 * "Show me around", from the welcome to the first brief, on a second hidden copy with a fresh tour. The synthetic
 * `t3` acts on the throwaway back office as an agent would (it files the taught rule, answers a new session from
 * the memory the back office holds, publishes the first brief); the synthetic `claude` and `codex` stand in for
 * step 1. Screenshots of every step go to the screenshots folder, named onboarding-NN-….
 */
async function onboardingWalkthrough(api: string, seeded: Seeded): Promise<void> {
  console.log("\nShow me around: the onboarding tour, start to finish (second hidden copy, fresh tour)");
  const data = join(work, "data-tour");
  const engines = join(work, "engines");
  mkdirSync(data, { recursive: true });
  mkdirSync(engines, { recursive: true });
  // What setup leaves for the app: its sign-ins (copied from the first copy, which signed in), and the folder setup ran in.
  writeFileSync(join(data, "tokens.json"), readFileSync(join(dataDir, "tokens.json")), { mode: 0o600 });
  writeFileSync(
    join(data, "settings.json"),
    JSON.stringify({
      backOffice: api,
      github: false,
      arrival: "off",
      errorTriage: false,
      clone: join(home, "project"),
      // Someone updating, whose sessions already run in T3 Code, so a missed brief has somewhere to start.
      doIt: "t3code",
      agentProject: join(home, "project"),
      // A brief missed today, its window open: due from the first refresh at launch, which runs before the window
      // shows. The tour is on screen from then on, so the app must hold it.
      wakeBrief: true,
      wakeBriefs: [{ job: "synthetic-tour-missed-brief", title: "Synthetic missed brief", ...openWindow(new Date()) }],
    }),
  );
  const t3State = join(work, "t3-tour.json");
  // T3 Code already has setup's folder as a project, so Continue on step 1 meets the real `t3`'s "already exists",
  // which it prints on stdout when run from an app.
  writeFileSync(t3State, JSON.stringify({ next: 1, threads: {}, projects: [join(home, "project")] }));
  // A brand-new Mac: Claude Code is installed (in the throwaway HOME, where its installer puts it), but T3 Code and
  // Codex aren't yet. Step 1 must notice both once they're installed while it's open, with no restart.
  const bin = join(home, ".local", "bin");
  const t3Later = join(home, ".t3", "bin", "t3");
  mkdirSync(bin, { recursive: true });
  symlinkSync(fakeEngine("claude"), join(bin, "claude"));
  const app = await electron.launch({
    executablePath: ELECTRON,
    cwd: HERE,
    args: electronArgs(".", AGENT_TEST_FLAG, `--data-dir=${data}`, `--t3-bin=${t3Later}`),
    env: {
      ...env,
      HOME: home,
      FAKE_T3_STATE: t3State,
      FAKE_T3_LATENCY_MS: "150",
      FAKE_T3_SEND_LAG_MS: "300",
      FAKE_T3_REPLY_MS: "900",
      FAKE_T3_MIRROR: api,
      FAKE_T3_MIRROR_AUTH: seeded.bearer,
      FAKE_ENGINE_STATE_DIR: engines,
    },
  });
  const errors: string[] = [];
  const handOffsIn = (): HandOff[] => {
    try {
      return parseHandOffs(readFileSync(join(data, HANDOFF_LOG), "utf8"));
    } catch {
      return [];
    }
  };
  const Settings = z
    .object({
      agentProject: z.string().default(""),
      agentProvider: z.string().default(""),
      doIt: z.string().default(""),
      tour: z.object({ steps: z.record(z.string(), z.string()), welcomed: z.boolean() }).optional(),
    })
    .passthrough();
  const settingsNow = () => Settings.parse(JSON.parse(readFileSync(join(data, "settings.json"), "utf8")));
  const T3Threads = z.object({
    threads: z.record(z.string(), z.object({ title: z.string(), messages: z.array(z.object({ text: z.string() })) })),
  });
  const threads = () => {
    try {
      return Object.values(T3Threads.parse(JSON.parse(readFileSync(t3State, "utf8"))).threads);
    } catch {
      return [];
    }
  };
  let n = 0;
  const shot = async (name: string) => shoot(app, `onboarding-${String(++n).padStart(2, "0")}-${name}`);
  const seen = (win: Page, sel: string, ms = 15_000) =>
    win
      .locator(sel)
      .first()
      .waitFor({ state: "visible", timeout: ms })
      .then(
        () => true,
        () => false,
      );
  try {
    const win: Page = await app.firstWindow();
    win.on("pageerror", (e) => errors.push(e.message));
    win.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    await win.waitForSelector(".app, #app", { timeout: 20_000 });

    check("first open shows the welcome: Show me around or I'll explore", await seen(win, ".tr-welcome"));
    await wait(500);
    await shot("welcome");
    await win.locator('[data-tour="explore"]').click();
    check("I'll explore leaves a Show me around button in the top bar", await seen(win, ".tr-pill"));
    await wait(400);
    await shot("explore");

    console.log("\n  Step 1: which AI");
    await win.locator(".tr-pill").click();
    check("Show me around opens step 1", await seen(win, ".tr-ais"));
    const signIn = win.locator('[data-tour="signin"][data-engine="claude"]');
    check(
      "Claude reads as installed and signed out (from its own command)",
      await seen(win, '[data-tour="signin"][data-engine="claude"]'),
      "",
    );
    check("ChatGPT reads as not on this Mac, with how to get it", await seen(win, '[data-tour="get"][data-engine="codex"]'));
    check("T3 Code missing: the step says so and offers Get T3 Code", await seen(win, '[data-tour="gett3"]'));
    await wait(500); // past the card's fade-in
    await shot("nothing-installed");

    // Codex installed while the step is open: it shows up, signed in, by itself.
    symlinkSync(fakeEngine("codex"), join(bin, "codex"));
    check(
      "Codex installed meanwhile: ChatGPT shows as signed in, with no restart or press",
      await seen(win, '[data-engine="codex"] .tr-ok', 15_000),
    );
    check("Continue waits while T3 Code is still missing", await win.locator('[data-tour="useai"]').isDisabled());
    // T3 Code installed while the step is open: the warning goes and Continue can be pressed.
    mkdirSync(join(home, ".t3", "bin"), { recursive: true });
    symlinkSync(FAKE_T3, t3Later);
    const noticed = await until(async () => ((await win.locator('[data-tour="gett3"]').count()) === 0 ? true : undefined), 15_000);
    check("T3 Code installed meanwhile: the warning goes by itself", !!noticed);
    check("and Continue can be pressed", await win.locator('[data-tour="useai"]').isEnabled());
    await wait(500); // past the card's fade-in
    await shot("which-ai");
    await signIn.click();
    check("Sign in runs Claude Code's own sign-in and shows progress", await seen(win, '[data-engine="claude"] .tr-spin', 5000));
    await shot("signing-in");
    const signedIn = await seen(win, '[data-engine="claude"] .tr-ok', 20_000);
    check("the card turns signed in once the command says so", signedIn);
    check("the app opened no page of its own for the sign-in", !handOffsIn().some((h) => h.kind === "open" || h.kind === "signIn"));
    await win.locator('.tr-ai[data-engine="claude"]').click();
    await shot("ai-chosen");
    await win.locator('[data-tour="useai"]').click();
    const set = await until(() => {
      const st = settingsNow();
      return st.agentProvider === "claudeAgent" && st.tour?.steps.ai === "done" ? st : undefined;
    }, 10_000);
    check(
      "Continue sets T3 Code's provider and model and the project (setup's folder), with no typing",
      !!set && set.doIt === "t3code" && set.agentProject === join(home, "project"),
      set ? `${set.agentProvider} · ${set.agentProject}` : "not saved",
    );

    console.log("\n  Step 2: plug in your apps");
    check("step 2 opens", await seen(win, ".tr-side"));
    const found = await win.locator(".tr-app", { hasText: "Example Notes" }).locator(".tr-ok").count();
    check("what the harness already has shows as Found", found > 0);
    await win.locator('[data-tour="connect"][data-app="gmail"]').click();
    const opened = await until(
      () => handOffsIn().find((h) => h.kind === "open" && h.url.startsWith("https://claude.ai/settings/connectors")),
      5000,
    );
    check("Connect opens Claude's connector settings (a hand-off in test mode)", !!opened);
    await win.locator('[data-tour="checkapps"]').click();
    const check3 = await until(() => threads().find((t) => t.title === "Check apps"), 10_000);
    check("Check again starts a one-word session so the kit can see the apps", !!check3);
    await wait(500);
    await shot("apps");
    await win.locator('[data-tour="next"][data-step="apps"]').click();

    console.log("\n  Step 3: a little about you");
    check("step 3 opens", await seen(win, '[data-draft="tour:intro"]'));
    await win.locator('[data-draft="tour:intro"]').fill("Sam. Building Ledgerline, budgeting for freelancers.");
    for (const v of ["Short", "Give me options", "Push to main", "Send as me", "Pull requests", "Calendar"])
      await win.locator(`.tr-chip[data-value="${v}"]`).click();
    await shot("about-you");
    await win.locator('[data-tour="about"]').click();
    const filed = await until(async () => {
      const p = await pendingBodies(api);
      return p.filter((x) => /^(What to call me|How I like answers|Never push to main|In my morning brief)/.test(x.body)).length >= 4
        ? p
        : undefined;
    }, 15_000);
    check("each answer is a memory proposal waiting in the inbox", !!filed);
    check(
      "the never-without-asking answer is a global rule, the rest are about you (self)",
      !!filed?.some((x) => x.namespace === "global" && x.body.startsWith("Never push to main and send as me")) &&
        !!filed?.some((x) => x.namespace === "self" && x.body.includes("Sam. Building Ledgerline")),
    );

    console.log("\n  Step 4: teach one rule, approve it, ask a brand-new session");
    check("the teach card is at the top of the queue", await seen(win, '[data-draft="tour:teach"]'));
    await win.locator('[data-draft="tour:teach"]').fill("Run the tests before you say it's done.");
    await shot("teach");
    await win.locator('[data-tour="teach"]').click();
    check("the rule goes to Employee 0 as a real Sessions thread", await seen(win, ".sess.open", 10_000));
    const teachThread = threads().find((t) => t.title === "Teach · a standing rule");
    check(
      "its opening quotes the rule and asks for a proposal, not a save",
      !!teachThread?.messages[0]?.text.includes("> Run the tests before you say it's done.") &&
        /propose_change/.test(teachThread?.messages[0]?.text ?? ""),
    );
    await wait(1200);
    await shot("teach-session");
    const coach = await seen(win, ".tr-coach-approve.placed", 30_000);
    check("once Employee 0 proposes it, the decision pane shows it with a pointer at Approve", coach);
    await shot("approve");
    const pid = (await win.locator(".tr-coach-approve").getAttribute("data-for")) ?? "";
    const logins = app.windows().filter((p) => p.url().startsWith(`${api}/login`)).length;
    await win.locator(`[data-decide="${pid}"][data-how="approve"]`).click();
    const approved = await until(async () => ((await inboxStatus(api, pid)) === "approved" ? true : undefined), 20_000);
    check(
      "one press approves it with the pass, no sign-in",
      !!approved && app.windows().filter((p) => p.url().startsWith(`${api}/login`)).length === logins,
    );
    check(
      "what it pointed at and approved is the rule just taught, not one of step 3's answers",
      (await inboxItem(api, pid)).body === "Run the tests before you say it's done.",
    );
    check("then: Ask a brand-new session", await seen(win, '[data-tour="proof"]', 10_000));
    await shot("approved");
    await win.locator('[data-tour="proof"]').click();
    const won = await seen(win, ".tr-won", 40_000);
    check("the new session answers, and the tour says it remembered", won);
    const proof = threads().find((t) => t.title === "New session · say hello");
    check("the new session was never told the rule", !!proof && !/tests/i.test(proof.messages[0]?.text ?? "x"));
    check(
      "its answer states the rule, from the memory the back office loads (not from the app)",
      !!proof?.messages.some((m) => m.text.includes("Run the tests before you say it's done.")),
    );
    await win.locator('[data-tour="opensession"]').click();
    await wait(1500);
    await shot("remembered");
    await win.keyboard.press("Escape").catch(() => undefined);
    await win.locator('[data-tour="next"][data-step="proof"]').click();

    console.log("\n  The first brief");
    check("the first-brief card offers to write it now", await seen(win, '[data-tour="brief"]'));
    await win.locator('[data-tour="brief"]').click();
    check("while it's written, the card shows progress", await seen(win, ".tr-card .tr-spin", 5000));
    await win.keyboard.press("Escape").catch(() => undefined);
    await shot("brief-writing");
    const landed = await seen(win, ".tr-landed", 40_000);
    check("the first brief lands in the app", landed);
    const briefThread = threads().find((t) => t.title === "Morning brief · your first");
    check("Employee 0 was asked to run it now and to propose it daily", /propose_change/.test(briefThread?.messages[0]?.text ?? ""));
    // The brief's session opened over the queue; put it away to show the card.
    const closeSessions = win.locator('[data-act="agentclose"]');
    if (await closeSessions.count()) await closeSessions.first().click();
    await wait(600);
    check(
      "the app started no missed brief of its own, from launch on, while the tour was on screen",
      threads().filter((t) => /^Brief ·/.test(t.title)).length === 0,
    );
    await shot("first-brief");
    await win.locator('[data-tour="next"][data-step="brief"]').click();
    const finished = await until(() => {
      const st = settingsNow().tour;
      return st && Object.values(st.steps).every((x) => x === "done") ? true : undefined;
    }, 5000);
    check("the tour is finished, every step done", !!finished);
    check("and the Show me around button is gone", (await win.locator(".tr-pill").count()) === 0);

    console.log("\n  Show onboarding again, and skipping");
    // The menu item calls the same thing the window's bridge does.
    await win.evaluate(() => window.lifeJourney.tourReplay());
    check("Show onboarding again brings back the welcome on a set-up Mac", await seen(win, ".tr-welcome", 5000));
    await shot("replay");
    await win.locator('[data-tour="start"]').click();
    await win.locator('[data-tour="skip"][data-step="ai"]').click();
    check("Skip moves on to the next step", await seen(win, ".tr-side"));
    await win.keyboard.press("Escape");
    check("Escape puts the tour away, the button stays", await seen(win, ".tr-pill", 5000));
    const skipped = await until(() => (settingsNow().tour?.steps.ai === "skipped" ? true : undefined), 5000);
    check("the skipped step stays reachable", !!skipped);

    const shown = await windowsOnScreen(app);
    check("the tour put no window on screen", shown.length === 0, shown.join(", "));
    const blocked = handOffsIn().filter((h) => h.kind === "blocked");
    check(
      "nothing in the tour tried to leave this machine",
      blocked.length === 0,
      blocked.map((b) => (b.kind === "blocked" ? b.url : "")).join(", "),
    );
    const real = errors.filter((e) => !/Autofill|DevTools/.test(e));
    check("no errors in the window during the tour", real.length === 0, real.slice(0, 3).join(" | "));
  } finally {
    await app.close().catch(() => undefined);
  }
}

function teardown(): void {
  if (worker?.pid) {
    try {
      process.kill(-worker.pid, "SIGTERM");
    } catch {
      // Already gone.
    }
  }
  if (!KEEP) rmSync(work, { recursive: true, force: true });
}

main()
  .catch((e: unknown) => check("the walkthrough finished", false, e instanceof Error ? e.message : String(e)))
  .finally(() => {
    teardown();
    const failed = results.filter((r) => !r.ok);
    console.log(
      `\n${results.length - failed.length}/${results.length} checks passed. Screenshots in ${OUT}${KEEP ? `; data in ${work}` : ""}`,
    );
    exit(failed.length ? 1 : 0);
  });
