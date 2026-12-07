// npm run tokens -- [--projects <dir>] [--since <ISO date>] [--json <file>] [--markdown <file>]
//
// Reads Claude Code transcripts (~/.claude/projects/**/*.jsonl) and reports where the tokens go: per session and per
// subagent, the uncached input, cache reads, cache writes (5-minute and 1-hour), output, the model mix, the size of
// the prompt at the first request (the start-of-session prefix), and the idle gaps that outlive the prompt cache.
// Department work is recognised by its subagent type (mirror-<department>) or its thread title
// ("<Department> · <job> · run <id>") or brief ("You are the <department> department").
//
// The numbers it prints come from the owner's own sessions: they are personal records. Write them outside every Git
// working tree (the default prints to stdout), never into this repository.
import { chmodSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The default prompt-cache lifetime; a request after a longer pause re-writes the cache. */
export const CACHE_TTL_MS = 5 * 60_000;
export const LONG_CACHE_TTL_MS = 60 * 60_000;

export interface Usage {
  input: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  output: number;
}

export interface ApiCall {
  id: string;
  model: string;
  at: number;
  usage: Usage;
}

export interface Transcript {
  /** "session" for a top-level conversation, "subagent" for a subagent's sidechain. */
  kind: "session" | "subagent";
  sessionId: string;
  /** The subagent's type (e.g. mirror-cto, Explore), or the session's title. */
  label: string;
  /** The department this work belongs to, if it is department work. */
  department: string | undefined;
  calls: ApiCall[];
}

export interface Totals extends Usage {
  calls: number;
  /** Prompt tokens (input + cache reads + cache writes) of the first request: the start-of-session prefix. */
  firstPrompt: number;
  /** Output tokens per model. */
  models: Record<string, number>;
  /** Pauses between consecutive requests longer than the 5-minute cache, and those also longer than an hour. */
  gapsOver5m: number;
  gapsOver1h: number;
  /** Cache writes on requests that followed a pause longer than 5 minutes: what the expired cache cost to rebuild. */
  rewriteAfterGap: number;
}

const DEPARTMENT = /^[a-z][a-z0-9-]{0,39}$/;

const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function usageFrom(raw: unknown): Usage | undefined {
  if (!isRecord(raw)) return undefined;
  const creation = isRecord(raw.cache_creation) ? raw.cache_creation : {};
  const written = num(raw.cache_creation_input_tokens);
  const oneHour = num(creation.ephemeral_1h_input_tokens);
  return {
    input: num(raw.input_tokens),
    cacheRead: num(raw.cache_read_input_tokens),
    // Older transcripts give only the total; count it as 5-minute writes.
    cacheWrite5m: Math.max(0, written - oneHour),
    cacheWrite1h: oneHour,
    output: num(raw.output_tokens),
  };
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part: unknown) => (isRecord(part) && part.type === "text" && typeof part.text === "string" ? part.text : ""))
    .join("\n");
}

/** The department a title ("CTO · job · run 1a2b") or a brief ("You are the CTO department") names, if any. */
export function departmentFrom(text: string, known: ReadonlySet<string>): string | undefined {
  const title = /^\s*([A-Za-z][\w-]*)\s+·/.exec(text)?.[1]?.toLowerCase();
  if (title && known.has(title)) return title;
  const brief = /\bYou are the ([A-Za-z][\w-]*) department\b/.exec(text)?.[1]?.toLowerCase();
  if (brief && known.has(brief)) return brief;
  return undefined;
}

/**
 * Parses one transcript. Claude Code writes one line per content block, each carrying the whole message's usage, so
 * calls are de-duplicated by message id. Lines that aren't JSON or carry no usage are skipped.
 */
