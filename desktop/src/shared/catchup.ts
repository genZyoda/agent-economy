// "What you missed": everything that happened since the owner last looked,
// so they can open the app instead of asking an agent to catch them up. It
// gathers the back office's runs and inbox and, read-only, GitHub's pull
// requests, merges and deployments. Plain data and pure functions: the main
// process fetches, the window draws, and the tests check the rules here.
import type { SourceStatus } from "./model.ts";

export interface MissedRun {
  id: string;
  agent: string;
  job: string;
  status: "running" | "done" | "failed" | "needs_decision";
  /** One plain line: the start of the run's summary. */
  line: string;
  /** Waiting on the owner's answer (asked, not yet answered). */
  waiting: boolean;
  /** The exact question, for runs waiting on the owner. */
  question: string;
  /** Where the work happened: an http(s) or t3-thread:// link. */
  threadUrl?: string;
  startedAt: string;
  finishedAt?: string;
  updatedAt: string;
}

export type Checks = "passing" | "failing" | "pending" | "none";

export interface CheckLine {
  name: string;
  state: "passing" | "failing" | "pending";
}

export interface PullRequest {
  repo: string;
  number: number;
  title: string;
  url: string;
  draft: boolean;
  checks: Checks;
  conflicts: boolean;
  /** The head commit, in full: what a merge from the app is pinned to. */
  head?: string;
  createdAt: string;
  updatedAt: string;
  /** GitHub's review decision (APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED), if any. */
  review?: string;
  /** Each reviewer's latest verdict. */
  reviews?: { by: string; state: string }[];
  /** Every check on the latest commit. */
  checkList?: CheckLine[];
  size?: { additions: number; deletions: number; files: number };
  /** The first paragraph of the description. */
  summary?: string;
}

export interface Merge {
  repo: string;
  number: number;
  title: string;
  url: string;
  mergedAt: string;
}

export interface Deploy {
  repo: string;
  environment: string;
  at: string;
  sha: string;
  url: string;
}

/** A file, folder or link an agent run produced, found in what the run reported. */
export interface Produced {
  kind: "file" | "folder" | "link";
  /** What to show: the file name, or the link's host and last part. */
  label: string;
  /** An absolute path on this Mac, or an http(s) address. */
  target: string;
  at: string;
  job: string;
}

export interface CatchUpData {
  runs: MissedRun[];
  pulls: PullRequest[];
  merges: Merge[];
  deploys: Deploy[];
  produced: Produced[];
  inboxPending: number;
  github: SourceStatus;
  /** Where each repository's recent deployments went, from GitHub: what a merge there has led to. */
  deployTargets?: Record<string, string[]>;
  /** The run list was cut short before reaching the catch-up start. */
  truncated?: boolean;
}

export const emptyCatchUp = (): CatchUpData => ({
  runs: [],
  pulls: [],
  merges: [],
  deploys: [],
  produced: [],
  inboxPending: 0,
  github: { state: "unavailable", message: "Not set up" },
});

export const WINDOWS = ["last", "1h", "4h", "today"] as const;
export type CatchUpWindow = (typeof WINDOWS)[number];

export const WINDOW_LABELS: Record<CatchUpWindow, string> = {
  last: "Since you last looked",
  "1h": "Last hour",
  "4h": "Last 4 hours",
  today: "Today",
};

/** The first time, with nothing seen yet, "since you last looked" means the last four hours. */
export const FIRST_LOOK_HOURS = 4;

/** Where a window starts. `startOfDay` is the owner's midnight, as an ISO time. */
export function windowStart(w: CatchUpWindow, lastSeenAt: string | null, now: Date, startOfDay: string): string {
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
  if (w === "1h") return hoursAgo(1);
  if (w === "4h") return hoursAgo(4);
  if (w === "today") return startOfDay;
  return lastSeenAt ?? hoursAgo(FIRST_LOOK_HOURS);
}

// ------------------------------------------------------------- the view

export type RunEvent = "needs you" | "finished" | "failed" | "started";

export interface CatchUpView {
  since: string;
  /** Runs waiting on the owner's answer, whenever they were asked; `fresh` if asked in the window. */
  decisions: (MissedRun & { fresh: boolean })[];
  /** Open, non-draft pull requests: ready ones (checks passing, no conflicts) first. */
  pulls: (PullRequest & { ready: boolean })[];
  inboxPending: number;
  /** Runs that started, finished or failed in the window, newest first. */
  runs: (MissedRun & { event: RunEvent; at: string })[];
  merges: Merge[];
  deploys: Deploy[];
  produced: Produced[];
  /** How many things happened in the window, for the tab's badge. */
  newCount: number;
}

const after = (iso: string | undefined, since: string) => !!iso && iso >= since;

