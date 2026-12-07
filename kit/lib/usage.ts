// Reads what each engine session used from the engine's own logs on this
// machine and sends the totals to the back office (POST /v1/mirror/usage).
// Only numbers and names leave the machine: token counts, model ids, the
// session id, the project's folder name and the plan the engine is signed in
// with. Never conversation text.
//
//   Claude Code  ~/.claude/projects/<folder>/<session>.jsonl (+ <session>/subagents/*.jsonl): usage on each assistant message
//   Codex        ~/.codex/sessions/**/rollout-*.jsonl: running token_count totals, the model from turn_context
//   OpenCode     ~/.local/share/opencode/storage/message/<session>/*.json: tokens and cost on each assistant message
//   Grok         ~/.grok/sessions/<folder>/<session>/usage.json: session totals per model, with cost
//
// T3 Code runs these engines, so its work lands in their logs. Runs from
// `mirror sync` (hourly, in the background) and `mirror usage`. Only files
// that changed since the last send are read again; each session's totals
// replace the earlier ones on the back office, so resending never counts twice.
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { mirrorRequest } from "./api.ts";
import { kitPaths, readJson, writeOwnerJson, type KitConfig } from "./config.ts";
import { isRecord, parseJson } from "./json.ts";
import { repoName } from "../hooks/core.ts";

export type UsageHarness = "claude-code" | "codex" | "opencode" | "grok";
export type Billing = "plan" | "metered" | "unknown";

/** One session's totals for one model, in the back office's shape. */
export interface SessionUsage {
  harness: UsageHarness;
  sessionId: string;
  model: string;
  project: string;
  startedAt: string;
  endedAt: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  costUsd: number | null;
  billing: Billing;
  plan: string;
}

/** A session's log files, by the key the state file remembers them under. */
interface SessionFiles {
  harness: UsageHarness;
  key: string;
  files: string[];
}

/** Each file's size and modification time when it was last sent, so unchanged sessions aren't read again. */
type FileState = Record<string, readonly [number, number]>;

export const USAGE_BATCH = 200;
const DEFAULT_DAYS = 90;
const MAX_FIELD = 120;

const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0);
const str = (value: unknown) => (typeof value === "string" ? value : "");
const clip = (text: string, max = MAX_FIELD) => text.slice(0, max);
const isoOf = (value: unknown) => {
  const ms = typeof value === "number" ? value : Date.parse(str(value));
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : "";
};

/** Where each engine keeps its logs under a home directory (or the engine's own environment overrides). */
export function enginePaths(home: string, env: NodeJS.ProcessEnv = process.env) {
  const own = home === homedir();
  return {
    claude: join(own && env.CLAUDE_CONFIG_DIR ? env.CLAUDE_CONFIG_DIR : join(home, ".claude"), "projects"),
    claudeConfig: own && env.CLAUDE_CONFIG_DIR ? join(env.CLAUDE_CONFIG_DIR, ".claude.json") : join(home, ".claude.json"),
    codex: own && env.CODEX_HOME ? env.CODEX_HOME : join(home, ".codex"),
    opencode: join(own && env.XDG_DATA_HOME ? env.XDG_DATA_HOME : join(home, ".local", "share"), "opencode", "storage"),
    grok: join(home, ".grok"),
  };
}

function listDir(dir: string) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function walk(dir: string, match: (name: string) => boolean, depth = 6): string[] {
  if (depth < 0) return [];
  return listDir(dir).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return walk(path, match, depth - 1);
    return entry.isFile() && match(entry.name) ? [path] : [];
  });
}

