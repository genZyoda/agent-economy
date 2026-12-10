import { describe, it } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "./expect.ts";
import { arrivalCopy, shouldArrive, snoozeDue, snoozeFor } from "../src/shared/arrival.ts";
import { deepLink, linkPulls, mergeTarget, pullsMentioned } from "../src/shared/briefs.ts";
import type { PullRequest } from "../src/shared/catchup.ts";
import { linkTitle } from "../src/shared/catchup.ts";
import { digestsFrom, parseSections, readingOf, slotOf } from "../src/shared/digest.ts";
import { blocksToHtml, markdownHtml, plainOf, readMarkdown, type MdBlock, type MdInline } from "../src/shared/markdown.ts";

/** Every link in some blocks, in order, as its address. */
function linksIn(blocks: readonly MdBlock[]): string[] {
  const inl = (nodes: readonly MdInline[]): string[] =>
    nodes.flatMap((n) => (n.kind === "link" ? [n.href, ...inl(n.children)] : "children" in n ? inl(n.children) : []));
  return blocks.flatMap((b) => {
    switch (b.kind) {
      case "heading":
      case "paragraph":
        return inl(b.children);
      case "list":
        return b.items.flatMap((item) => linksIn(item.blocks));
      case "quote":
        return linksIn(b.blocks);
      case "table":
        return [b.header, ...b.rows].flatMap((row) => row.flatMap(inl));
      default:
        return [];
    }
  });
}
import type { QueueItem } from "../src/shared/model.ts";
import { replyFile, ReplySchema, type Reply } from "../src/shared/replies.ts";
import { inboxBrief, runBrief, type InboxItem, type Run } from "../src/shared/sources.ts";
import { filesFor, recentRuns } from "../src/main/api.ts";
import { ReplyError, writeReply as write } from "../src/main/replies.ts";

const MORNING = `# Morning brief · Thu, Jan 15
*A note before the sections.*

## Today
- **10:00** Coffee at [the café](https://example.com/cafe)
What do you want to get done today?

## Needs you
**Questions**
1. **Merge [PR 12](https://github.com/o/r/pull/12)?** ([thread](t3-thread://v2/x/y)) It adds a setting. *Angle: merge.*
   - Smaller: see [the mockups](/Users/someone/designs/index.html)
2. Open javascript:alert(1) and [bad](javascript:alert(1)) and https://example.org/page.

## Reading
1. **[A paper](https://arxiv.org/abs/1)** · long. Because you like RL.
2. **[A post](https://x.com/a/status/2)** · short.

Reply with a number and more or less.

## Journal
1. What did you dream?
2. What device do you wish existed?
`;

