// Context coverage: whether the owner's sessions get their memory at start,
// by engine, how often it was loaded twice, and what isn't measured. The
// numbers are counts only (no repository names, session ids or memory text),
// so mirror_metrics can report them and they can be sent on as they are. The
// rules about what counts (a session, a repeat, a miss that is "not
// measured", eval and test traffic) live here and nowhere else.

/** What a session was, when the engine was told: "" for real use. Eval and test sessions are counted apart from real use. */
export const TRAFFIC_TAGS = ["eval", "test"] as const;
export type TrafficTag = "" | (typeof TRAFFIC_TAGS)[number];
export const trafficTag = (value: string | undefined): TrafficTag => (value === "eval" || value === "test" ? value : "");

/** How a session started, as the engines' session-start hooks say it. */
export const START_SOURCES = ["startup", "resume", "clear", "compact"] as const;
export type StartSource = "" | (typeof START_SOURCES)[number];
export const startSource = (value: string | undefined): StartSource => START_SOURCES.find((known) => known === value) ?? "";

/** The repository named by a session-start call's namespaces (`repo:<name>`), or "". */
export function repoOfNamespaces(namespaces: readonly string[]): string {
  const repo = namespaces.find((n) => n.startsWith("repo:"));
  return repo ? repo.slice("repo:".length) : "";
}

/** A folder's last part, for a session that names no repository. */
export function folderName(cwd: string): string {
  const parts = cwd.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? "";
}

/** The engines that have a session-start hook. Each always has a line, so one that has gone quiet can't drop out. */
export const HOOKED_HARNESSES = ["claude-code", "codex", "opencode"] as const;

/** Rows each read takes at most; a window past them is reported as partial. */
export const COVERAGE_READ_LIMITS = { starts: 5000, usage: 5000, injections: 5000 } as const;

export interface SessionStartRow {
  sessionId: string;
  harness: string;
  repo: string;
  cwd: string;
  traffic: string;
  /** How it started: the session_start event's text. */
  source: string;
  at: string;
}

/** A session the kit read from an engine's own logs (the spend page's usage), whether or not a hook ran in it. */
export interface UsageSessionRow {
  sessionId: string;
  harness: string;
  project: string;
}

export interface InjectionRow {
  sessionId: string;
  at: string;
  harness: string;
  repo: string;
  namespaces: string[];
  source: string;
  traffic: string;
  memoryIds: string[];
  contextChars: number | null;
}

export interface CoverageInput {
  /** The start of the window (ISO). Every row passed in is already at or after it. */
  since: string;
  starts: readonly SessionStartRow[];
  usage: readonly UsageSessionRow[];
  injections: readonly InjectionRow[];
  /** `missed` rows in the window, and when captured conversation was last read (marked processed), if ever. */
  misses: number;
  lastProcessedTurnAt: string | null;
  backlog: { turns: number; oldestAt: string | null };
  /** Whether any read stopped at its row limit. */
  truncated: boolean;
}

/**
 * never: a hook ran in its sessions but none got memory. no-hook: seen only in the engine's own logs. partial: some
 * sessions with a hook got none. covered: every one did. idle: no sessions in the window.
 */
export const COVERAGE_STATES = ["never", "no-hook", "partial", "covered", "idle"] as const;
export type CoverageState = (typeof COVERAGE_STATES)[number];

/** The counts for a set of sessions. */
export interface CoverageCounts {
  sessions: number;
  /** Sessions in which a session-start hook reported (a start event or an injection). */
  hookRan: number;
  /** Sessions that got memory at least once. */
  injected: number;
  /** A hook ran but no memory came back, other than resumes. */
  notInjected: number;
  /**
   * Sessions whose only starts in the window were resumes, with no injection: the kit leaves memory out of a resume
   * that already had it, so these carry it from an earlier start. Counted apart, never as missed.
   */
  resumedOnly: number;
  /** Seen only in the engine's own logs: no session-start hook reported at all. */
  noHook: number;
  injections: number;
  /** Injections into a session that already had one. */
  repeats: number;
  sessionsWithRepeats: number;
  /** Repositories (or folders) the sessions ran in, and those where a hook ran but no session got memory. Counts, never names. */
  repos: number;
  reposNeverInjected: number;
}