export function parseTranscript(
  text: string,
  options: { kind: "session" | "subagent"; sessionId: string; agentType?: string; departments: ReadonlySet<string> },
): Transcript {
  const calls = new Map<string, ApiCall>();
  let title = "";
  let firstPrompt = "";
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(entry)) continue;
    if (entry.type === "custom-title" && typeof entry.customTitle === "string") title = entry.customTitle;
    const message = isRecord(entry.message) ? entry.message : undefined;
    if (!message) continue;
    if (entry.type === "user" && !firstPrompt) firstPrompt = textOf(message.content);
    if (entry.type !== "assistant") continue;
    const usage = usageFrom(message.usage);
    const model = typeof message.model === "string" ? message.model : "unknown";
    // Synthetic messages (errors the harness writes itself) carry no real request.
    if (!usage || model === "<synthetic>") continue;
    const id = typeof message.id === "string" ? message.id : typeof entry.requestId === "string" ? entry.requestId : String(calls.size);
    const at = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : Number.NaN;
    if (!calls.has(id)) calls.set(id, { id, model, at: Number.isNaN(at) ? 0 : at, usage });
  }
  const agentType = options.agentType ?? "";
  const fromType = /^mirror-([a-z][a-z0-9-]*)$/.exec(agentType)?.[1];
  const department =
    (fromType && DEPARTMENT.test(fromType) ? fromType : undefined) ??
    departmentFrom(title, options.departments) ??
    departmentFrom(firstPrompt.slice(0, 2000), options.departments);
  return {
    kind: options.kind,
    sessionId: options.sessionId,
    label: options.kind === "subagent" ? agentType || "subagent" : title || "(untitled)",
    department,
    calls: [...calls.values()].sort((a, b) => a.at - b.at),
  };
}

export function emptyTotals(): Totals {
  return {
    calls: 0,
    input: 0,
    cacheRead: 0,
    cacheWrite5m: 0,
    cacheWrite1h: 0,
    output: 0,
    firstPrompt: 0,
    models: {},
    gapsOver5m: 0,
    gapsOver1h: 0,
    rewriteAfterGap: 0,
  };
}

const promptOf = (u: Usage) => u.input + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h;

/** The totals for one transcript. */
export function totalsOf(transcript: Transcript): Totals {
  const totals = emptyTotals();
  let previous: ApiCall | undefined;
  for (const call of transcript.calls) {
    totals.calls += 1;
    totals.input += call.usage.input;
    totals.cacheRead += call.usage.cacheRead;
    totals.cacheWrite5m += call.usage.cacheWrite5m;
    totals.cacheWrite1h += call.usage.cacheWrite1h;
    totals.output += call.usage.output;
    totals.models[call.model] = (totals.models[call.model] ?? 0) + call.usage.output;
    if (!previous) totals.firstPrompt = promptOf(call.usage);
    if (previous && previous.at && call.at) {
      const gap = call.at - previous.at;
      if (gap > CACHE_TTL_MS) {
        totals.gapsOver5m += 1;
        totals.rewriteAfterGap += call.usage.cacheWrite5m + call.usage.cacheWrite1h;
      }
      if (gap > LONG_CACHE_TTL_MS) totals.gapsOver1h += 1;
    }
    previous = call;
  }
  return totals;
}

/** Adds b into a. firstPrompt is summed too, so divide by the count for an average. */
export function addTotals(a: Totals, b: Totals): Totals {
  const models = { ...a.models };
  for (const [model, output] of Object.entries(b.models)) models[model] = (models[model] ?? 0) + output;
  return {
    calls: a.calls + b.calls,
    input: a.input + b.input,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite5m: a.cacheWrite5m + b.cacheWrite5m,
    cacheWrite1h: a.cacheWrite1h + b.cacheWrite1h,
    output: a.output + b.output,
    firstPrompt: a.firstPrompt + b.firstPrompt,
    models,
    gapsOver5m: a.gapsOver5m + b.gapsOver5m,
    gapsOver1h: a.gapsOver1h + b.gapsOver1h,
    rewriteAfterGap: a.rewriteAfterGap + b.rewriteAfterGap,
  };
}

/** Cache reads as a share of all prompt tokens: the higher, the more of each request was served from cache. */
export const cacheReadShare = (t: Usage) => {
  const prompt = promptOf(t);
  return prompt ? t.cacheRead / prompt : 0;
};

