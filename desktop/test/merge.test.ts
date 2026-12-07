import { describe, it } from "node:test";
import { expect } from "./expect.ts";
import { GhError, ghReason, MERGE_MUTATION, mergePull, PULL_QUERY, type GhRunner } from "../src/main/github.ts";
import { confirmText, mergeRefusal, pickMethod, validAsk, type LivePull, type MergeAsk } from "../src/shared/merge.ts";

const HEAD = "a".repeat(40);
const ask: MergeAsk = { repo: "o/r", number: 7, head: HEAD };
const live = (extra: Partial<LivePull> = {}): LivePull => ({
  id: "PR_1",
  state: "OPEN",
  isDraft: false,
  headRefOid: HEAD,
  mergeable: "MERGEABLE",
  mergeStateStatus: "CLEAN",
  checks: "SUCCESS",
  allowed: { squash: true, merge: true, rebase: true },
  ...extra,
});

describe("when the app may merge", () => {
  it("squashes when the repository allows it, else what it allows", () => {
    expect(pickMethod({ squash: true, merge: true, rebase: true })).toBe("SQUASH");
    expect(pickMethod({ squash: false, merge: true, rebase: true })).toBe("MERGE");
    expect(pickMethod({ squash: false, merge: false, rebase: true })).toBe("REBASE");
    expect(pickMethod({ squash: false, merge: false, rebase: false })).toBe(undefined);
  });

  it("merges only an open, unchanged, mergeable, green pull request", () => {
    expect(mergeRefusal(live(), ask)).toBe(null);
    expect(mergeRefusal(live({ checks: null }), ask)).toMatch(/^No checks ran on it/);
    expect(mergeRefusal(live({ headRefOid: "b".repeat(40) }), ask)).toMatch(
      /^New commits arrived since you looked \(it's at bbbbbbb now, you saw aaaaaaa\)/,
    );
    expect(mergeRefusal(live({ checks: "FAILURE" }), ask)).toBe("Checks are failing.");
    expect(mergeRefusal(live({ checks: "PENDING" }), ask)).toBe("Checks are still running.");
    expect(mergeRefusal(live({ mergeStateStatus: "UNSTABLE" }), ask)).toBe("Some checks are failing.");
    expect(mergeRefusal(live({ mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" }), ask)).toBe("It has merge conflicts.");
    expect(mergeRefusal(live({ mergeable: "UNKNOWN" }), ask)).toMatch(/still working out/);
    expect(mergeRefusal(live({ mergeStateStatus: "BLOCKED" }), ask)).toMatch(/branch rules block it/);
    expect(mergeRefusal(live({ mergeStateStatus: "BEHIND" }), ask)).toMatch(/behind/);
    expect(mergeRefusal(live({ isDraft: true }), ask)).toBe("It's still a draft.");
    expect(mergeRefusal(live({ state: "MERGED" }), ask)).toBe("It's already merged.");
    expect(mergeRefusal(live({ state: "CLOSED" }), ask)).toBe("It's closed on GitHub.");
  });

  it("takes only a real repository, number and full commit id from the window", () => {
    expect(validAsk(ask)).toBe(true);
    expect(validAsk({ ...ask, head: "aaaaaaa" })).toBe(false);
    expect(validAsk({ ...ask, repo: "o/r --admin" })).toBe(false);
    expect(validAsk({ ...ask, number: 0 })).toBe(false);
  });

  it("names the pull request, the commit and the method in the one confirm step", () => {
    const t = confirmText(ask, "Add export", "SQUASH");
    expect(t.message).toBe("Merge o/r #7?");
    expect(t.detail).toMatch(/^Add export\n\nAt commit aaaaaaa, with “Squash and merge”\./);
  });
});

/** A fake gh: answers the read with `pull`, records every call, and answers the merge with `merged`. */
function fakeGh(pull: LivePull | null, merged: () => string): { gh: GhRunner; calls: string[][] } {
  const calls: string[][] = [];
  const gh: GhRunner = async (args) => {
    calls.push([...args]);
    const query = args.find((a) => a.startsWith("query=")) ?? "";
    if (query === `query=${PULL_QUERY}`)
      return JSON.stringify({
        data: {
          repository: {
            squashMergeAllowed: pull?.allowed.squash ?? true,
            mergeCommitAllowed: pull?.allowed.merge ?? true,
            rebaseMergeAllowed: pull?.allowed.rebase ?? true,
            pullRequest: pull && {
              id: pull.id,
              title: "Add export",
              state: pull.state,
              isDraft: pull.isDraft,
              headRefOid: pull.headRefOid,
              mergeable: pull.mergeable,
              mergeStateStatus: pull.mergeStateStatus,
              commits: { nodes: [{ commit: { statusCheckRollup: pull.checks ? { state: pull.checks } : null } }] },
            },
          },
        },
      });
    if (query === `query=${MERGE_MUTATION}`) return merged();
    throw new Error("unexpected gh call");
  };
  return { gh, calls };
}

const MERGED = () =>
  JSON.stringify({ data: { mergePullRequest: { pullRequest: { state: "MERGED", mergeCommit: { oid: "c".repeat(40) } } } } });
const isMutation = (c: string[]) => c.includes(`query=${MERGE_MUTATION}`);

describe("merging from the app", () => {
  it("re-reads, asks once, and merges with the commit pinned and squash", async () => {
    const { gh, calls } = fakeGh(live(), MERGED);
    let asked = 0;
    const out = await mergePull(gh, ask, async () => (asked++, true));
    expect(out).toEqual({ ok: true, message: "Merged o/r #7 as ccccccc." });
    expect(asked).toBe(1);
    const m = calls.find(isMutation) ?? [];
    expect(m.includes(`head=${HEAD}`)).toBe(true);
    expect(m.includes("method=SQUASH")).toBe(true);
    expect(m.includes("id=PR_1")).toBe(true);
  });

  it("never asks or merges when the head moved or checks aren't green", async () => {
    for (const pull of [live({ headRefOid: "b".repeat(40) }), live({ checks: "FAILURE" }), live({ mergeable: "CONFLICTING" })]) {
      const { gh, calls } = fakeGh(pull, MERGED);
      let asked = false;
      const out = await mergePull(gh, ask, async () => ((asked = true), true));
      expect(out.ok).toBe(false);
      expect(out.message).toMatch(/^Not merged\. /);
      expect(asked).toBe(false);
      expect(calls.some(isMutation)).toBe(false);
    }
  });

  it("merges nothing when the owner cancels", async () => {
    const { gh, calls } = fakeGh(live(), MERGED);
    const out = await mergePull(gh, ask, async () => false);
    expect(out).toMatchObject({ ok: false, cancelled: true });
    expect(calls.some(isMutation)).toBe(false);
  });

  it("refuses a malformed click before reaching GitHub", async () => {
    const { gh, calls } = fakeGh(live(), MERGED);
    const out = await mergePull(gh, { ...ask, head: "abc" }, async () => true);
    expect(out.ok).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("passes on GitHub's own reason when it refuses the merge", async () => {
    const { gh } = fakeGh(live(), () => {
      throw new GhError(
        "gh couldn't reach GitHub",
        false,
        ghReason("GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)\n"),
      );
    });
    const out = await mergePull(gh, ask, async () => true);
    expect(out).toEqual({ ok: false, message: "Not merged. GitHub said: Head branch was modified. Review and try the merge again." });
  });
});