describe("the morning and night briefs", () => {
  it("knows a brief by its run's job, else its title", () => {
    expect(slotOf("morning-brief", "anything")).toBe("morning");
    expect(slotOf("", "Night brief · Thu, Jan 15")).toBe("night");
    expect(slotOf("weekly-review", "Weekly review")).toBe(undefined);
  });

  it("keeps only links the app may open; home-folder paths become files to check, everything else is text", () => {
    const paths: string[] = [];
    const blocks = readMarkdown(
      "See [a](https://a.example/x), [t](t3-thread://v2/a/b), [f](/Users/someone/f.md), [bad](javascript:alert(1)) and http://b.example/y.",
      { paths },
    );
    expect(linksIn(blocks)).toEqual(["https://a.example/x", "t3-thread://v2/a/b", "/Users/someone/f.md", "http://b.example/y"]);
    expect(JSON.stringify(blocks).includes("javascript:alert")).toBe(false);
    expect(paths).toEqual(["/Users/someone/f.md"]);
    // A path is a link only where the caller asked for paths; a file main found shows in Finder, one it didn't is text.
    expect(linksIn(readMarkdown("[f](/Users/someone/f.md)"))).toEqual([]);
    const found = blocksToHtml(blocks, [{ raw: "/Users/someone/f.md", target: "/Users/someone/f.md" }]);
    expect(/<button type="button" class="md-a file" data-reveal="\/Users\/someone\/f\.md"[^>]*>f<\/button>/.test(found)).toBe(true);
    const missing = blocksToHtml(blocks);
    expect(missing.includes("data-reveal")).toBe(false);
    expect(/<span class="md-gone"[^>]*>f<\/span>/.test(missing)).toBe(true);
  });

  it("splits the body into its sections, with journal questions and the plan question to answer", () => {
    const { sections, paths } = parseSections(MORNING);
    expect(sections.map((s) => s.heading)).toEqual(["Today", "Needs you", "Reading", "Journal"]);
    expect(sections[0]?.planAsk).toBe("What do you want to get done today?");
    expect(sections[3]?.questions.map((q) => q.text)).toEqual(["What did you dream?", "What device do you wish existed?"]);
    // Each question keeps its place among the section's blocks, so the text around it still shows.
    const j = sections[3];
    expect(j?.questions.every((q) => j.blocks[q.at] !== undefined)).toBe(true);
    // A line that is only bold is a small heading; the numbered list under it keeps its nested list.
    const needs = sections[1]?.blocks ?? [];
    expect(needs.map((b) => b.kind)).toEqual(["heading", "list"]);
    const list = needs[1];
    expect(list?.kind === "list" ? list.items.length : -1).toBe(2);
    expect(list?.kind === "list" ? list.items[0]?.blocks.map((b) => b.kind) : []).toEqual(["paragraph", "list"]);
    expect(paths).toEqual(["/Users/someone/designs/index.html"]);
  });

  it("keeps the text around journal questions, and their links", () => {
    const { sections } = parseSections(
      "## Check-in\nTwo questions tonight.\n\n1. Did [the plan](https://example.com/p) hold?\n2. What would you drop?\n\nSleep well.\n",
    );
    const s = sections[0];
    const texts = (s?.blocks ?? []).map((b) => plainOf([b]));
    expect(texts).toEqual(["Two questions tonight.", "Did the plan hold? · What would you drop?", "Sleep well."]);
    expect(s?.questions.map((q) => [q.at, q.item, q.text])).toEqual([
      [1, 0, "Did the plan hold?"],
      [1, 1, "What would you drop?"],
    ]);
    expect(s?.questions[0]?.inl.some((p) => p.kind === "link" && p.href === "https://example.com/p")).toBe(true);
  });

  it("reads everything Markdown can say in a section: a table, code and a quote, and a heading inside code is not a section", () => {
    const { sections } = parseSections(
      "## Overnight\n| Run | State |\n| --- | --- |\n| digest | **done** |\n\n```\n## not a section\n```\n\n> quoted ~~old~~ words\n\n## Tomorrow\nRest.\n",
    );
    expect(sections.map((s) => s.heading)).toEqual(["Overnight", "Tomorrow"]);
    expect(sections[0]?.blocks.map((b) => b.kind)).toEqual(["table", "code", "quote"]);
    const code = sections[0]?.blocks[1];
    expect(code?.kind === "code" ? code.text : "").toBe("## not a section");
  });

  it("offers more or less on reading items, from published items first, else the numbered list", () => {
    const { sections } = parseSections(MORNING);
    expect(readingOf(sections, []).map((r) => `${r.n}:${r.title}:${r.url}`)).toEqual([
      "1:A paper:https://arxiv.org/abs/1",
      "2:A post:https://x.com/a/status/2",
    ]);
    expect(readingOf(sections, [{ key: "r3", title: "Given", url: "javascript:x", topic: "rl" }])).toEqual([
      { n: 3, key: "r3", title: "Given", topic: "rl" },
    ]);
  });

  it("keeps one brief per slot and day, newest first, with its thread", () => {
    const b = (id: string, runId: string, createdAt: string, title = "Morning brief") => ({
      id,
      runId,
      title,
      body: MORNING,
      items: [],
      createdAt,
    });
    const runs = new Map([["run1", { job: "morning-brief", threadUrl: "t3-thread://v2/x/m" }]]);
    const list = digestsFrom(
      [
        b("old", "run1", "2026-01-15T16:00:00Z"),
        b("new", "run1", "2026-01-15T18:00:00Z"),
        b("yesterday", "run1", "2026-01-14T16:00:00Z"),
        { ...b("weekly", "other", "2026-01-15T19:00:00Z", "Weekly review") },
      ],
      runs,
    );
    expect(list.map((d) => `${d.id}:${d.day}:${d.slot}`)).toEqual(["new:2026-01-15:morning", "yesterday:2026-01-14:morning"]);
    expect(list[0]?.threadUrl).toBe("t3-thread://v2/x/m");
  });
});

