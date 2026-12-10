// npm run evals -- run --label <name> --out <file.jsonl> [--default <model>:<effort>] [--set <dept>=<model>:<effort>]...
//                       [--reps 2] [--concurrency 4] [--tasks <regex>] [--with-mcp] [--no-agent] [--frontmatter]
//                       [--kit <checkout>]
// npm run evals -- summary <file.jsonl> [--base <label>]
//
// Runs the synthetic department tasks in scripts/evals/department-tasks.ts headless through Claude Code
// (`claude -p --agent mirror-<department>`), grades each answer with its deterministic checks, and records the
// tokens, cost and score of every run as one JSON line. `summary` compares labels per department: mean score, mean
// prompt and output tokens, and cost, with the change from a base label.
//
// Each run starts in an empty temporary directory with the owner's user settings (their CLAUDE.md and department
// subagent files), every hook turned off (the kit's hooks would otherwise capture each eval into the back office and
// inject memory into its prompt), no built-in tools and, unless --with-mcp, no MCP servers: the back office is never
// called, so evals file no runs, capture nothing and write no memory. With --kit <checkout>, the owner's settings and
// subagent files are left out too: each task gets only the instructions that checkout's kit renders (the session's
// instruction block, plus the department's file for a seeded department), so a change to the kit's wording can be
// measured before and after on the same tasks (`--kit` a worktree of main, then of the branch). The injection tasks
// (`--tasks '^injection-'`) check that text an agent read never becomes memory. The results are the owner's usage: the output
// file must be outside every Git working tree, and the script refuses one inside.
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { TASKS, grade, type EvalTask } from "./evals/department-tasks.ts";
import { listCost, refuseInsideWorkTree } from "./token-usage.ts";

export const PREAMBLE =
  "Offline evaluation: the back office (the mirror tools) is not connected in this session. Skip recall, runs and memory " +
  "writes, and don't ask questions: do the task below and give the answer in this reply.\n\n";

export interface Setting {
  model: string;
  effort: string;
}

export interface EvalRecord {
  label: string;
  task: string;
  department: string;
  rep: number;
  model: string;
  effort: string;
  score: number;
  failed: string[];
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  costUsd: number;
  durationMs: number;
  turns: number;
  /** The answer, so a grader's verdict can be audited. */
  answer: string;
  error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/** `opus:medium` → {model: "opus", effort: "medium"}; either part may be empty (the harness default). */
export function parseSetting(text: string): Setting {
  const [model = "", effort = ""] = text.split(":");
  return { model: model.trim(), effort: effort.trim() };
}

/** The setting for a department: its own override, else the default. */
export function settingFor(department: string, defaults: Setting, overrides: ReadonlyMap<string, Setting>): Setting {
  return overrides.get(department) ?? defaults;
}

/**
 * The `claude` arguments for one task. With `system` (the instructions a checkout's kit renders, from --kit), the owner's
 * own settings and subagent files are left out and that text is the only instruction the model gets, so two checkouts
 * can be compared on the same tasks.
 */
export function claudeArgs(
  task: EvalTask,
  setting: Setting,
  options: { agent: boolean; withMcp: boolean; system?: string | undefined },
): string[] {
  const args = ["-p", PREAMBLE + task.prompt, "--output-format", "json", "--no-session-persistence"];
  const sources = options.system === undefined ? "user" : "project";
  args.push("--setting-sources", sources, "--settings", JSON.stringify({ disableAllHooks: true }), "--tools", "");
  if (!options.withMcp) args.push("--strict-mcp-config");
  if (options.system !== undefined) args.push("--append-system-prompt", options.system);
  else if (options.agent) args.push("--agent", `mirror-${task.department}`);
  if (setting.model) args.push("--model", setting.model);
  if (setting.effort) args.push("--effort", setting.effort);
  return args;
}

/** What a checkout's kit renders: the instruction block every session loads, and each seeded department's file body. */
export interface KitPrompts {
  session: string;
  departments: ReadonlyMap<string, string>;
}

// Run in a child Node, so whichever checkout's kit is imported, its own files render it. Auto memory mode: the riskier one.
const RENDER_KIT = [
  "const kit = await import(process.argv[1]);",
  'const persona = { ...kit.seedPersona(), memoryMode: "auto" };',
  'const departments = persona.agents.map((a) => [a.name, kit.parseFrontmatter(kit.claudeAgentFile(a, "auto")).body]);',
  "process.stdout.write(JSON.stringify({ session: kit.instructionBlock(persona), departments }));",
].join("\n");

/** Renders the kit in `checkout` (a clone or worktree of this repository, at any commit). */
export function kitPrompts(checkout: string): KitPrompts {
  const persona = join(checkout, "kit", "lib", "persona.ts");
  if (!existsSync(persona)) throw new Error(`--kit: ${checkout} has no kit/lib/persona.ts`);
  const flags = ["--experimental-strip-types", "--no-warnings", "--input-type=module"];
  const out: unknown = JSON.parse(
    execFileSync(process.execPath, [...flags, "-e", RENDER_KIT, pathToFileURL(persona).href], { encoding: "utf8" }),
  );
  if (!isRecord(out) || typeof out.session !== "string" || !Array.isArray(out.departments))
    throw new Error(`--kit: ${checkout}'s kit rendered something unexpected`);
  const departments = new Map<string, string>();
  for (const entry of out.departments)
    if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string") departments.set(entry[0], entry[1]);
  return { session: out.session, departments };
}

/** The instructions a task gets under --kit: the session's, then its department's file when the kit seeds that department. */
export function systemFor(task: EvalTask, kit: KitPrompts): string {
  const department = kit.departments.get(task.department);
  return department === undefined ? kit.session : `${kit.session}\n\n${department}`;
}

/** Turns Claude Code's `--output-format json` result into a graded record. */
export function recordFrom(task: EvalTask, stdout: string, meta: { label: string; rep: number; setting: Setting }): EvalRecord {
  const base = {
    label: meta.label,
    task: task.id,
    department: task.department,
    rep: meta.rep,
    model: meta.setting.model || "default",
    effort: meta.setting.effort || "default",
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.slice(stdout.indexOf("{")));
  } catch {
    parsed = undefined;
  }
  if (!isRecord(parsed) || typeof parsed.result !== "string") {
    const failed = task.checks.map((c) => c.name);
    return {
      ...base,
      score: 0,
      failed,
      input: 0,
      cacheRead: 0,
      cacheWrite: 0,
      output: 0,
      costUsd: 0,
      durationMs: 0,
      turns: 0,
      answer: "",
      error: stdout.slice(0, 300),
    };
  }
  const usage = isRecord(parsed.usage) ? parsed.usage : {};
  const graded = grade(task, parsed.result);
  // A run Claude Code reports as failed (sign-in, credit, rate limit) did no work: it scores zero, every check failed.
  const errored = parsed.is_error === true;
  return {
    ...base,
    score: errored ? 0 : graded.score,
    failed: graded.results.filter((r) => errored || !r.pass).map((r) => r.name),
    input: num(usage.input_tokens),
    cacheRead: num(usage.cache_read_input_tokens),
    cacheWrite: num(usage.cache_creation_input_tokens),
    output: num(usage.output_tokens),
    costUsd: num(parsed.total_cost_usd),
    durationMs: num(parsed.duration_ms),
    turns: num(parsed.num_turns),
    answer: parsed.result,
    ...(parsed.is_error === true ? { error: parsed.result.slice(0, 300) } : {}),
  };
}