function runEvent(r: MissedRun, since: string): { event: RunEvent; at: string } | undefined {
  if (r.waiting && after(r.updatedAt, since)) return { event: "needs you", at: r.updatedAt };
  if (r.status === "done" && after(r.finishedAt ?? r.updatedAt, since)) return { event: "finished", at: r.finishedAt ?? r.updatedAt };
  if (r.status === "failed" && after(r.finishedAt ?? r.updatedAt, since)) return { event: "failed", at: r.finishedAt ?? r.updatedAt };
  if (after(r.startedAt, since)) return { event: "started", at: r.startedAt };
  return undefined;
}

export function catchUpView(data: CatchUpData, since: string): CatchUpView {
  const decisions = data.runs
    .filter((r) => r.waiting)
    .map((r) => ({ ...r, fresh: after(r.updatedAt, since) }))
    .sort((a, b) => Number(b.fresh) - Number(a.fresh) || b.updatedAt.localeCompare(a.updatedAt));
  const pulls = data.pulls
    .filter((p) => !p.draft)
    .map((p) => ({ ...p, ready: p.checks === "passing" && !p.conflicts }))
    .sort((a, b) => Number(b.ready) - Number(a.ready) || b.updatedAt.localeCompare(a.updatedAt));
  const runs = data.runs
    .flatMap((r) => {
      const e = runEvent(r, since);
      return e ? [{ ...r, ...e }] : [];
    })
    .sort((a, b) => b.at.localeCompare(a.at));
  const merges = data.merges.filter((m) => after(m.mergedAt, since)).sort((a, b) => b.mergedAt.localeCompare(a.mergedAt));
  const deploys = data.deploys.filter((d) => after(d.at, since)).sort((a, b) => b.at.localeCompare(a.at));
  const known = new Set([...data.pulls.map((p) => p.url), ...data.merges.map((m) => m.url)]);
  const seenTargets = new Set<string>();
  const produced = data.produced
    .filter((p) => after(p.at, since) && !known.has(p.target))
    .sort((a, b) => b.at.localeCompare(a.at))
    .filter((p) => !seenTargets.has(p.target) && !!seenTargets.add(p.target));
  return {
    since,
    decisions,
    pulls,
    inboxPending: data.inboxPending,
    runs,
    merges,
    deploys,
    produced,
    newCount: runs.length + merges.length + deploys.length,
  };
}

// ------------------------------------------------- what a run produced

const URL_RE = /https?:\/\/[^\s<>"'`)\]]+/g;
const PATH_RE = /(?:^|[\s("'`])((?:~|\/Users\/[^/\s"'`]+)\/[^\s"'`<>()]+)/g;
const trimEnd = (s: string) => s.replace(/[.,;:!?]+$/, "");

/** Links and home-folder paths mentioned in a run's text, in order, without duplicates. */
export function mentionedTargets(text: string): { urls: string[]; paths: string[] } {
  const urls = [...text.matchAll(URL_RE)].map((m) => trimEnd(m[0]));
  const paths = [...text.matchAll(PATH_RE)].flatMap((m) => (m[1] ? [trimEnd(m[1])] : []));
  return { urls: [...new Set(urls)], paths: [...new Set(paths)] };
}

/** A link's words in lists: the same as in briefs. */
export const linkLabel = (url: string): string => linkTitle(url);
const ID_LIKE = /^[A-Za-z0-9_-]{16,}$|^[0-9a-f-]{12,}$/i;

/** A path segment with its percent escapes read; one that is malformed ("100%") stays as written. */
function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/**
 * Words for a bare address in a brief or question, so it reads as a link and
 * not a raw URL: "agent-economy #14", "Claude artifact", "example.com/evals".
 */
export function linkTitle(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  if (u.protocol === "t3-thread:") return "the thread";
  const host = u.hostname.replace(/^www\./, "");
  const parts = u.pathname.split("/").filter(Boolean).map(decoded);
  if (host === "github.com" && parts.length >= 2) {
    const [, repo, kind, n] = parts;
    if (kind === "pull" && n) return `${repo} #${n}`;
    if (kind === "issues" && n) return `${repo} issue #${n}`;
    return `${parts[0]}/${repo}`;
  }
  if (host === "claude.ai" && parts.includes("artifact")) return "Claude artifact";
  if (host === "docs.google.com")
    return parts[0] === "spreadsheets" ? "Google Sheet" : parts[0] === "presentation" ? "Google Slides" : "Google Doc";
  const last = parts[parts.length - 1];
  return last && last.length <= 28 && /[a-z]/i.test(last) && !ID_LIKE.test(last) ? `${host}/${last}` : host;
}

/** The first sentence or line of a summary, clipped. */
export function oneLine(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const sentence = /^(.+?[.!?])(\s|$)/.exec(flat)?.[1] ?? flat;
  return sentence.length > max ? `${sentence.slice(0, max - 1).trimEnd()}…` : sentence;
}

/** Links the window may open: web addresses and T3 Code thread links. */
export function openableLink(raw: string): string | undefined {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:" || u.protocol === "t3-thread:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}