describe("replies typed in the app", () => {
  const base = { briefTitle: "Night brief · Thu, Jan 15", slot: "night" as const, day: "2026-01-15" };

  it("puts a night plan in tomorrow's plan file, the same file the night routine writes", () => {
    const f = replyFile(
      { kind: "plan", ...base, question: "What do you want to plan for tomorrow?", text: "Ship it." },
      new Date("2026-01-16T04:00:00Z"),
    );
    expect(f.path).toBe("2026-01-16-plan.md");
    expect(f.append).toBe(true);
    expect(f.text.includes("Ship it.")).toBe(true);
    const m = replyFile({ kind: "plan", ...base, slot: "morning", question: "q?", text: "x" }, new Date("2026-01-15T17:00:00Z"));
    expect(m.path).toBe("2026-01-15-plan.md");
  });

  it("leaves journal answers and reading more/less as their own files for the next brief", () => {
    const now = new Date("2026-01-16T04:00:00Z");
    const j = replyFile({ kind: "journal", ...base, question: "What resonated?", text: "The walk." }, now);
    expect(j.path).toMatch(/^from-app\/2026-01-16T04-00-00-000Z-night-journal\.md$/);
    expect(j.text.includes("check-in answer")).toBe(true);
    const r = ReplySchema.parse({ kind: "reading", ...base, n: 2, title: "A post", lean: "less" });
    expect(replyFile(r, now).text.includes("2 less")).toBe(true);
  });

  it("refuses anything that isn't a reply", () => {
    expect(ReplySchema.safeParse({ kind: "journal", ...base, question: "", text: "x" }).success).toBe(false);
    expect(ReplySchema.safeParse({ kind: "delete", ...base }).success).toBe(false);
    expect(ReplySchema.safeParse({ kind: "plan", ...base, day: "../../etc", question: "q", text: "x" }).success).toBe(false);
  });

  it("writes owner-only files inside the chosen folder, appends plans, and never overwrites", () => {
    const home = mkdtempSync(join(tmpdir(), "la-home-"));
    const root = join(home, "replies");
    mkdirSync(root);
    const writeReply = (r: string, reply: Reply, at: Date) => write(r, reply, at, home);
    const now = new Date("2026-01-16T04:00:00Z");
    writeReply(root, { kind: "plan", ...base, question: "q?", text: "one" }, now);
    writeReply(root, { kind: "plan", ...base, question: "q?", text: "two" }, now);
    const plan = readFileSync(join(root, "2026-01-16-plan.md"), "utf8");
    expect(plan.includes("one") && plan.includes("two")).toBe(true);
    expect(statSync(join(root, "2026-01-16-plan.md")).mode & 0o777).toBe(0o600);
    writeReply(root, { kind: "journal", ...base, question: "q?", text: "a" }, now);
    expect(statSync(join(root, "from-app")).mode & 0o777).toBe(0o700);
    expect(readdirSync(join(root, "from-app"))).toHaveLength(1);
    let threw = false;
    try {
      writeReply(root, { kind: "journal", ...base, question: "q?", text: "a" }, now);
    } catch {
      threw = true;
    }
    expect(threw).toBe(true);
    let missing: unknown;
    try {
      writeReply(join(root, "nowhere"), { kind: "journal", ...base, question: "q?", text: "a" }, now);
    } catch (e) {
      missing = e;
    }
    expect(missing instanceof ReplyError).toBe(true);
  });

  it("never follows a link out of the replies folder", () => {
    const home = mkdtempSync(join(tmpdir(), "la-home-"));
    const root = join(home, "replies");
    const outside = mkdtempSync(join(tmpdir(), "la-outside-"));
    mkdirSync(root);
    const now = new Date("2026-01-16T04:00:00Z");
    const refused = (fn: () => void) => {
      try {
        fn();
        return false;
      } catch (e) {
        return e instanceof ReplyError;
      }
    };
    // The plan file is a link to a file elsewhere.
    writeFileSync(join(outside, "target.md"), "keep\n");
    symlinkSync(join(outside, "target.md"), join(root, "2026-01-16-plan.md"));
    expect(refused(() => write(root, { kind: "plan", ...base, question: "q?", text: "x" }, now, home))).toBe(true);
    expect(readFileSync(join(outside, "target.md"), "utf8")).toBe("keep\n");
    // from-app is a link to a folder elsewhere.
    symlinkSync(outside, join(root, "from-app"));
    expect(refused(() => write(root, { kind: "journal", ...base, question: "q?", text: "x" }, now, home))).toBe(true);
    expect(readdirSync(outside)).toEqual(["target.md"]);
    // A replies folder outside the home folder.
    expect(refused(() => write(outside, { kind: "journal", ...base, question: "q?", text: "x" }, now, home))).toBe(true);
  });
});

