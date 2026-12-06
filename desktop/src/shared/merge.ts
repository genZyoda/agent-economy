// When the app may merge a pull request, and how. The owner's click on
// "Merge" (and then "Merge" again in the confirm dialog) is their approval of
// that pull request at the commit they were shown, and nothing else: the app
// re-reads the pull request from GitHub first, refuses with a reason if
// anything changed or isn't green, and GitHub itself refuses if the branch
// moves between that read and the merge (expectedHeadOid). Pure, tested.

export type MergeMethod = "SQUASH" | "MERGE" | "REBASE";

/** What the owner clicked: this pull request, at this commit. */
export interface MergeAsk {
  repo: string;
  number: number;
  /** The full head commit the detail pane showed. */
  head: string;
}

/** The pull request as GitHub reports it right before merging. */
export interface LivePull {
  id: string;
  state: string;
  isDraft: boolean;
  headRefOid: string;
  /** MERGEABLE, CONFLICTING or UNKNOWN. */
  mergeable: string;
  /** CLEAN, UNSTABLE, BLOCKED, BEHIND, DIRTY, DRAFT, HAS_HOOKS or UNKNOWN. */
  mergeStateStatus: string;
  /** The head commit's combined check state, or null when it has no checks. */
  checks: string | null;
  allowed: { squash: boolean; merge: boolean; rebase: boolean };
}

export const METHOD_NAMES: Record<MergeMethod, string> = {
  SQUASH: "Squash and merge",
  MERGE: "Merge commit",
  REBASE: "Rebase and merge",
};

/** Squash when the repository allows it (one commit per pull request), else what it does allow. */
export function pickMethod(allowed: LivePull["allowed"]): MergeMethod | undefined {
  if (allowed.squash) return "SQUASH";
  if (allowed.merge) return "MERGE";
  if (allowed.rebase) return "REBASE";
  return undefined;
}

export const shortSha = (sha: string) => sha.slice(0, 7);

const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const SHA = /^[0-9a-f]{40}$/;

/** The click's own shape: a real repository name, a pull request number and a full commit id. */
export function validAsk(a: MergeAsk): boolean {
  return REPO.test(a.repo) && Number.isInteger(a.number) && a.number > 0 && SHA.test(a.head);
}

/** Why the app won't merge this, in the owner's words; null when it may. */
export function mergeRefusal(live: LivePull, ask: MergeAsk): string | null {
  if (live.state === "MERGED") return "It's already merged.";
  if (live.state !== "OPEN") return "It's closed on GitHub.";
  if (live.isDraft) return "It's still a draft.";
  if (live.headRefOid !== ask.head)
    return `New commits arrived since you looked (it's at ${shortSha(live.headRefOid)} now, you saw ${shortSha(ask.head)}). Refresh and look again.`;
  if (live.mergeable === "CONFLICTING" || live.mergeStateStatus === "DIRTY") return "It has merge conflicts.";
  if (live.mergeable !== "MERGEABLE") return "GitHub is still working out whether it can merge. Try again in a minute.";
  // Green means checks ran and passed; with none, the app can't tell, so it's merged on GitHub.
  if (!live.checks) return "No checks ran on it, so the app won't merge it. Merge it on GitHub if that's expected.";
  if (live.checks === "FAILURE" || live.checks === "ERROR") return "Checks are failing.";
  if (live.checks === "PENDING" || live.checks === "EXPECTED") return "Checks are still running.";
  if (live.mergeStateStatus === "UNSTABLE") return "Some checks are failing.";
  if (live.mergeStateStatus === "BEHIND") return "The branch is behind and the repository requires it up to date first.";
  if (live.mergeStateStatus === "BLOCKED") return "The repository's branch rules block it (a required review or check).";
  if (live.mergeStateStatus === "UNKNOWN") return "GitHub is still working out whether it can merge. Try again in a minute.";
  if (!pickMethod(live.allowed)) return "The repository allows no merge method.";
  return null;
}

/** The one confirm step: names the pull request, the commit and the method. */
export function confirmText(ask: MergeAsk, title: string, method: MergeMethod): { message: string; detail: string } {
  return {
    message: `Merge ${ask.repo} #${ask.number}?`,
    detail: `${title}\n\nAt commit ${shortSha(ask.head)}, with “${METHOD_NAMES[method]}”. If anything is pushed before GitHub merges it, GitHub refuses and nothing merges.`,
  };
}