/** Every session's log files, newest-modified first, skipping sessions untouched for `days`. */
export function findSessions(home: string, { days = DEFAULT_DAYS, env = process.env, now = Date.now() } = {}): SessionFiles[] {
  const paths = enginePaths(home, env);
  const sessions: SessionFiles[] = [];
  // Claude Code: <folder>/<session>.jsonl, and the session's subagents in <folder>/<session>/subagents/*.jsonl.
  for (const folder of listDir(paths.claude)) {
    if (!folder.isDirectory()) continue;
    const dir = join(paths.claude, folder.name);
    for (const entry of listDir(dir)) {
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
      const id = entry.name.slice(0, -".jsonl".length);
      const subagents = walk(join(dir, id, "subagents"), (name) => name.endsWith(".jsonl"), 1);
      sessions.push({ harness: "claude-code", key: `claude-code:${id}`, files: [join(dir, entry.name), ...subagents] });
    }
  }
  for (const file of walk(join(paths.codex, "sessions"), (name) => name.startsWith("rollout-") && name.endsWith(".jsonl")))
    sessions.push({ harness: "codex", key: `codex:${file}`, files: [file] });
  for (const folder of listDir(join(paths.opencode, "message"))) {
    if (!folder.isDirectory()) continue;
    const dir = join(paths.opencode, "message", folder.name);
    const files = walk(dir, (name) => name.endsWith(".json"), 0);
    if (files.length) sessions.push({ harness: "opencode", key: `opencode:${folder.name}`, files });
  }
  for (const file of walk(join(paths.grok, "sessions"), (name) => name === "usage.json", 2))
    sessions.push({ harness: "grok", key: `grok:${file}`, files: [file] });
  const cutoff = now - days * 86_400_000;
  const mtime = (s: SessionFiles) => Math.max(0, ...s.files.map((f) => fileStat(f)?.[1] ?? 0));
  return sessions
    .map((s) => ({ s, at: mtime(s) }))
    .filter(({ at }) => at >= cutoff)
    .sort((a, b) => b.at - a.at)
    .map(({ s }) => s);
}

function fileStat(path: string): readonly [number, number] | undefined {
  try {
    const stat = statSync(path);
    return [stat.size, Math.round(stat.mtimeMs)];
  } catch {
    return undefined;
  }
}

const changed = (session: SessionFiles, state: FileState) =>
  session.files.some((file) => {
    const now = fileStat(file),
      then = state[file];
    return !now || !then || now[0] !== then[0] || now[1] !== then[1];
  });

/** Calls `onLine` for each line of a file that contains `needle`, parsed as JSON. Streams, so large logs never load whole. */
async function eachLine(path: string, needles: readonly string[], onLine: (value: Record<string, unknown>) => void) {
  const lines = createInterface({ input: createReadStream(path, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!needles.some((needle) => line.includes(needle))) continue;
    try {
      const value = parseJson(line);
      if (isRecord(value)) onLine(value);
    } catch {
      // A line cut off mid-write; the next sync reads it whole.
    }
  }
}

interface Totals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  cost: number | null;
}

const zero = (): Totals => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: null });

/** Per-model totals plus the session's first and last activity and its folder. */
class SessionTally {
  readonly models = new Map<string, Totals>();
  first = "";
  last = "";
  cwd = "";

  seen(at: string) {
    if (!at) return;
    if (!this.first || at < this.first) this.first = at;
    if (!this.last || at > this.last) this.last = at;
  }

  add(model: string, add: Partial<Totals>) {
    const t = this.models.get(model) ?? zero();
    t.input += add.input ?? 0;
    t.output += add.output ?? 0;
    t.cacheRead += add.cacheRead ?? 0;
    t.cacheWrite += add.cacheWrite ?? 0;
    t.reasoning += add.reasoning ?? 0;
    if (add.cost !== undefined && add.cost !== null) t.cost = (t.cost ?? 0) + add.cost;
    this.models.set(model, t);
  }

  rows(harness: UsageHarness, sessionId: string, billing: Billing, plan: string, fallbackTime: string, project: string): SessionUsage[] {
    const endedAt = this.last || fallbackTime;
    const startedAt = this.first || endedAt;
    return [...this.models.entries()]
      .filter(([, t]) => t.input + t.output + t.cacheRead + t.cacheWrite > 0 || (t.cost ?? 0) > 0)
      .map(([model, t]) => ({
        harness,
        sessionId: clip(sessionId, 200),
        model: clip(model),
        project: clip(project),
        startedAt,
        endedAt,
        inputTokens: t.input,
        outputTokens: t.output,
        cacheReadTokens: t.cacheRead,
        cacheWriteTokens: t.cacheWrite,
        reasoningTokens: t.reasoning,
        costUsd: t.cost === null ? null : Math.round(t.cost * 1e6) / 1e6,
        billing,
        plan: clip(plan, 80),
      }));
  }
}