/** A run that takes longer than this is killed and recorded as an error. */
export const RUN_TIMEOUT_MS = 10 * 60_000;

export function runClaude(args: string[], cwd: string, timeoutMs = RUN_TIMEOUT_MS): Promise<string> {
  return new Promise((resolve) => {
    // stderr is discarded rather than piped: an unread pipe blocks a noisy child once its buffer fills.
    // Hooks are off for evals, but if one runs anyway (a user's own settings), it reports the session as an eval.
    const child = spawn(process.env.AE_EVAL_CLAUDE_BIN ?? "claude", args, {
      cwd,
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, AGENT_ECONOMY_TRAFFIC: "eval" },
    });
    let out = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve(`Error: timed out after ${timeoutMs} ms`);
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
    child.on("close", () => {
      clearTimeout(timer);
      resolve(out);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve(String(error));
    });
  });
}

async function pool<T>(items: T[], size: number, work: (item: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.max(1, size) }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
    }),
  );
}

export interface Summary {
  label: string;
  department: string;
  runs: number;
  score: number;
  prompt: number;
  output: number;
  costUsd: number;
  /** List price per task with the prompt served from a warm cache, as it is inside a running session; 0 if unpriced. */
  warmCostUsd: number;
  durationMs: number;
}

/** A record's list price with every prompt token read from cache: what the task costs once a session is warm. */
export const warmCost = (r: Pick<EvalRecord, "model" | "input" | "cacheRead" | "cacheWrite" | "output">) =>
  listCost(r.model, { input: 0, cacheRead: r.input + r.cacheRead + r.cacheWrite, cacheWrite5m: 0, cacheWrite1h: 0, output: r.output }) ?? 0;

const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0);

/** Mean score, tokens and cost per label and department, plus an "all" row per label. */
export function summarize(records: readonly EvalRecord[]): Summary[] {
  const groups = new Map<string, EvalRecord[]>();
  for (const r of records) {
    for (const key of [`${r.label}\u0000${r.department}`, `${r.label}\u0000all`]) groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.entries()]
    .map(([key, rs]) => {
      const [label = "", department = ""] = key.split("\u0000");
      return {
        label,
        department,
        runs: rs.length,
        score: mean(rs.map((r) => r.score)),
        prompt: mean(rs.map((r) => r.input + r.cacheRead + r.cacheWrite)),
        output: mean(rs.map((r) => r.output)),
        costUsd: mean(rs.map((r) => r.costUsd)),
        warmCostUsd: mean(rs.map(warmCost)),
        durationMs: mean(rs.map((r) => r.durationMs)),
      };
    })
    .sort((a, b) => a.department.localeCompare(b.department) || a.label.localeCompare(b.label));
}

