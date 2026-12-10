// What the detail pane needs to decide without opening anything else: the
// whole question, what the agent did, the pull requests it is about (with
// checks, reviews and what merging has deployed before), its thread, and the
// files and links it made. Answering a run and deciding a proposal happen in
// the pane, through the approval page's own session (main/approval.ts). Pure functions, tested.
import { linkLabel, mentionedTargets, type PullRequest } from "./catchup.ts";
import type { QueueItem } from "./model.ts";

export interface BriefLink {
  label: string;
  url: string;
}

export interface BriefFile {
  kind: "file" | "folder";
  label: string;
  /** Absolute path, checked to exist inside the home folder. */
  target: string;
  /** The path as the text wrote it, so a mention can be matched to this file. */
  raw: string;
}

export interface Proposal {
  /** The inbox item's id: what Approve and Deny decide. */
  id: string;
  /** What it would change, as the proposer wrote it (Markdown); the pane draws its start. */
  text: string;
  reason: string;
  agent: string;
  /** The memory layer it would write to (`global`, `self`, a department's), when it names one. */
  namespace?: string;
  at: string;
  answerUrl?: string;
  /** The run that filed it, and that run's thread when it has one: where a message to the agent goes. */
  runId?: string;
  threadUrl?: string;
}

export interface DecisionBrief {
  kind: "run" | "inbox" | "pull";
  /** The full question, as the agent asked it. */
  question: string;
  /** What the agent did: its run summary, in full. */
  context: string;
  agent?: string;
  job?: string;
  askedAt?: string;
  threadUrl?: string;
  /** The approval page, opened at this item. */
  answerUrl?: string;
  /** What to do there, in the page's own words. */
  howToAnswer: string;
  /** Pull requests the question is about. */
  pulls: PullRequest[];
  /** Where each linked repository's merges have deployed before (from GitHub). */
  deployTargets: Record<string, string[]>;
  links: BriefLink[];
  files: BriefFile[];
  /** Raw home-folder paths the text mentions, before they are checked on this Mac. */
  paths: string[];
  proposals?: Proposal[];
  /** For a run's question: the run, and its updatedAt as last read (an answer is refused if the run changed since). */
  runId?: string;
  runUpdatedAt?: string;
}

export const RUN_HOW =
  'Type your answer under "Your answer" and press "Send answer"; the agent picks it up from the back office. "Ask" starts a side session about it if you want to talk it through first.';
export const INBOX_HOW =
  '"Approve" and "Deny" on each proposal decide it here, through the approval page\'s own sign-in (once per app run, on your back office\'s login page). "Full context" shows what approving changes and the run it came from; "Ask" starts a side session about it. "Message" sends a note with your decision, or your words to the agent that filed it. Approved rules apply to every agent from then on.';
export const PULL_HOW =
  "\"Merge\" asks you once to confirm, naming the pull request, the commit and the method, then merges it on GitHub at that commit. It refuses if new commits arrived, checks aren't green, or GitHub can't merge it.";