export interface HarnessCoverage extends CoverageCounts {
  harness: string;
  lastInjectionAt: string | null;
  state: CoverageState;
}

export interface CoverageSummary extends CoverageCounts {
  since: string;
  /** Of the sessions a hook ran in, the share that got memory; null with none. */
  rate: number | null;
  /** Mean characters an injection added, over those that recorded it; null when none did. */
  averageChars: number | null;
  /** The most injections any one session got. */
  mostInOneSession: number;
  /** Injections by how the session started; "unrecorded" for older kits and rows. */
  bySource: Record<"startup" | "resume" | "clear" | "compact" | "unrecorded", number>;
  /** Distinct memories loaded at session start. */
  memoriesLoaded: number;
  byHarness: HarnessCoverage[];
  /** Eval and test sessions, counted apart: none of them is in the numbers above. */
  tests: { sessions: number; eval: number; test: number; injections: number };
  /** Only the reader of captured conversation reports misses: when nothing read any in the window, they are not measured. */
  misses: { measured: boolean; count: number; lastProcessedAt: string | null };
  /** Captured turns waiting to be read, and when the oldest arrived. */
  backlog: { turns: number; oldestAt: string | null };
  /** True when a read hit its row limit, so the counts are a lower bound. */
  partial: boolean;
}

/**
 * Whether misses are measured: only something reading captured conversation (the gardener) reports them, so with
 * none reported and nothing read since `since`, the count is "not measured", not zero.
 */
export function missesMeasured(lastProcessedTurnAt: string | null, since: string, reported = 0): boolean {
  return reported > 0 || (lastProcessedTurnAt !== null && lastProcessedTurnAt >= since);
}

interface SessionFacts {
  harness: string;
  repo: string;
  traffic: TrafficTag;
  hookRan: boolean;
  /** Every start event in the window was a resume. */
  onlyResumes: boolean;
  injections: InjectionRow[];
}

/** Joins the window's session starts, engine usage and injections on session id, one entry per session. */
function sessionsOf(input: CoverageInput): SessionFacts[] {
  const sessions = new Map<string, SessionFacts>();
  const facts = (sessionId: string) => {
    let found = sessions.get(sessionId);
    if (!found) {
      found = { harness: "", repo: "", traffic: "", hookRan: false, onlyResumes: true, injections: [] };
      sessions.set(sessionId, found);
    }
    return found;
  };
  // Injections name the repository the kit resolved (from the git remote), so they win; then start events, then usage.
  for (const inj of input.injections) {
    if (!inj.sessionId) continue;
    const s = facts(inj.sessionId);
    s.injections.push(inj);
    s.hookRan = true;
    s.harness ||= inj.harness;
    s.repo ||= inj.repo || repoOfNamespaces(inj.namespaces);
    s.traffic ||= trafficTag(inj.traffic);
  }
  for (const start of input.starts) {
    if (!start.sessionId) continue;
    const s = facts(start.sessionId);
    s.hookRan = true;
    s.harness ||= start.harness;
    s.repo ||= start.repo || folderName(start.cwd);
    s.traffic ||= trafficTag(start.traffic);
    if (start.source !== "resume") s.onlyResumes = false;
  }
  for (const used of input.usage) {
    if (!used.sessionId) continue;
    const s = facts(used.sessionId);
    s.harness ||= used.harness;
    s.repo ||= used.project;
  }
  for (const s of sessions.values()) {
    s.harness ||= "unknown";
    // A session seen only in usage logs had no start at all; one with an injection isn't "resume only".
    if (!s.hookRan || s.injections.length) s.onlyResumes = false;
  }
  return [...sessions.values()];
}

const repoKey = (s: SessionFacts) => s.repo || "(no folder)";

