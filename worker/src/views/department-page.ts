// A department's own page at `/departments/<name>`: its definition (what it
// does, how it runs, its approval rule and routines), its runs newest first
// with their status, thread link (when one was attached) and the memory
// activity logged under each, its memory log entries and its
// exchanges with other departments. Read-only: changes still go through the
// inbox. Every string is escaped; no scripts. What agents wrote (summaries,
// questions, the prompt) is Markdown read into blocks and drawn as text.
import {
  departmentFacts,
  harbour,
  hueOf,
  memoryRefMap,
  prose,
  reviewText,
  routineLabel,
  runActivitySummary,
  runStatusLabel,
  runsThisWeek,
  runUsageLabel,
  whenLabel,
} from "../models/approval.ts";
import {
  isWaitingOnOwner,
  MIRROR_LIMITS,
  type AgentDefinition,
  type Exchange,
  type MemoryLogEntry,
  type MemoryLogOp,
  type MemoryRef,
  type Run,
} from "../models/mirror.ts";
import type { Loaded } from "../models/front-page.ts";
import { exchangeCard, facts, logRow, memoryLogSection, section, textBlock, threadAnchor } from "./parts.ts";
import { houseSvg } from "./harbour.ts";
import { escapeHtml as e, page } from "./html.ts";
import { markdownHtml } from "./markdown-html.ts";
import { markdownWords } from "../models/markdown.ts";

/** A run with the memory activity its calls logged under its id (list_runs with activity=true; only the newest runs carry it). */
export type RunWithActivity = Run & { activity?: MemoryLogEntry[] };

export interface DepartmentPageData {
  department: AgentDefinition;
  runs: Loaded<RunWithActivity[]>;
  memoryLog: Loaded<MemoryLogEntry[]>;
  exchanges: Loaded<Exchange[]>;
  /** What the memory ids in the runs' activity and the memory log stand for; ids not among them show bare. */
  memories: readonly MemoryRef[];
  logOp?: MemoryLogOp;
  /** When the page is rendered (ISO), for "this week". */
  now: string;
  timeZone: string;
}

/** What memory did in this run: a one-line count, and the entries behind it. */
function runActivity(run: RunWithActivity, timeZone: string, refs: ReadonlyMap<string, MemoryRef>) {
  if (run.activity === undefined)
    return `<p class="muted small">Memory activity is shown for the newest ${MIRROR_LIMITS.runActivityRuns} runs.</p>`;
  const entries = run.activity;
  const summary = runActivitySummary(entries);
  if (!summary) return `<p class="muted small">No memory activity logged under this run.</p>`;
  return `<details><summary>Memory in this run: ${e(summary)}</summary><ul class="plain">${entries
    .map((entry) => logRow(entry, timeZone, refs))
    .join("")}</ul></details>`;
}

function runCard(run: RunWithActivity, timeZone: string, refs: ReadonlyMap<string, MemoryRef>) {
  const id = e(run.id);
  const status = runStatusLabel(run);
  const tone = status.tone === "running" ? "" : ` ${status.tone}`;
  return `<article aria-labelledby="run-${id}">
<div class="card-head"><h3 id="run-${id}">${e(run.job || "Run")}</h3><span class="tag${tone}">${e(status.words)}</span></div>
<p class="meta-line">${e(whenLabel(run.startedAt, timeZone))}${run.harness ? ` · ${e(run.harness)}` : ""} · run ${e(run.id.slice(0, 8))}${
    run.sessionId ? ` · session ${e(run.sessionId.slice(0, 12))}` : ""
  }</p>
${markdownHtml(prose(run.summary))}
${markdownHtml(prose(run.needsDecision), "quote small")}
${run.decision ? `<p class="pre small"><strong>Your answer: </strong>${e(run.decision)}</p>` : ""}
${run.threadUrl ? `<p class="small sans">${threadAnchor(run.threadUrl)}</p>` : ""}
${runUsageLabel(run) ? `<p class="meta-line">${e(runUsageLabel(run))}</p>` : ""}
${runActivity(run, timeZone, refs)}
</article>`;
}

function definition(department: AgentDefinition) {
  const routines = department.routines.length
    ? `<ul class="plain">${department.routines
        .map((r) => `<li><strong>${e(routineLabel(r))}</strong>${markdownHtml(reviewText(r.prompt), "text small")}</li>`)
        .join("")}</ul>`
    : `<p class="muted small">No routines: it runs when asked.</p>`;
  return `<section aria-labelledby="definition"><h2 id="definition">Definition</h2>
${textBlock("What it does", reviewText(department.description))}
${facts(departmentFacts(department).map((f) => `<span>${e(f)}</span>`))}
<div><span class="label">Routines</span>${routines}</div>
<details><summary>Show the prompt (${department.prompt.length.toLocaleString("en-US")} characters)</summary>${markdownHtml(reviewText(department.prompt), "text small")}</details>
<p class="muted small">Changes to a department go through your inbox: ask any session to propose one.</p>
</section>`;
}

export function departmentPage(data: DepartmentPageData): string {
  const { department, timeZone } = data;
  const runs = data.runs.ok ? data.runs.value : [];
  const refs = memoryRefMap(data.memories);
  const [house] = harbour([department], runsThisWeek(runs, data.now), runs.filter(isWaitingOnOwner));
  const action = `/departments/${encodeURIComponent(department.name)}`;
  return page(
    `The ${department.name} department`,
    `<header class="top banner hue-${hueOf(department.name)}"><div><p class="back"><a href="/">← The Mirror</a></p><span class="kicker">Department</span><h1>The ${e(department.name)} department</h1><p class="dek">${e(markdownWords(department.description))}</p></div>${house ? houseSvg(house) : ""}</header>
${definition(department)}
${section(
  "runs",
  "Runs",
  "Its runs, newest first, with each one's thread when it has one and the memory activity its calls logged under it: each memory with its namespace, type, pinned state and first line. Your private namespaces show the namespace and id only.",
  data.runs,
  data.runs.ok ? data.runs.value.map((run) => runCard(run, timeZone, refs)).join("") : "",
  "No runs yet. Runs appear when it reports with report_run.",
)}
${memoryLogSection(data.memoryLog, timeZone, action, data.logOp, refs)}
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