/** The owner page, opened at one item: a run's card is on the page itself, a proposal's on its More page (`/more`). */
export function deepLink(approvalPageUrl: string | undefined, kind: "run" | "inbox", id: string): string | undefined {
  if (!approvalPageUrl) return undefined;
  const base = approvalPageUrl.replace(/#.*$/, "");
  const page = kind === "inbox" ? `${base.replace(/\/$/, "")}/more` : base;
  return `${page}#${kind}-${encodeURIComponent(id)}`;
}

const PULL_URL = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/;

/** Links and paths in a run's text, with GitHub pull request links set aside to be matched. */
export function briefTargets(text: string): { links: BriefLink[]; paths: string[]; pullRefs: { repo: string; number: number }[] } {
  const { urls, paths } = mentionedTargets(text);
  const pullRefs: { repo: string; number: number }[] = [];
  const links: BriefLink[] = [];
  for (const url of urls) {
    const m = PULL_URL.exec(url);
    if (m?.[1] && m[2]) pullRefs.push({ repo: m[1].toLowerCase(), number: Number(m[2]) });
    else links.push({ label: linkLabel(url), url });
  }
  return { links, paths, pullRefs };
}

/**
 * The pull requests a question is about: GitHub links to them, or "PR #14"
 * and "#14" style mentions. A bare number matches only when one open pull
 * request has it, or when its repository's name is in the text too.
 */
export function pullsMentioned(text: string, pulls: readonly PullRequest[]): PullRequest[] {
  const { pullRefs } = briefTargets(text);
  const found = new Map<string, PullRequest>();
  const key = (p: PullRequest) => `${p.repo.toLowerCase()}#${p.number}`;
  for (const ref of pullRefs) {
    const p = pulls.find((x) => x.repo.toLowerCase() === ref.repo && x.number === ref.number);
    if (p) found.set(key(p), p);
  }
  const lower = text.toLowerCase();
  const numbers = new Set([...text.matchAll(/(?:\bPRs?\s*|\bpull request\s*|(?:,|and|&)\s*)#(\d{1,6})\b/gi)].map((m) => Number(m[1])));
  for (const n of numbers) {
    const same = pulls.filter((p) => p.number === n);
    const named = same.filter((p) => lower.includes((p.repo.split("/")[1] ?? "").toLowerCase()));
    const pick = named.length ? named : same.length === 1 ? same : [];
    for (const p of pick) found.set(key(p), p);
  }
  return [...found.values()];
}

/** Recently updated pull requests are offered for merge on their own; older ones stay quiet. */
export const PULL_FRESH_DAYS = 14;

/**
 * Fills each run's brief with the pull requests it mentions, and adds a queue
 * line for every pull request ready to merge (checks passing, no conflicts,
 * not a draft, touched lately) that no waiting question already covers.
 */
export function linkPulls(
  items: QueueItem[],
  pulls: readonly PullRequest[],
  deployTargets: Record<string, string[]>,
  now: Date,
): QueueItem[] {
  const covered = new Set<string>();
  for (const item of items) {
    const b = item.brief;
    if (!b || b.kind !== "run") continue;
    b.pulls = pullsMentioned(`${b.question}\n${b.context}`, pulls);
    for (const p of b.pulls) {
      covered.add(p.url);
      if (deployTargets[p.repo]) b.deployTargets[p.repo] = deployTargets[p.repo] ?? [];
    }
  }
  const fresh = new Date(now.getTime() - PULL_FRESH_DAYS * 86_400_000).toISOString();
  const extra = pulls
    .filter((p) => !p.draft && p.checks === "passing" && !p.conflicts && p.updatedAt >= fresh && !covered.has(p.url))
    .map((p): QueueItem => ({
      id: `github:pr:${p.repo}#${p.number}`,
      source: "github",
      group: "needs-you",
      tier: 4,
      title: `Merge ${p.repo.split("/")[1] ?? p.repo} #${p.number}? ${p.title}`,
      why: "Checks passing, ready for your merge",
      detail: p.summary ?? "",
      url: p.url,
      actionLabel: "Open pull request",
      since: p.updatedAt,
      brief: {
        kind: "pull",
        question: `Merge ${p.repo} #${p.number}: ${p.title}?`,
        context: p.summary ?? "",
        howToAnswer: PULL_HOW,
        pulls: [p],
        deployTargets: deployTargets[p.repo] ? { [p.repo]: deployTargets[p.repo] ?? [] } : {},
        links: [],
        files: [],
        paths: [],
      },
    }));
  return [...items, ...extra];
}

/** A pull request the app's Merge button can take: green, no conflicts, not a draft, at a known commit. */
export const mergeable = (p: PullRequest): boolean => p.checks === "passing" && !p.conflicts && !p.draft && !!p.head;

/**
 * The one pull request an item is asking the owner to merge, so the list can
 * offer Merge right on its row: a ready pull request, or an agent's question
 * about exactly one pull request that is ready. Anything less clear-cut keeps
 * the merge in the detail pane, one button per pull request.
 */
export function mergeTarget(q: QueueItem): PullRequest | undefined {
  const b = q.brief;
  if (!b || (b.kind !== "pull" && b.kind !== "run") || b.pulls.length !== 1) return undefined;
  const p = b.pulls[0];
  return p && mergeable(p) ? p : undefined;
}
