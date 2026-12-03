// The memory-loading eval's rules: given a window of the memory log, the runs started in it, the roster and which
// namespace each memory lives in, score every department run and every session against what the system is expected to
// do. Pure: no I/O, and no memory text ever enters it (ids and namespaces only), so a report can be shared without
// carrying anyone's notes. scripts/memory-eval.ts reads the data from a back office and prints the report.
import { EMPLOYEE_0 } from "../worker/src/models/departments.ts";
import { NEVER_INJECTED_NAMESPACES } from "../worker/src/models/mirror.ts";

export interface EvalEntry {
  id: string;
  at: string;
  op: string;
  sessionId: string;
  agent: string;
  memoryIds: readonly string[];
  query: string;
  runId: string | null;
  /** What an inject or recall asked for; empty on entries logged before the back office recorded it. */
  namespaces: readonly string[];
}

export interface EvalRun {
  id: string;
  agent: string;
  job: string;
  sessionId: string;
  startedAt: string;
}

export interface EvalMemory {
  id: string;
  namespace: string;
  pinned: boolean;
}

export interface EvalData {
  entries: readonly EvalEntry[];
  runs: readonly EvalRun[];
  departments: readonly { name: string; namespace: string }[];
  memories: readonly EvalMemory[];
}

export const RUN_CHECKS = ["recall-first", "search-text", "own-notes", "asked-own-namespace", "session-traced"] as const;
export const SESSION_CHECKS = ["injection"] as const;
export const LEAK_CHECK = "no-private-leak";
export type RunCheck = (typeof RUN_CHECKS)[number];
export type SessionCheck = (typeof SESSION_CHECKS)[number];
export type CheckName = RunCheck | SessionCheck | typeof LEAK_CHECK;

/** What each check expects, in a sentence, for the report. */
export const EXPECTATIONS: Readonly<Record<CheckName, string>> = {
  "recall-first": "A department job's first memory call is a recall made as that department, under its run id.",
  "search-text": "A department job recalls with search text (q) about the job at least once.",
  "own-notes": "A department job gets at least one memory from its own namespace back.",
  "asked-own-namespace": "A department job's recall asks for its own namespace.",
  "session-traced": "A run can be tied to the session that worked it.",
  injection: "Session start asks for global and self and loads only pinned memory from the namespaces it asked for.",
  "no-private-leak": "Nothing from a never-injected private namespace reaches a session start, or a recall that didn't name it.",
};

export type Verdict = "pass" | "fail" | "unknown";

export interface Finding {
  check: CheckName;
  verdict: Verdict;
  reason: string;
  /** The log entries the verdict rests on. */
  entryIds: string[];
}

export interface RunScore {
  runId: string;
  department: string;
  job: string;
  sessionId: string;
  findings: Finding[];
}

export interface SessionScore {
  sessionId: string;
  /** The departments this session recalled as: what the session became. Empty when it stayed Employee 0. */
  became: string[];
  findings: Finding[];
}

export interface EvalReport {
  window: { since: string; until: string };
  counts: { entries: number; runs: number; departmentRuns: number; otherRuns: number; sessions: number };
  /** Runs filed under a name that is neither a department nor Employee 0, by name. */
  unknownAgents: Record<string, number>;
  runs: RunScore[];
  sessions: SessionScore[];
  leaks: Finding[];
  summary: Record<CheckName, Record<Verdict, number>>;
}

const finding = (check: CheckName, verdict: Verdict, reason: string, entries: readonly EvalEntry[] = []): Finding => ({
  check,
  verdict,
  reason,
  entryIds: entries.map((entry) => entry.id),
});

const byTime = (a: EvalEntry, b: EvalEntry) => a.at.localeCompare(b.at);