const projectOf = (cwd: string) => (cwd ? repoName(cwd) : "");

/** How this machine pays for each engine, read from the engine's sign-in, and the plan's name. Not the secrets themselves. */
export function billingOf(home: string, env: NodeJS.ProcessEnv = process.env) {
  const paths = enginePaths(home, env);
  const claudeAccount = readJson(paths.claudeConfig);
  const account = isRecord(claudeAccount) && isRecord(claudeAccount.oauthAccount) ? claudeAccount.oauthAccount : undefined;
  const claudePlan = account ? str(account.planDisplayName) || str(account.organizationType).replace(/^claude_/, "") : "";
  const codexAuth = readJson(join(paths.codex, "auth.json"));
  const codexMode = isRecord(codexAuth) ? str(codexAuth.auth_mode) : "";
  const grokAuth = readJson(join(paths.grok, "auth.json"));
  const grokSignedIn = isRecord(grokAuth) && Object.values(grokAuth).some((v) => isRecord(v) && str(v.auth_mode) === "oidc");
  return {
    claude: (env.ANTHROPIC_API_KEY
      ? { billing: "metered", plan: "" }
      : account
        ? { billing: "plan", plan: claudePlan }
        : { billing: "unknown", plan: "" }) satisfies {
      billing: Billing;
      plan: string;
    },
    codex: (codexMode === "chatgpt"
      ? { billing: "plan", plan: "" }
      : codexMode === "apikey" || codexMode === "api_key"
        ? { billing: "metered", plan: "" }
        : { billing: "unknown", plan: "" }) satisfies { billing: Billing; plan: string },
    grok: (env.XAI_API_KEY
      ? { billing: "metered", plan: "" }
      : grokSignedIn
        ? { billing: "plan", plan: "" }
        : { billing: "unknown", plan: "" }) satisfies {
      billing: Billing;
      plan: string;
    },
  };
}

type Billings = ReturnType<typeof billingOf>;

async function readClaude(session: SessionFiles, billings: Billings): Promise<SessionUsage[]> {
  const tally = new SessionTally();
  // Claude Code writes one line per content block of a reply, each carrying the reply's usage: count each reply once.
  const counted = new Set<string>();
  for (const file of session.files)
    await eachLine(file, ['"usage"', '"cwd"'], (entry) => {
      if (!tally.cwd && str(entry.cwd)) tally.cwd = str(entry.cwd);
      const message = isRecord(entry.message) ? entry.message : undefined;
      const usage = message && isRecord(message.usage) ? message.usage : undefined;
      if (entry.type !== "assistant" || !message || !usage) return;
      const model = str(message.model);
      if (!model || model === "<synthetic>") return;
      const id = `${str(message.id)}:${str(entry.requestId)}`;
      if (id !== ":" && counted.has(id)) return;
      counted.add(id);
      tally.seen(isoOf(entry.timestamp));
      const details = isRecord(usage.output_tokens_details) ? usage.output_tokens_details : {};
      tally.add(model, {
        input: num(usage.input_tokens),
        output: num(usage.output_tokens),
        cacheRead: num(usage.cache_read_input_tokens),
        cacheWrite: num(usage.cache_creation_input_tokens),
        reasoning: num(details.thinking_tokens),
      });
    });
  const id = session.key.slice("claude-code:".length);
  const mtime = isoOf(fileStat(session.files[0] ?? "")?.[1]);
  return tally.rows("claude-code", id, billings.claude.billing, billings.claude.plan, mtime, projectOf(tally.cwd));
}