function countsOf(all: readonly SessionFacts[]): CoverageCounts {
  const resumedOnly = all.filter((s) => s.onlyResumes).length;
  // Resume-only sessions carry memory from an earlier start: kept out of the hook and missed counts.
  const sessions = all.filter((s) => !s.onlyResumes);
  const hookRan = sessions.filter((s) => s.hookRan).length;
  const injected = sessions.filter((s) => s.injections.length > 0).length;
  const injections = sessions.reduce((n, s) => n + s.injections.length, 0);
  const withHook = new Set(sessions.filter((s) => s.hookRan).map(repoKey));
  const gotMemory = new Set(sessions.filter((s) => s.injections.length > 0).map(repoKey));
  return {
    sessions: all.length,
    hookRan,
    injected,
    notInjected: hookRan - injected,
    resumedOnly,
    noHook: sessions.length - hookRan,
    injections,
    repeats: injections - injected,
    sessionsWithRepeats: sessions.filter((s) => s.injections.length > 1).length,
    repos: new Set(all.map(repoKey)).size,
    reposNeverInjected: [...withHook].filter((repo) => !gotMemory.has(repo)).length,
  };
}

function stateOf(counts: CoverageCounts): CoverageState {
  if (counts.sessions === 0) return "idle";
  // Only resumes: the hook ran, and the memory came with each session's earlier start.
  if (counts.sessions === counts.resumedOnly) return "covered";
  if (counts.hookRan === 0) return "no-hook";
  if (counts.injected === 0) return "never";
  return counts.injected < counts.hookRan ? "partial" : "covered";
}

const STATE_ORDER: Record<CoverageState, number> = { never: 0, "no-hook": 1, partial: 2, covered: 3, idle: 4 };

/** The coverage counts for one window. Pure: everything it needs is in `input`. */
export function coverageSummary(input: CoverageInput): CoverageSummary {
  const all = sessionsOf(input);
  const real = all.filter((s) => s.traffic === "");
  const tests = all.filter((s) => s.traffic !== "");

  const harnesses = [...new Set([...HOOKED_HARNESSES, ...real.map((s) => s.harness)])];
  const byHarness: HarnessCoverage[] = harnesses
    .map((harness) => {
      const mine = real.filter((s) => s.harness === harness);
      const counts = countsOf(mine);
      const last = mine.flatMap((s) => s.injections.map((inj) => inj.at)).reduce<string | null>((a, b) => (!a || b > a ? b : a), null);
      return { harness, ...counts, lastInjectionAt: last, state: stateOf(counts) };
    })
    .sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || b.sessions - a.sessions || a.harness.localeCompare(b.harness));

  const injectionRows = real.flatMap((s) => s.injections);
  const sized = injectionRows.flatMap((inj) => (inj.contextChars === null ? [] : [inj.contextChars]));
  const bySource = { startup: 0, resume: 0, clear: 0, compact: 0, unrecorded: 0 };
  for (const inj of injectionRows) bySource[startSource(inj.source) || "unrecorded"] += 1;
  const counts = countsOf(real);

  return {
    since: input.since,
    ...counts,
    rate: counts.hookRan ? Math.round((counts.injected / counts.hookRan) * 1000) / 1000 : null,
    averageChars: sized.length ? Math.round(sized.reduce((a, b) => a + b, 0) / sized.length) : null,
    mostInOneSession: real.reduce((n, s) => Math.max(n, s.injections.length), 0),
    bySource,
    memoriesLoaded: new Set(injectionRows.flatMap((inj) => inj.memoryIds)).size,
    byHarness,
    tests: {
      sessions: tests.length,
      eval: tests.filter((s) => s.traffic === "eval").length,
      test: tests.filter((s) => s.traffic === "test").length,
      injections: tests.reduce((n, s) => n + s.injections.length, 0),
    },
    misses: {
      measured: missesMeasured(input.lastProcessedTurnAt, input.since, input.misses),
      count: input.misses,
      lastProcessedAt: input.lastProcessedTurnAt,
    },
    backlog: input.backlog,
    partial: input.truncated,
  };
}