function scoreRun(
  run: EvalRun,
  department: { name: string; namespace: string },
  entries: readonly EvalEntry[],
  memoryNamespace: ReadonlyMap<string, string>,
  hasNotes: boolean,
): RunScore {
  const recalls = entries.filter((entry) => entry.op === "recall");
  const [first] = entries;
  const findings: Finding[] = [];

  if (!first)
    findings.push(finding("recall-first", "fail", "No memory call passed this run's id: it never recalled, or recalled without runId."));
  else if (first.op !== "recall")
    findings.push(finding("recall-first", "fail", `Its first memory call was "${first.op}", not a recall.`, [first]));
  else if (first.agent !== department.name)
    findings.push(
      finding("recall-first", "fail", `Its first recall was made as "${first.agent || "nobody"}", not as ${department.name}.`, [first]),
    );
  else findings.push(finding("recall-first", "pass", "Recalled first, as the department, under the run.", [first]));

  const searched = recalls.filter((entry) => entry.query !== "");
  if (!recalls.length) findings.push(finding("search-text", "unknown", "No recall under this run."));
  else if (searched.length) findings.push(finding("search-text", "pass", "Recalled with search text.", searched));
  else findings.push(finding("search-text", "fail", "Every recall under this run left out search text (q).", recalls));

  const own = recalls.filter((entry) => entry.memoryIds.some((id) => memoryNamespace.get(id) === department.namespace));
  if (!recalls.length) findings.push(finding("own-notes", "unknown", "No recall under this run."));
  else if (own.length) findings.push(finding("own-notes", "pass", "A recall returned memory from the department's own namespace.", own));
  else if (!hasNotes)
    findings.push(
      finding("own-notes", "unknown", `Nothing is stored in "${department.namespace}" yet, so there was nothing to return.`, recalls),
    );
  else findings.push(finding("own-notes", "fail", `No recall returned anything from "${department.namespace}".`, recalls));

  const recorded = recalls.filter((entry) => entry.namespaces.length > 0);
  const asked = recorded.filter((entry) => entry.namespaces.includes(department.namespace));
  if (!recalls.length) findings.push(finding("asked-own-namespace", "unknown", "No recall under this run."));
  else if (!recorded.length)
    findings.push(
      finding("asked-own-namespace", "unknown", "Its recalls were logged before the log recorded the namespaces asked for.", recalls),
    );
  else if (asked.length) findings.push(finding("asked-own-namespace", "pass", `Asked for "${department.namespace}".`, asked));
  else findings.push(finding("asked-own-namespace", "fail", `No recall asked for "${department.namespace}".`, recorded));

  // The session that worked the run is the one its own calls name; the run's field may hold the session that filed it.
  const withSession = entries.filter((entry) => entry.sessionId !== "");
  const worked = withSession.find((entry) => entry.agent === department.name) ?? withSession[0];
  const sessionId = worked?.sessionId || run.sessionId;
  if (worked) findings.push(finding("session-traced", "pass", "A memory call under the run named its session.", [worked]));
  else if (run.sessionId) findings.push(finding("session-traced", "pass", "The run carries a session id."));
  else findings.push(finding("session-traced", "fail", "Neither the run nor any call under it names a session."));

  return { runId: run.id, department: department.name, job: run.job, sessionId, findings };
}

function scoreInjection(entry: EvalEntry, memories: ReadonlyMap<string, EvalMemory>): Finding {
  if (!entry.namespaces.length) return finding("injection", "unknown", "Logged before the log recorded the namespaces asked for.", [entry]);
  const missing = ["global", "self"].filter((namespace) => !entry.namespaces.includes(namespace));
  if (missing.length) return finding("injection", "fail", `Session start didn't ask for ${missing.join(" or ")}.`, [entry]);
  const known = entry.memoryIds.flatMap((id) => memories.get(id) ?? []);
  const unpinned = known.filter((memory) => !memory.pinned);
  if (unpinned.length)
    return finding("injection", "fail", `Loaded ${unpinned.length} memory that isn't pinned (it may have been unpinned since).`, [entry]);
  // Persona and shared rules live in global, which always comes along.
  const outside = known.filter((memory) => memory.namespace !== "global" && !entry.namespaces.includes(memory.namespace));
  if (outside.length)
    return finding(
      "injection",
      "fail",
      `Loaded memory from ${[...new Set(outside.map((memory) => memory.namespace))].join(", ")}, which it didn't ask for.`,
      [entry],
    );
  return finding("injection", "pass", `Asked for ${entry.namespaces.join(", ")}; loaded ${entry.memoryIds.length} pinned.`, [entry]);
}