/**
 * Prompt tokens weighted by what they cost relative to uncached input (cache reads 0.1x, 5-minute writes 1.25x,
 * 1-hour writes 2x), plus output at 5x. A model-independent yardstick; multiply by a model's input price for money.
 */
export const weightedTokens = (t: Usage) => t.input + 0.1 * t.cacheRead + 1.25 * t.cacheWrite5m + 2 * t.cacheWrite1h + 5 * t.output;

/**
 * List prices in US dollars per million tokens (first-party API, as published for these models): input, output and
 * cache reads. Cache writes cost 1.25x input for 5 minutes and 2x for an hour. Unknown models price as undefined.
 */
export const PRICES: Readonly<Record<string, { input: number; output: number; cacheRead: number }>> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2 },
};
const ALIASES: Readonly<Record<string, string>> = { opus: "claude-opus-5-5", sonnet: "claude-sonnet-5-5", haiku: "claude-haiku-5-5" };

/** What these tokens cost at list price on this model (an alias such as sonnet works), or undefined if it isn't priced here. */
export function listCost(model: string, u: Usage): number | undefined {
  const price = PRICES[ALIASES[model] ?? model];
  if (!price) return undefined;
  const dollars =
    u.input * price.input +
    u.cacheRead * price.cacheRead +
    u.cacheWrite5m * price.input * 1.25 +
    u.cacheWrite1h * price.input * 2 +
    u.output * price.output;
  return dollars / 1_000_000;
}

export interface Group {
  key: string;
  transcripts: number;
  totals: Totals;
}

/** Groups transcripts: by department ("(none)" for other work), split into sessions and subagents. */
export function groupByDepartment(transcripts: readonly Transcript[]): Group[] {
  const groups = new Map<string, Group>();
  for (const t of transcripts) {
    if (!t.calls.length) continue;
    const key = `${t.department ?? "(none)"} / ${t.kind}`;
    const group = groups.get(key) ?? { key, transcripts: 0, totals: emptyTotals() };
    group.transcripts += 1;
    group.totals = addTotals(group.totals, totalsOf(t));
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => weightedTokens(b.totals) - weightedTokens(a.totals));
}

/** Every transcript under a Claude Code projects directory: sessions, and their subagents with their types. */
export function readTranscripts(projectsDir: string, departments: ReadonlySet<string>, since = 0): Transcript[] {
  const out: Transcript[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const stat = statSync(path);
      if (stat.isDirectory()) {
        walk(path);
        continue;
      }
      if (!name.endsWith(".jsonl") || stat.mtimeMs < since) continue;
      const isSubagent = basename(dir) === "subagents";
      const sessionId = isSubagent ? basename(dirname(dir)) : name.replace(/\.jsonl$/, "");
      let agentType: string | undefined;
      const meta = path.replace(/\.jsonl$/, ".meta.json");
      if (isSubagent && existsSync(meta)) {
        try {
          const parsed: unknown = JSON.parse(readFileSync(meta, "utf8"));
          if (isRecord(parsed) && typeof parsed.agentType === "string") agentType = parsed.agentType;
        } catch {
          // A missing or broken meta file only loses the label.
        }
      }
      const transcript = parseTranscript(readFileSync(path, "utf8"), {
        kind: isSubagent ? "subagent" : "session",
        sessionId,
        agentType,
        departments,
      });
      out.push({ ...transcript, calls: transcript.calls.filter((call) => !since || call.at >= since) });
    }
  };
  walk(projectsDir);
  return out;
}

const k = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : String(Math.round(n)));
const pct = (n: number) => `${Math.round(n * 1000) / 10}%`;

function modelMix(models: Record<string, number>) {
  const total = Object.values(models).reduce((a, b) => a + b, 0);
  return Object.entries(models)
    .sort((a, b) => b[1] - a[1])
    .map(([model, output]) => `${model.replace(/^claude-/, "")} ${pct(total ? output / total : 0)}`)
    .join(", ");
}

