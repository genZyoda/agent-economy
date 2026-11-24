// A department's own page at `/departments/<name>`: its definition (what it
// does, how it runs, its approval rule and routines), its runs newest first
// with their status, thread link (when one was attached) and the memory
// activity logged under each, its memory log entries and its
// exchanges with other departments. Read-only: changes still go through the
// inbox. Every string is escaped; no scripts.
import { departmentFacts, routineLabel, runActivitySummary, runStatusLabel, whenLabel } from "../models/approval.ts";
import { MIRROR_LIMITS, type AgentDefinition, type Exchange, type MemoryLogEntry, type MemoryLogOp, type Run } from "../models/mirror.ts";
import { exchangeCard, facts, logRow, memoryLogSection, section, textBlock, threadAnchor, type Loaded } from "./approval-page.ts";
import { escapeHtml as e, page } from "./html.ts";

/** A run with the memory activity its calls logged under its id (list_runs with activity=true; only the newest runs carry it). */
export type RunWithActivity = Run & { activity?: MemoryLogEntry[] };

export interface DepartmentPageData {
  department: AgentDefinition;
  runs: Loaded<RunWithActivity[]>;
  memoryLog: Loaded<MemoryLogEntry[]>;
  exchanges: Loaded<Exchange[]>;
  logOp?: MemoryLogOp;
  timeZone: string;
}

/** What memory did in this run: a one-line count, and the entries behind it. */
function runActivity(run: RunWithActivity, timeZone: string) {
  if (run.activity === undefined)
    return `<p class="muted small">Memory activity is shown for the newest ${MIRROR_LIMITS.runActivityRuns} runs.</p>`;
  const entries = run.activity;
  const summary = runActivitySummary(entries);
  if (!summary) return `<p class="muted small">No memory activity logged under this run.</p>`;
  return `<details><summary>Memory in this run: ${e(summary)}</summary><ul class="plain">${entries
    .map((entry) => logRow(entry, timeZone))
    .join("")}</ul></details>`;
}

function runCard(run: RunWithActivity, timeZone: string) {
  const id = e(run.id);
  const status = runStatusLabel(run);
  const tone = status.tone === "running" ? "" : ` ${status.tone}`;
  return `<article aria-labelledby="run-${id}">
<div class="tags"><span class="tag${tone}">${e(status.words)}</span><h3 id="run-${id}">${e(run.job || "Run")}</h3><span class="muted small">${e(
    whenLabel(run.startedAt, timeZone),
  )}${run.harness ? ` · ${e(run.harness)}` : ""} · run ${e(run.id.slice(0, 8))}</span></div>
${run.summary ? `<p class="muted pre">${e(run.summary)}</p>` : ""}
${run.needsDecision ? `<p class="pre small"><strong>Asked: </strong>${e(run.needsDecision)}</p>` : ""}
${run.decision ? `<p class="pre small"><strong>Your answer: </strong>${e(run.decision)}</p>` : ""}
${run.threadUrl ? `<p class="small">${threadAnchor(run.threadUrl)}</p>` : ""}
${runActivity(run, timeZone)}
</article>`;
}

function definition(department: AgentDefinition) {
  const routines = department.routines.length
    ? `<ul class="plain">${department.routines
        .map((r) => `<li><strong>${e(routineLabel(r))}</strong>${r.prompt ? `<p class="text small">${e(r.prompt)}</p>` : ""}</li>`)
        .join("")}</ul>`
    : `<p class="muted small">No routines: it runs when asked.</p>`;
  return `<section aria-labelledby="definition"><h2 id="definition">Definition</h2>
${textBlock("What it does", department.description)}
${facts(departmentFacts(department).map((f) => `<span>${e(f)}</span>`))}
<div><span class="label">Routines</span>${routines}</div>
<details><summary>Show the prompt (${department.prompt.length.toLocaleString("en-US")} characters)</summary><p class="text small">${e(department.prompt)}</p></details>
<p class="muted small">Changes to a department go through your inbox: ask any session to propose one.</p>
</section>`;
}

export function departmentPage(data: DepartmentPageData): string {
  const { department, timeZone } = data;
  const action = `/departments/${encodeURIComponent(department.name)}`;
  return page(
    `The ${department.name} department`,
    `<header class="top"><div><p class="small"><a href="/">← Back to what needs you</a></p><h1>The ${e(department.name)} department</h1><p class="muted">${e(department.description)}</p></div></header>
${definition(department)}
${section(
  "runs",
  "Runs",
  "Its runs, newest first, with each one's thread when it has one and the memory activity its calls logged under it.",
  data.runs,
  data.runs.ok ? data.runs.value.map((run) => runCard(run, timeZone)).join("") : "",
  "No runs yet. Runs appear when it reports with report_run.",
)}
${memoryLogSection(data.memoryLog, timeZone, action, data.logOp)}
${section(
  "exchanges",
  "Exchanges",
  "Questions it asked or was asked, and the answers.",
  data.exchanges,
  data.exchanges.ok ? data.exchanges.value.map((x) => exchangeCard(x, timeZone)).join("") : "",
  "No exchanges yet.",
)}`,
  );
}