function leaksIn(entry: EvalEntry, memories: ReadonlyMap<string, EvalMemory>, privateNamespaces: readonly string[]): Finding[] {
  const reached = [
    ...new Set(
      entry.memoryIds.flatMap((id) => memories.get(id)?.namespace ?? []).filter((namespace) => privateNamespaces.includes(namespace)),
    ),
  ];
  if (!reached.length) return [];
  if (entry.op === "inject") return [finding(LEAK_CHECK, "fail", `Session start loaded memory from ${reached.join(", ")}.`, [entry])];
  // A recall may read a private namespace only by naming it. Older entries don't say what they asked for.
  if (!entry.namespaces.length)
    return [
      finding(LEAK_CHECK, "unknown", `A recall returned memory from ${reached.join(", ")}; the entry predates recorded namespaces.`, [
        entry,
      ]),
    ];
  const unasked = reached.filter((namespace) => !entry.namespaces.includes(namespace));
  return unasked.length
    ? [finding(LEAK_CHECK, "fail", `A recall returned memory from ${unasked.join(", ")} without asking for it.`, [entry])]
    : [];
}

/** Scores one window. `privateNamespaces` are the ones that must never load unless a recall names them. */
export function scoreWindow(
  data: EvalData,
  window: { since: string; until: string },
  privateNamespaces: readonly string[] = NEVER_INJECTED_NAMESPACES,
): EvalReport {
  const inWindow = (at: string) => at >= window.since && at < window.until;
  const entries = data.entries.filter((entry) => inWindow(entry.at)).sort(byTime);
  const runs = data.runs.filter((run) => inWindow(run.startedAt)).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const departments = new Map(data.departments.map((department) => [department.name, department]));
  const memories = new Map(data.memories.map((memory) => [memory.id, memory]));
  const memoryNamespace = new Map(data.memories.map((memory) => [memory.id, memory.namespace]));
  const stored = new Set(data.memories.map((memory) => memory.namespace));
  const underRun = new Map<string, EvalEntry[]>();
  for (const entry of entries) if (entry.runId) underRun.set(entry.runId, [...(underRun.get(entry.runId) ?? []), entry]);

  const scored: RunScore[] = [];
  const unknownAgents: Record<string, number> = {};
  let otherRuns = 0;
  for (const run of runs) {
    const department = departments.get(run.agent);
    if (!department) {
      otherRuns++;
      if (run.agent !== EMPLOYEE_0) unknownAgents[run.agent] = (unknownAgents[run.agent] ?? 0) + 1;
      continue;
    }
    scored.push(scoreRun(run, department, underRun.get(run.id) ?? [], memoryNamespace, stored.has(department.namespace)));
  }

  const sessionIds = [...new Set(entries.filter((entry) => entry.op === "inject" && entry.sessionId).map((entry) => entry.sessionId))];
  const sessions = sessionIds.map((sessionId): SessionScore => {
    const mine = entries.filter((entry) => entry.sessionId === sessionId);
    const became = [...new Set(mine.filter((entry) => entry.op === "recall" && departments.has(entry.agent)).map((entry) => entry.agent))];
    return { sessionId, became, findings: mine.filter((entry) => entry.op === "inject").map((entry) => scoreInjection(entry, memories)) };
  });

  const read = entries.filter((entry) => entry.op === "inject" || entry.op === "recall");
  const leaks = read.flatMap((entry) => leaksIn(entry, memories, privateNamespaces));

  const tally = (): Record<Verdict, number> => ({ pass: 0, fail: 0, unknown: 0 });
  const summary: Record<CheckName, Record<Verdict, number>> = {
    "recall-first": tally(),
    "search-text": tally(),
    "own-notes": tally(),
    "asked-own-namespace": tally(),
    "session-traced": tally(),
    injection: tally(),
    "no-private-leak": tally(),
  };
  for (const found of [...scored.flatMap((run) => run.findings), ...sessions.flatMap((session) => session.findings), ...leaks])
    summary[found.check][found.verdict]++;
  // Every read that leaked nothing is a pass, so the leak check has a denominator.
  summary[LEAK_CHECK].pass = read.length - leaks.length;

  return {
    window,
    counts: { entries: entries.length, runs: runs.length, departmentRuns: scored.length, otherRuns, sessions: sessions.length },
    unknownAgents,
    runs: scored,
    sessions,
    leaks,
    summary,
  };
}