describe("the arrival card", () => {
  const d = digestsFrom(
    [{ id: "b1", runId: "r", title: "Morning brief", body: MORNING, items: [], createdAt: "2026-01-15T16:00:00Z" }],
    new Map([["r", { job: "morning-brief" }]]),
  )[0];

  it("Later puts the card away for two hours, then it comes back once", () => {
    const later = new Date("2026-01-15T16:05:00Z");
    const snooze = snoozeFor("b1", false, later);
    expect(snooze?.until).toBe("2026-01-15T18:05:00.000Z");
    expect(snoozeDue(d, snooze, new Date("2026-01-15T17:00:00Z"))).toBe(false);
    expect(snoozeDue(d, snooze, new Date("2026-01-15T18:05:00Z"))).toBe(true);
    // The comeback's own Later doesn't snooze again.
    expect(snoozeFor("b1", true, later)).toBe(null);
    // Not for another brief, not once a newer one is out, and not when it's gone stale.
    expect(snoozeDue(d, { id: "other", until: snooze?.until ?? "" }, new Date("2026-01-15T19:00:00Z"))).toBe(false);
    expect(snoozeDue(undefined, snooze, new Date("2026-01-15T19:00:00Z"))).toBe(false);
    expect(snoozeDue(d, snooze, new Date("2026-01-16T05:00:00Z"))).toBe(false);
    expect(snoozeDue(d, null, new Date("2026-01-15T19:00:00Z"))).toBe(false);
  });

  it("only counts what is really there", () => {
    if (!d) throw new Error("no digest");
    const a = arrivalCopy(d, { questions: 2, approvals: 5, readyPulls: 0, finished: 1 }, 3);
    expect(a.stats.map((s) => `${s.n} ${s.label}`)).toEqual(["2 questions for you", "5 approvals", "1 run finished"]);
    expect(/\d+/.exec(a.headline)?.[0] ?? "7").toMatch(/^(7|2)$/);
    expect(a.sub).toBe("3 min read · 2 journal questions at the end");
    const none = arrivalCopy(d, { questions: 0, approvals: 0, readyPulls: 0, finished: 0 }, 1);
    expect(none.stats).toHaveLength(0);
    expect(/\d/.test(none.headline)).toBe(false);
  });

  it("announces a brief once, and only while it's fresh", () => {
    if (!d) throw new Error("no digest");
    expect(shouldArrive(d, null, new Date("2026-01-15T17:00:00Z"))).toBe(true);
    expect(shouldArrive(d, "b1", new Date("2026-01-15T17:00:00Z"))).toBe(false);
    expect(shouldArrive(d, null, new Date("2026-01-15T20:00:00Z"))).toBe(false);
  });
});

const pr = (n: number, extra: Partial<PullRequest> = {}): PullRequest => ({
  repo: "o/back-office",
  number: n,
  title: `PR ${n}`,
  url: `https://github.com/o/back-office/pull/${n}`,
  draft: false,
  checks: "passing",
  conflicts: false,
  createdAt: "2026-01-10T00:00:00Z",
  updatedAt: "2026-01-15T00:00:00Z",
  ...extra,
});