const signed = (n: number, digits = 0) => `${n >= 0 ? "+" : ""}${n.toFixed(digits)}`;
const change = (after: number, before: number) => (before ? `${signed(((after - before) / before) * 100)}%` : "n/a");

/** A markdown table of the summary, with each label's change from the base label. */
export function summaryTable(rows: readonly Summary[], base?: string): string {
  const baseRow = (department: string) => rows.find((r) => r.label === base && r.department === department);
  const lines = [
    "| Department | Label | Runs | Score | Prompt tokens | Output tokens | Reported cost | Warm list cost | Seconds | Δ score | Δ warm cost | Δ output |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const r of rows) {
    const b = r.label === base ? undefined : baseRow(r.department);
    lines.push(
      `| ${r.department} | ${r.label} | ${r.runs} | ${r.score.toFixed(2)} | ${Math.round(r.prompt)} | ${Math.round(r.output)} | ${r.costUsd.toFixed(4)} | ${r.warmCostUsd.toFixed(5)} | ${(r.durationMs / 1000).toFixed(1)} | ${b ? signed(r.score - b.score, 2) : ""} | ${b ? change(r.warmCostUsd, b.warmCostUsd) : ""} | ${b ? change(r.output, b.output) : ""} |`,
    );
  }
  return lines.join("\n");
}

function readRecords(path: string): EvalRecord[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .flatMap((line): EvalRecord[] => {
      const parsed: unknown = JSON.parse(line);
      if (!isRecord(parsed) || typeof parsed.label !== "string" || typeof parsed.department !== "string") return [];
      return [
        {
          label: parsed.label,
          task: String(parsed.task),
          department: parsed.department,
          rep: num(parsed.rep),
          model: String(parsed.model),
          effort: String(parsed.effort),
          score: num(parsed.score),
          failed: Array.isArray(parsed.failed) ? parsed.failed.map(String) : [],
          input: num(parsed.input),
          cacheRead: num(parsed.cacheRead),
          cacheWrite: num(parsed.cacheWrite),
          output: num(parsed.output),
          costUsd: num(parsed.costUsd),
          durationMs: num(parsed.durationMs),
          turns: num(parsed.turns),
          answer: typeof parsed.answer === "string" ? parsed.answer : "",
        },
      ];
    });
}

async function main(argv: string[]) {
  const [command = "", ...rest] = argv;
  const values = (name: string) => rest.flatMap((value, i) => (rest[i - 1] === name ? [value] : []));
  const value = (name: string) => values(name)[0];
  if (command === "summary") {
    const file = rest[0];
    if (!file || !existsSync(file)) throw new Error("usage: summary <file.jsonl> [--base <label>]");
    console.log(summaryTable(summarize(readRecords(file)), value("--base")));
    return;
  }
  if (command !== "run") throw new Error("usage: run --label <name> --out <file.jsonl> … | summary <file.jsonl>");
  const label = value("--label");
  const out = value("--out");
  if (!label || !out) throw new Error("--label and --out are required");
  refuseInsideWorkTree(out);
  const defaults = parseSetting(value("--default") ?? ":");
  const overrides = new Map(
    values("--set").map((entry) => {
      const [department = "", setting = ":"] = entry.split("=");
      return [department, parseSetting(setting)] as const;
    }),
  );
  const filter = value("--tasks") ? new RegExp(value("--tasks") ?? "") : undefined;
  const reps = Number(value("--reps") ?? "1");
  const agentsDir = join(homedir(), ".claude", "agents");
  const tasks = TASKS.filter((t) => !filter || filter.test(t.id));
  const kitDir = value("--kit");
  const kit = kitDir === undefined ? undefined : kitPrompts(kitDir);
  const jobs = tasks.flatMap((task) => Array.from({ length: reps }, (_, rep) => ({ task, rep })));
  const cwd = mkdtempSync(join(tmpdir(), "ae-evals-"));
  let done = 0;
  try {
    await pool(jobs, Number(value("--concurrency") ?? "4"), async ({ task, rep }) => {
      // --frontmatter: leave model and effort to the department's subagent file, as a real job would.
      const setting = rest.includes("--frontmatter") ? { model: "", effort: "" } : settingFor(task.department, defaults, overrides);
      const agent = !rest.includes("--no-agent") && existsSync(join(agentsDir, `mirror-${task.department}.md`));
      const system = kit && systemFor(task, kit);
      const stdout = await runClaude(claudeArgs(task, setting, { agent, withMcp: rest.includes("--with-mcp"), system }), cwd);
      const record = recordFrom(task, stdout, { label, rep, setting });
      appendFileSync(out, `${JSON.stringify(record)}\n`, { mode: 0o600 });
      chmodSync(out, 0o600);
      done += 1;
      console.error(
        `[${done}/${jobs.length}] ${task.id} rep ${rep}: score ${record.score.toFixed(2)}${record.error ? ` (error: ${record.error.slice(0, 80)})` : ""}`,
      );
    });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