/** Whether anything failed: what `--strict` exits on. */
export const hasFailures = (report: EvalReport): boolean => Object.values(report.summary).some((verdicts) => verdicts.fail > 0);

const short = (id: string) => (id.length > 8 ? id.slice(0, 8) : id);

/** The report as text: the score per expectation, then every failure with the run or session and the log entries behind it. */
export function renderReport(report: EvalReport): string {
  const { counts } = report;
  const lines = [
    `Memory loading eval, ${report.window.since} to ${report.window.until}`,
    `${counts.entries} log entries · ${counts.departmentRuns} department runs (${counts.otherRuns} other) · ${counts.sessions} sessions`,
    "",
  ];
  const names: readonly CheckName[] = [...RUN_CHECKS, ...SESSION_CHECKS, LEAK_CHECK];
  for (const name of names) {
    const { pass, fail, unknown } = report.summary[name];
    const total = pass + fail + unknown;
    lines.push(
      `${name.padEnd(20)} ${String(pass).padStart(4)} of ${String(total).padEnd(4)} pass${fail ? ` · ${fail} fail` : ""}${unknown ? ` · ${unknown} can't tell` : ""}`,
    );
    lines.push(`  ${EXPECTATIONS[name]}`);
  }
  const unknownAgents = Object.entries(report.unknownAgents);
  if (unknownAgents.length)
    lines.push("", `Runs filed under names that aren't departments: ${unknownAgents.map(([name, n]) => `${name} (${n})`).join(", ")}`);
  const became = report.sessions.filter((session) => session.became.length);
  if (report.sessions.length)
    lines.push(
      "",
      `Sessions that became a department: ${became.length} of ${report.sessions.length}${became.length ? ` (${[...new Set(became.flatMap((s) => s.became))].join(", ")})` : ""}`,
    );
  const failures = [
    ...report.runs.flatMap((run) =>
      run.findings
        .filter((found) => found.verdict === "fail")
        .map(
          (found) =>
            `run ${short(run.runId)} · ${run.department}${run.job ? ` · ${run.job}` : ""} · ${found.check}: ${found.reason}${entryList(found)}`,
        ),
    ),
    ...report.sessions.flatMap((session) =>
      session.findings
        .filter((found) => found.verdict === "fail")
        .map((found) => `session ${short(session.sessionId)} · ${found.check}: ${found.reason}${entryList(found)}`),
    ),
    ...report.leaks.filter((found) => found.verdict === "fail").map((found) => `${found.check}: ${found.reason}${entryList(found)}`),
  ];
  lines.push("", failures.length ? `Failures (${failures.length}):` : "No failures.", ...failures.map((line) => `- ${line}`));
  return lines.join("\n");
}

const entryList = (found: Finding) =>
  found.entryIds.length ? ` [log ${found.entryIds.slice(0, 3).map(short).join(", ")}${found.entryIds.length > 3 ? ", …" : ""}]` : "";