describe("what the detail pane shows to decide", () => {
  const run: Run = {
    id: "run-1",
    agent: "cto",
    status: "needs_decision",
    summary: "Fixed the export and wrote tests. Report: /Users/someone/report.md",
    needsDecision: "Approve merging PR #14 at head abc once the others are in? See https://example.com/mock",
    job: "desktop-fix",
    startedAt: "2026-01-15T10:00:00Z",
    finishedAt: null,
    decidedAt: null,
    updatedAt: "2026-01-15T12:00:00Z",
    threadUrl: "t3-thread://v2/a/b",
  };

  it("carries the full question, what the run did, its links and an approval-page link straight to it", () => {
    const b = runBrief(run, "https://bo.example/");
    expect(b.question).toBe(run.needsDecision);
    expect(b.context).toBe(run.summary);
    expect(b.threadUrl).toBe("t3-thread://v2/a/b");
    expect(b.answerUrl).toBe("https://bo.example/#run-run-1");
    expect(b.links.map((l) => l.url)).toEqual(["https://example.com/mock"]);
    expect(b.paths).toEqual(["/Users/someone/report.md"]);
    expect(deepLink(undefined, "run", "x")).toBe(undefined);
  });

  it("lists every pending proposal, newest first, each opening its own card", () => {
    const i = (id: string, at: string, payload: Record<string, unknown>): InboxItem => ({
      id,
      kind: "memory",
      namespace: "global",
      reason: "Because you said so",
      agent: "cto",
      status: "pending",
      createdAt: at,
      payload,
    });
    const b = inboxBrief(
      [i("a", "2026-01-14T00:00:00Z", { body: "Old rule" }), i("b", "2026-01-15T00:00:00Z", { body: "New rule" })],
      "https://bo.example/",
    );
    expect(b.proposals?.map((p) => `${p.text}|${p.answerUrl}`)).toEqual([
      "New rule|https://bo.example/more#inbox-b",
      "Old rule|https://bo.example/more#inbox-a",
    ]);
    expect(b.answerUrl).toBe("https://bo.example/more#inbox-b");
  });

  it("matches pull requests by link or by number, only when the number is unambiguous", () => {
    const pulls = [pr(14), pr(15), { ...pr(14), repo: "o/website", url: "https://github.com/o/website/pull/14" }];
    expect(pullsMentioned("Merge PR #15?", pulls).map((p) => p.number)).toEqual([15]);
    expect(pullsMentioned("Merge PR #14?", pulls)).toHaveLength(0);
    expect(pullsMentioned("Merge back-office PR #14?", pulls).map((p) => p.repo)).toEqual(["o/back-office"]);
    expect(pullsMentioned("https://github.com/o/website/pull/14", pulls).map((p) => p.repo)).toEqual(["o/website"]);
  });

  it("attaches the pull requests a question names, and offers other ready ones for merge on their own", () => {
    const item: QueueItem = {
      id: "agents:run:run-1",
      source: "agents",
      group: "needs-you",
      tier: 1,
      title: "t",
      why: "w",
      detail: "",
      actionLabel: "a",
      since: run.updatedAt,
      brief: runBrief(run),
    };
    const out = linkPulls(
      [item],
      [pr(14), pr(16), pr(17, { checks: "failing" }), pr(18, { updatedAt: "2025-01-01T00:00:00Z" })],
      { "o/back-office": ["production"] },
      new Date("2026-01-15T13:00:00Z"),
    );
    expect(out[0]?.brief?.pulls.map((p) => p.number)).toEqual([14]);
    expect(out[0]?.brief?.deployTargets).toEqual({ "o/back-office": ["production"] });
    expect(out.slice(1).map((i) => i.id)).toEqual(["github:pr:o/back-office#16"]);
    expect(out[1]?.brief?.kind).toBe("pull");
  });

  it("offers Merge on the row only for one ready pull request", () => {
    const item = (pulls: ReturnType<typeof pr>[]): QueueItem => ({
      id: "agents:run:run-1",
      source: "agents",
      group: "needs-you",
      tier: 1,
      title: "t",
      why: "w",
      detail: "",
      actionLabel: "a",
      since: run.updatedAt,
      brief: { ...runBrief(run), pulls },
    });
    const at = (n: number, extra: Partial<PullRequest> = {}) => pr(n, { head: "75b9a4b0c1", ...extra });
    expect(mergeTarget(item([at(14)]))?.number).toBe(14);
    expect(mergeTarget(item([at(14), at(16)]))).toBe(undefined);
    expect(mergeTarget(item([at(14, { checks: "failing" })]))).toBe(undefined);
    expect(mergeTarget(item([at(14, { draft: true })]))).toBe(undefined);
    expect(mergeTarget(item([at(14, { conflicts: true })]))).toBe(undefined);
    expect(mergeTarget(item([pr(14, { head: undefined })]))).toBe(undefined);
    expect(mergeTarget(item([]))).toBe(undefined);
  });

  it("turns only existing paths inside the home folder into files to show", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "la-home-")));
    mkdirSync(join(home, "out"));
    writeFileSync(join(home, "out", "r.md"), "x");
    const files = filesFor([join(home, "out", "r.md"), "~/out", join(home, "missing"), "/etc/hosts"], home);
    expect(files.map((f) => `${f.kind}:${f.label}`)).toEqual(["file:r.md", "folder:out"]);
    expect(existsSync(files[0]?.target ?? "")).toBe(true);
  });
});