async function readCodex(session: SessionFiles, billings: Billings): Promise<SessionUsage[]> {
  const tally = new SessionTally();
  const [file = ""] = session.files;
  let sessionId = "",
    model = "",
    plan = "";
  let last = { input: 0, cached: 0, output: 0, reasoning: 0 };
  await eachLine(file, ['"session_meta"', '"turn_context"', '"token_count"'], (entry) => {
    const payload = isRecord(entry.payload) ? entry.payload : {};
    if (entry.type === "session_meta") {
      sessionId ||= str(payload.id) || str(payload.session_id);
      tally.cwd ||= str(payload.cwd);
      tally.seen(isoOf(payload.timestamp) || isoOf(entry.timestamp));
      return;
    }
    if (entry.type === "turn_context") {
      model = str(payload.model) || model;
      tally.cwd ||= str(payload.cwd);
      return;
    }
    if (payload.type !== "token_count") return;
    const limits = isRecord(payload.rate_limits) ? payload.rate_limits : {};
    plan = str(limits.plan_type) || plan;
    const info = isRecord(payload.info) ? payload.info : undefined;
    const total = info && isRecord(info.total_token_usage) ? info.total_token_usage : undefined;
    if (!total) return;
    tally.seen(isoOf(entry.timestamp));
    // Totals run for the whole session; the growth since the last report goes to the model in use now.
    const now = {
      input: num(total.input_tokens),
      cached: num(total.cached_input_tokens),
      output: num(total.output_tokens),
      reasoning: num(total.reasoning_output_tokens),
    };
    if (now.input < last.input) last = { input: 0, cached: 0, output: 0, reasoning: 0 };
    // Codex counts cached input inside input, so the cached growth is never more than the input growth; it is priced apart.
    const inputGrowth = Math.max(0, now.input - last.input);
    const cached = Math.min(inputGrowth, Math.max(0, now.cached - last.cached));
    tally.add(model || "unknown", {
      input: inputGrowth - cached,
      cacheRead: cached,
      output: Math.max(0, now.output - last.output),
      reasoning: Math.max(0, now.reasoning - last.reasoning),
    });
    last = now;
  });
  const fallback = basename(file)
    .replace(/^rollout-/, "")
    .replace(/\.jsonl$/, "");
  const billing = billings.codex.billing;
  return tally.rows(
    "codex",
    sessionId || fallback,
    billing,
    billing === "plan" ? plan : "",
    isoOf(fileStat(file)?.[1]),
    projectOf(tally.cwd),
  );
}