/** A markdown report of the groups and the overall totals. */
export function markdownReport(transcripts: readonly Transcript[]): string {
  const groups = groupByDepartment(transcripts);
  const all = groups.reduce((sum, g) => addTotals(sum, g.totals), emptyTotals());
  const count = groups.reduce((sum, g) => sum + g.transcripts, 0);
  const row = (name: string, n: number, t: Totals) =>
    `| ${name} | ${n} | ${t.calls} | ${k(t.input)} | ${k(t.cacheRead)} | ${k(t.cacheWrite5m + t.cacheWrite1h)} | ${k(t.output)} | ${pct(cacheReadShare(t))} | ${k(n ? t.firstPrompt / n : 0)} | ${t.gapsOver5m} | ${k(t.rewriteAfterGap)} | ${k(weightedTokens(t))} | ${modelMix(t.models)} |`;
  return [
    "| Group | Transcripts | Requests | Uncached input | Cache read | Cache write | Output | Cache-read share | Avg first prompt | Gaps > 5 min | Re-written after gap | Weighted | Model mix (by output) |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
    ...groups.map((g) => row(g.key, g.transcripts, g.totals)),
    row("**All**", count, all),
  ].join("\n");
}

/** The machine-readable summary: per group, and per transcript. */
export function jsonReport(transcripts: readonly Transcript[]) {
  return {
    groups: groupByDepartment(transcripts).map((g) => ({
      ...g,
      cacheReadShare: cacheReadShare(g.totals),
      weighted: weightedTokens(g.totals),
    })),
    transcripts: transcripts
      .filter((t) => t.calls.length)
      .map((t) => {
        const totals = totalsOf(t);
        return {
          kind: t.kind,
          sessionId: t.sessionId,
          label: t.label,
          department: t.department ?? null,
          start: t.calls[0]?.at ? new Date(t.calls[0].at).toISOString() : null,
          ...totals,
          cacheReadShare: cacheReadShare(totals),
          weighted: weightedTokens(totals),
        };
      }),
  };
}

/** Every department the kit has shipped a template for: today's starter roster, the optional templates, and `sales` (merged into gtm). */
export const STARTER_DEPARTMENTS = [
  "cto",
  "engineer",
  "gtm",
  "product",
  "routine",
  "planner",
  "inbox",
  "money",
  "health-and-habits",
  "reflection",
  "learning",
  "writing",
  "x",
  "sales",
];

/** Whether a path's folder is inside a Git working tree, where a personal record could be committed by mistake. */
export function insideWorkTree(path: string): boolean {
  let dir = dirname(resolve(path));
  for (;;) {
    if (existsSync(join(dir, ".git"))) return true;
    const parent = dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
}

/** Throws when a report would be written inside a Git working tree. */
export function refuseInsideWorkTree(path: string) {
  if (insideWorkTree(path)) throw new Error(`${path} is inside a Git working tree; write personal usage reports outside every repository.`);
}

/** Writes a report readable only by its owner, also when the file already existed. */
function writePrivate(path: string, text: string) {
  refuseInsideWorkTree(path);
  writeFileSync(path, text, { mode: 0o600 });
  chmodSync(path, 0o600);
}

function main(argv: string[]) {
  const arg = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const projects = arg("--projects") ?? join(homedir(), ".claude", "projects");
  const since = arg("--since") ? Date.parse(arg("--since") ?? "") : 0;
  const departments = new Set([...STARTER_DEPARTMENTS, ...(arg("--departments")?.split(",") ?? [])]);
  const transcripts = readTranscripts(projects, departments, Number.isNaN(since) ? 0 : since);
  const markdown = markdownReport(transcripts);
  const jsonPath = arg("--json");
  const mdPath = arg("--markdown");
  if (jsonPath) writePrivate(jsonPath, `${JSON.stringify(jsonReport(transcripts), null, 2)}\n`);
  if (mdPath) writePrivate(mdPath, `${markdown}\n`);
  if (!jsonPath && !mdPath) console.log(markdown);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