describe("paging the runs", () => {
  const grant = { accessToken: "t", expiresAt: null, scopes: ["mirror:read"], resource: "https://back.example" };
  const run = (id: string, startedAt: string) => ({ id, agent: "cto", job: "j", status: "done", startedAt, updatedAt: startedAt });
  const withPages = async (pages: unknown[], fn: () => Promise<void>) => {
    const real = globalThis.fetch;
    let i = 0;
    globalThis.fetch = async () => new Response(JSON.stringify(pages[i++] ?? { runs: [] }), { status: 200 });
    try {
      await fn();
    } finally {
      globalThis.fetch = real;
    }
  };
  const rejects = async (p: Promise<unknown>) => {
    try {
      await p;
      return false;
    } catch {
      return true;
    }
  };

  it("pages back to the start of the catch-up and says when it stopped early", async () => {
    await withPages(
      [
        { runs: [run("a", "2026-01-15T12:00:00Z")], nextCursor: "c1" },
        { runs: [run("b", "2026-01-15T07:00:00Z")], nextCursor: "c2" },
      ],
      async () => {
        const r = await recentRuns(grant, "2026-01-15T08:00:00Z");
        expect(r.runs).toHaveLength(2);
        expect(r.truncated).toBe(false);
      },
    );
    await withPages(
      [
        { runs: [run("a", "2026-01-15T12:00:00Z")], nextCursor: "c1" },
        { runs: [run("b", "2026-01-15T11:00:00Z")], nextCursor: "c2" },
      ],
      async () => expect((await recentRuns(grant, "2026-01-15T08:00:00Z", 2)).truncated).toBe(true),
    );
  });

  it("treats a page it can't read as an error, never as nothing new", async () => {
    await withPages([{ runs: "garbage" }], async () => expect(await rejects(recentRuns(grant, "2026-01-15T08:00:00Z"))).toBe(true));
    await withPages([{ runs: [run("a", "2026-01-15T12:00:00Z")], nextCursor: "c1" }, { nope: true }], async () =>
      expect(await rejects(recentRuns(grant, "2026-01-15T08:00:00Z"))).toBe(true),
    );
  });
});

describe("bare links read as words", () => {
  it("names a bare address instead of printing it", () => {
    expect(linkTitle("https://claude.ai/artifact/AbCdEfGh1234567890xyz")).toBe("Claude artifact");
    expect(linkTitle("https://github.com/you/back-office/pull/18")).toBe("back-office #18");
    expect(linkTitle("https://github.com/you/back-office/issues/3")).toBe("back-office issue #3");
    expect(linkTitle("https://github.com/you/back-office")).toBe("you/back-office");
    expect(linkTitle("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUv/edit")).toBe("Google Sheet");
    expect(linkTitle("https://www.example.com/evals")).toBe("example.com/evals");
    expect(linkTitle("https://example.com/d/8f3a9c2e-55b1-4c1e-9e1a-1234")).toBe("example.com");
    expect(linkTitle("t3-thread://v2/demo/thread-1")).toBe("the thread");
  });

  it("uses those words for a bare address in a question", () => {
    const html = markdownHtml("A merged mockup is at https://claude.ai/artifact/CCxR4L4GszZsectZZnViSD and was passed on.");
    expect(
      /data-open="https:\/\/claude\.ai\/artifact\/CCxR4L4GszZsectZZnViSD"[^>]*>Claude artifact<\/button> and was passed on\./.test(html),
    ).toBe(true);
    // A link with its own words keeps them.
    expect(/>the mockup<\/button>/.test(markdownHtml("See [the mockup](https://claude.ai/artifact/CCxR4L4GszZsectZZnViSD)."))).toBe(true);
  });
});

describe("inline code in a brief", () => {
  it("is code, not backticks, and its contents aren't read as Markdown", () => {
    expect(readMarkdown("Run `npm run **check**` before merging.")).toEqual([
      {
        kind: "paragraph",
        children: [
          { kind: "text", text: "Run " },
          { kind: "code", text: "npm run **check**" },
          { kind: "text", text: " before merging." },
        ],
      },
    ]);
  });
});