async function readOpenCode(session: SessionFiles): Promise<SessionUsage[]> {
  const tally = new SessionTally();
  let paid = false;
  for (const file of session.files) {
    let message: unknown;
    try {
      message = parseJson(readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    if (!isRecord(message) || message.role !== "assistant") continue;
    const tokens = isRecord(message.tokens) ? message.tokens : {};
    const cache = isRecord(tokens.cache) ? tokens.cache : {};
    const time = isRecord(message.time) ? message.time : {};
    const path = isRecord(message.path) ? message.path : {};
    tally.cwd ||= str(path.cwd);
    tally.seen(isoOf(time.created));
    tally.seen(isoOf(time.completed));
    const cost = typeof message.cost === "number" && Number.isFinite(message.cost) && message.cost >= 0 ? message.cost : 0;
    if (cost > 0) paid = true;
    tally.add(str(message.modelID) || "unknown", {
      input: num(tokens.input),
      output: num(tokens.output),
      reasoning: num(tokens.reasoning),
      cacheRead: num(cache.read),
      cacheWrite: num(cache.write),
      cost,
    });
  }
  // OpenCode reports what pay-per-token providers charged. A session it says cost nothing may be a plan or a free model:
  // unknown, so the page neither counts it nor asks the owner to price an "OpenCode" plan.
  const id = session.key.slice("opencode:".length);
  return tally.rows("opencode", id, paid ? "metered" : "unknown", "", isoOf(fileStat(session.files[0] ?? "")?.[1]), projectOf(tally.cwd));
}

async function readGrok(session: SessionFiles, billings: Billings): Promise<SessionUsage[]> {
  const [file = ""] = session.files;
  const usage = readJson(file);
  if (!isRecord(usage) || !isRecord(usage.session)) return [];
  const tally = new SessionTally();
  const turns = Array.isArray(usage.turns) ? usage.turns : [];
  for (const turn of turns) if (isRecord(turn)) tally.seen(isoOf(turn.endedAt));
  tally.seen(isoOf(usage.updatedAt));
  const perModel = isRecord(usage.session.modelUsage) ? usage.session.modelUsage : {};
  // xAI counts cost in ticks of 1e-10 US dollars.
  const ticks = (value: unknown) => num(value) / 1e10;
  for (const [model, u] of Object.entries(perModel)) {
    if (!isRecord(u)) continue;
    tally.add(model, {
      input: num(u.inputTokens),
      output: num(u.outputTokens),
      cacheRead: num(u.cachedReadTokens),
      cacheWrite: num(u.cacheCreationTokens),
      reasoning: num(u.reasoningTokens),
      cost: ticks(u.costUsdTicks),
    });
  }
  // The folder above the session is its working directory, URL-encoded.
  let cwd = "";
  try {
    cwd = decodeURIComponent(basename(dirname(dirname(file))));
  } catch {
    // Not encoded as expected.
  }
  const sessionId = str(usage.sessionId) || basename(dirname(file));
  return tally.rows("grok", sessionId, billings.grok.billing, billings.grok.plan, isoOf(fileStat(file)?.[1]), projectOf(cwd));
}

/** Reads one session's logs into rows, one per model. */
export function readSession(session: SessionFiles, billings: Billings): Promise<SessionUsage[]> {
  switch (session.harness) {
    case "claude-code":
      return readClaude(session, billings);
    case "codex":
      return readCodex(session, billings);
    case "opencode":
      return readOpenCode(session);
    case "grok":
      return readGrok(session, billings);
  }
}

const statePath = (home: string) => kitPaths(home).usageState;

function readState(home: string): FileState {
  const raw = readJson(statePath(home));
  const files = isRecord(raw) && isRecord(raw.files) ? raw.files : {};
  const state: FileState = {};
  for (const [path, value] of Object.entries(files))
    if (Array.isArray(value) && typeof value[0] === "number" && typeof value[1] === "number") state[path] = [value[0], value[1]];
  return state;
}

export interface UsageSyncResult {
  sessions: number;
  rows: SessionUsage[];
  sent: number;
}

/**
 * Reads every session whose logs changed since the last send (all of the last
 * `days` with `all`), and sends their totals unless `dryRun`. The state file
 * records only what was sent, so a failed send is retried next time.
 */
export async function syncUsage(
  config: Pick<KitConfig, "api" | "accessToken"> | undefined,
  home: string,
  {
    days = DEFAULT_DAYS,
    dryRun = false,
    all = false,
    env = process.env,
  }: { days?: number; dryRun?: boolean; all?: boolean; env?: NodeJS.ProcessEnv } = {},
): Promise<UsageSyncResult> {
  const remembered = readState(home);
  const billings = billingOf(home, env);
  const pending = findSessions(home, { days, env }).filter((session) => all || changed(session, remembered));
  const save = !dryRun && config !== undefined;
  const rows: SessionUsage[] = [];
  let sent = 0;
  // Each file's size and time as read, recorded once its session's rows are sent, so growth during the read is caught next time.
  let batch: { rows: SessionUsage[]; stats: FileState } = { rows: [], stats: {} };
  const keep = (stats: FileState) => {
    Object.assign(remembered, stats);
    writeOwnerJson(home, statePath(home), { version: 1, files: remembered });
  };
  const flush = async () => {
    if (!save || !batch.rows.length) return;
    await mirrorRequest(config, "POST", "/usage", { body: { sessions: batch.rows }, signal: AbortSignal.timeout(30_000) });
    sent += batch.rows.length;
    keep(batch.stats);
    batch = { rows: [], stats: {} };
  };
  const quiet: FileState = {};
  for (const session of pending) {
    const stats: FileState = {};
    for (const file of session.files) {
      const stat = fileStat(file);
      if (stat) stats[file] = stat;
    }
    // A log that couldn't be read this time (a busy or locked file) is left unrecorded, so the next sync reads it again.
    const read = await readSession(session, billings).then(
      (found) => ({ ok: true as const, found }),
      () => ({ ok: false as const, found: [] }),
    );
    if (!read.ok) continue;
    const found = read.found.slice(0, USAGE_BATCH);
    rows.push(...found);
    // A session with nothing to send yet is remembered too, so it isn't read again until it changes.
    if (!found.length) {
      Object.assign(quiet, stats);
      continue;
    }
    if (batch.rows.length + found.length > USAGE_BATCH) await flush();
    batch.rows.push(...found);
    Object.assign(batch.stats, stats);
  }
  await flush();
  if (save && Object.keys(quiet).length && existsSync(kitPaths(home).dir)) keep(quiet);
  return { sessions: pending.length, rows, sent };
}
