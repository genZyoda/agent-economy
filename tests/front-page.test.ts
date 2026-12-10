// The owner page's model: what needs the owner (runs, the queue brief's lines,
// proposals waiting on More), what was done in the last day, the briefs, and
// the key states (nothing waiting, a part that didn't load, signed out); and
// the More page's departments and week. All escaped, with no scripts.
import test from "node:test";
import assert from "node:assert/strict";
import {
  runStatusLabel,
  countLabel,
  noRunWords,
  weekCut,
  weekList,
  briefItemHref,
  briefBody,
  briefPreview,
  reactionOf,
  editionDate,
  latestRunByDepartment,
  proposalHeadline,
  runsThisWeek,
  harbour,
  HOUSE_WINDOWS,
  HUES,
  hueOf,
  skyOf,
  scopePhrase,
  sourceLabel,
} from "../worker/src/models/approval.ts";
import { frontPageView, FrontPageViewSchema, type FrontPageInput } from "../worker/src/models/front-page.ts";
import { pageTimeZone } from "../worker/src/models/approval.ts";
import { morePageView } from "../worker/src/models/more-page.ts";
import type { ChangeInRun, DefinitionChange, DefinitionState } from "../worker/src/models/memory-changes.ts";
import type { Brief } from "../worker/src/models/mirror.ts";
import { markdownPlain } from "../worker/src/models/markdown.ts";
import { NOW, brief, department, empty, emptyMore, item, run } from "./support/front-page-fixtures.ts";
import { loginPage } from "../worker/src/views/login-page.ts";

test("whose memory a proposal changes reads in words, and the headline says what approving does", () => {
  const agents = [department("research")];
  assert.equal(scopePhrase("self"), "about you");
  assert.equal(scopePhrase("global"), "for every agent");
  assert.equal(scopePhrase("repo:shop"), "for the shop codebase");
  assert.equal(scopePhrase("research", agents), "for the research department");
  assert.equal(scopePhrase("elsewhere", agents), "in elsewhere");
  assert.equal(proposalHeadline({ kind: "memory", type: "preference", body: "b" }, "self"), "Remember about you");
  assert.equal(
    proposalHeadline({ kind: "memory", type: "rule", body: "b", pinned: true }, "global"),
    "Remember for every agent, in every session",
  );
  assert.equal(
    proposalHeadline({ kind: "pin", memoryId: "m", pinned: false, expectedVersion: 1 }, "self"),
    "Stop loading a memory about you in every session",
  );
  assert.equal(
    proposalHeadline({ kind: "recommendation", text: "t" }, "research", agents),
    "Add a standing rule for the research department",
  );
  assert.equal(proposalHeadline({ kind: "agent", name: "sales" }, "sales", agents), "Add the sales department");
});

test("where a proposal came from reads in human terms, trusting only the recorded caller", () => {
  assert.equal(sourceLabel('assistant:kit:Laptop.lan — "mirror-cli"', ""), "From an agent on Laptop.lan");
  assert.equal(sourceLabel("assistant:kit:Laptop.lan", "cto"), "From the cto department on Laptop.lan");
  assert.equal(sourceLabel("assistant:client-123", ""), "From an agent through a connected app");
  assert.equal(sourceLabel("owner", ""), "From you");
  assert.equal(sourceLabel("owner (setup)", ""), "From setup");
  // What a caller says about itself never stands in for who it is.
  assert.equal(sourceLabel('assistant:kit:Laptop — "owner"', ""), "From an agent on Laptop");
  assert.equal(sourceLabel("", ""), "From an unnamed source");
});

test("the page's date, this week's runs and each department's newest run", () => {
  assert.equal(editionDate(NOW), "Monday, November 30, 2026");
  assert.equal(editionDate("2026-12-01T03:00:00.000Z", "America/Los_Angeles"), "Monday, November 30, 2026");
  const runs = [
    run("old", { startedAt: "2026-11-20T00:00:00.000Z" }),
    run("a", { startedAt: "2026-11-28T00:00:00.000Z" }),
    run("b", { startedAt: "2026-11-30T00:00:00.000Z", agent: "writing" }),
  ];
  assert.deepEqual(
    runsThisWeek(runs, NOW).map((r) => r.id),
    ["b", "a"],
  );
  const latest = latestRunByDepartment(runs);
  assert.equal(latest.get("research")?.id, "a");
  assert.equal(latest.get("writing")?.id, "b");
});

const HOUR = 3_600_000;
const ago = (hours: number) => new Date(Date.parse(NOW) - hours * HOUR).toISOString();

const memoryChange = (id: string, at: string, fields: Partial<ChangeInRun> = {}): ChangeInRun => ({
  id,
  at,
  memoryId: `m-${id}`,
  before: null,
  after: { namespace: "global", type: "rule", body: "Keep replies short.", pinned: false, deleted: false },
  via: "applied",
  source: "assistant:kit:synthetic-laptop",
  agent: "research",
  runId: null,
  reason: "",
  undoneAt: null,
  run: null,
  ...fields,
});

const definition = (description: string): DefinitionState => ({
  description,
  prompt: "Work on what the owner asks.",
  namespace: "sales",
  tools: null,
  mode: "spawned",
  approval: "standard",
  routines: [],
  model: "",
  effort: "",
});

const definitionChange = (id: string, at: string, fields: Partial<DefinitionChange> = {}): DefinitionChange => ({
  id,
  at,
  name: "sales",
  before: definition("Finds leads."),
  after: definition("Finds customers."),
  via: "applied",
  source: "assistant:kit:synthetic-laptop",
  agent: "sales",
  runId: null,
  reason: "",
  undoneAt: null,
  ...fields,
});

const queue = (items: Brief["items"], createdAt = ago(1)) =>
  brief("q", { kind: "queue", title: "Queue", body: "What waits on you.", createdAt, items });

test("the headline counts what needs the owner, in words", () => {
  assert.equal(frontPageView(empty).masthead.headline, "Nothing needs you right now");
  const one = frontPageView({ ...empty, runs: { ok: true, value: [run("a", { status: "needs_decision", needsDecision: "A or B?" })] } });
  assert.equal(one.masthead.headline, "One thing needs you");
  assert.equal(one.masthead.dateline, "Monday, November 30, 2026");
  const queued = frontPageView({
    ...empty,
    runs: { ok: true, value: [run("a", { status: "needs_decision", needsDecision: "A or B?" })] },
    queue: { ok: true, value: queue([{ key: "pr", title: "PR #4 is ready", app: "github", tier: "blocks" }]) },
  });
  assert.equal(queued.masthead.headline, "2 things need you");
});

test("Needs you ranks runs first, then the queue's lines by tier and age; proposals point to More", () => {
  const view = frontPageView({
    ...empty,
    runs: {
      ok: true,
      value: [
        run("asked", { status: "needs_decision", needsDecision: "Ship it?", updatedAt: ago(2) }),
        // Already answered: it isn't waiting on the owner any more.
        run("answered", { status: "needs_decision", needsDecision: "Old?", decision: "Yes", decidedAt: ago(1) }),
      ],
    },
    inbox: { ok: true, value: [item("p1", "memory", { type: "rule", body: "Be brief." }), item("p2", "agent", { name: "sales" })] },
    queue: {
      ok: true,
      value: queue([
        { key: "decide", title: "Publish the launch post?", app: "x", tier: "decision", since: ago(5) },
        { key: "old-pr", title: "PR #2 is ready to merge", app: "github", tier: "blocks", since: ago(9), url: "https://example.com/pr/2" },
        { key: "new-pr", title: "PR #3 is ready to merge", app: "github", tier: "blocks", since: ago(3) },
        { key: "bad-link", title: "A reply is owed", app: "gmail", tier: "waiting", url: "javascript:alert(1)" },
        // Lines that never need the owner stay out of Needs you.
        { key: "merged", title: "Pull requests merged", app: "github", tier: "fyi", count: 3 },
        { key: "standup", title: "Standup", app: "calendar", tier: "event", time: "09:30", minutes: 15 },
      ]),
    },
  });
  assert.ok(FrontPageViewSchema.safeParse(view).success);
  assert.deepEqual(
    view.needsYou.list.map((row) => (row.kind === "queue" ? row.title : row.kind)),
    ["run", "A reply is owed", "PR #2 is ready to merge", "PR #3 is ready to merge", "Publish the launch post?", "proposals"],
  );
  const reply = view.needsYou.list[1];
  assert.equal(reply?.kind === "queue" ? reply.href : "", null, "only http(s) links reach the page");
  const pr = view.needsYou.list[2];
  assert.equal(pr?.kind === "queue" ? pr.href : null, "https://example.com/pr/2");
  const proposals = view.needsYou.list.at(-1);
  assert.equal(proposals?.kind === "proposals" ? proposals.title : "", "2 proposals wait for your yes or no");
  assert.equal(proposals?.kind === "proposals" ? proposals.href : "", "/more#inbox");
  assert.equal(view.needsYou.count, 6);
  assert.match(view.needsYou.note, /^4 lines from your agents' queue brief/);
});

test("a queue brief older than a day shows nothing, and one that couldn't load says so", () => {
  const stale = frontPageView({
    ...empty,
    queue: { ok: true, value: queue([{ key: "pr", title: "PR #4", app: "github", tier: "blocks" }], ago(30)) },
  });
  assert.deepEqual(stale.needsYou.list, []);
  assert.equal(stale.needsYou.note, "");
  const failed = frontPageView({ ...empty, queue: { ok: false, message: "Couldn't load the queue." } });
  assert.deepEqual(failed.needsYou.problems, ["Couldn't load the queue."]);
});

test("Done lists the last day newest first: runs, memory changes, departments, briefs and the queue's finished lines", () => {
  const view = frontPageView({
    ...empty,
    recentRuns: {
      ok: true,
      value: [
        run("fresh", { status: "done", finishedAt: ago(2), summary: "Shipped **it**." }),
        run("stale", { status: "done", finishedAt: ago(30) }),
        run("still", { status: "running" }),
      ],
    },
    memory: {
      mode: "auto",
      cut: false,
      changes: {
        ok: true,
        value: [
          memoryChange("c1", ago(3)),
          memoryChange("persona", ago(4), {
            after: { namespace: "global", type: "persona", body: "You are calm and brief.", pinned: true, deleted: false },
          }),
        ],
      },
    },
    definitions: {
      cut: false,
      changes: { ok: true, value: [definitionChange("d1", ago(5)), definitionChange("d2", ago(40))] },
    },
    briefs: { ok: true, value: [brief("b1", { createdAt: ago(1), title: "Morning brief" }), queue([], ago(1))] },
    queue: { ok: true, value: queue([{ key: "merged", title: "Pull requests merged", app: "github", tier: "fyi", count: 3 }], ago(1)) },
  });
  assert.ok(FrontPageViewSchema.safeParse(view).success);
  assert.deepEqual(
    view.done.list.map((row) => [row.kind, row.line]),
    [
      ["brief", "Morning brief"],
      ["queue", "Pull requests merged (3)"],
      ["run", "research · weekly review"],
      ["change", "Saved a memory for every agent"],
      ["change", view.done.list[3]?.line ?? ""],
      ["department", "Changed the sales department"],
    ],
  );
  const persona = view.done.list.find((row) => row.kind === "change" && row.persona);
  assert.ok(persona?.kind === "change");
  assert.match(persona.snippet, /You are calm and brief\./);
  // What the closed line says comes from the model: the persona and department changes quote their words, a plain
  // memory change doesn't, and each line names its kind.
  assert.deepEqual(
    view.done.list.map((row) => [row.label, row.said]),
    [
      ["Brief", ""],
      ["github", ""],
      ["Run", ""],
      ["Memory", ""],
      ["Persona", persona.snippet],
      ["Department", "Finds customers."],
    ],
  );
  const sales = view.done.list.find((row) => row.kind === "department");
  assert.ok(sales?.kind === "department");
  assert.equal(sales.snippet, "Finds customers.", "a department change shows its words without opening");
  assert.match(JSON.stringify(sales.blocks), /What it does, before.*Finds leads\..*What it does, after.*Finds customers\./);
  assert.match(sales.undoEffect, /Undoing puts the department back/);
  const failed = frontPageView({
    ...empty,
    definitions: { cut: false, changes: { ok: false, message: "Couldn't load what changed in your departments." } },
  });
  assert.deepEqual(failed.done.problems, ["Couldn't load what changed in your departments."]);
  const many = frontPageView({ ...empty, definitions: { cut: true, changes: { ok: true, value: [definitionChange("d1", ago(1))] } } });
  assert.equal(many.done.count, "1+", "more department changes than were read make the count a floor");
  const brief1 = view.done.list.find((row) => row.kind === "brief");
  assert.equal(brief1?.kind === "brief" ? brief1.href : "", "#brief-b1");
  assert.equal(view.done.count, "6");
  assert.deepEqual(view.done.more, { href: "/history?days=7", label: "Look further back" });
  const cut = frontPageView({ ...empty, memory: { mode: "auto", cut: true, changes: { ok: true, value: [memoryChange("c1", ago(1))] } } });
  assert.equal(cut.done.count, "1+");
  assert.equal(cut.done.more.label, "See every memory change, and look further back");
});

test("a queue line marked with a need is under Needs you with what it blocks; done lines and the day's log are under Done", () => {
  const view = frontPageView({
    ...empty,
    briefs: {
      ok: true,
      value: [
        brief("log1", { kind: "log", title: "Log", body: "Merged two pull requests and filed the week's notes.", createdAt: ago(2) }),
        brief("b1", { createdAt: ago(1), title: "Morning brief" }),
      ],
    },
    queue: {
      ok: true,
      value: queue(
        [
          {
            key: "pr",
            title: "PR #7: faster sync",
            app: "github",
            need: "merge",
            url: "https://example.com/pr/7",
            blocks: "the 0.3 release",
          },
          { key: "spend", title: "Renew the domain", app: "billing", need: "money" },
          { key: "post", title: "Launch post", app: "x", tier: "decision", need: "publish" },
          { key: "merged", title: "PR #6 merged", app: "github", tier: "done" },
          // A done line the brief still carries from two days ago isn't today's work.
          { key: "old", title: "PR #2 merged", app: "github", tier: "done", since: ago(48) },
          { key: "later", title: "Tidy the labels", app: "github", tier: "housekeeping" },
        ],
        ago(1),
      ),
    },
  });
  assert.ok(FrontPageViewSchema.safeParse(view).success);
  const lines = view.needsYou.list.flatMap((row) => (row.kind === "queue" ? [row] : []));
  assert.deepEqual(lines.map((row) => [row.title, row.need, row.holdsUp]).sort(), [
    ["Launch post", "Publishing", "Only you decide what goes public."],
    ["PR #7: faster sync", "Ready to merge", "the 0.3 release"],
    ["Renew the domain", "Money", "Only you decide about money."],
  ]);
  assert.equal(lines.find((row) => row.title.startsWith("PR #7"))?.href, "https://example.com/pr/7");
  assert.ok(!lines.some((row) => row.title === "Tidy the labels"), "housekeeping doesn't need the owner");
  const done = view.done.list.map((row) => [row.kind, row.line]);
  assert.deepEqual(
    done.filter(([kind]) => kind === "log" || kind === "queue"),
    [
      ["queue", "PR #6 merged"],
      ["log", "Merged two pull requests and filed the week's notes."],
    ],
  );
  assert.ok(
    !view.briefs.list.ok || !view.briefs.list.value.some((b) => b.id === "log1"),
    "a log is a line under Done, not a brief to read",
  );
});

test("Briefs: the morning and evening briefs first, queue briefs left out, each read as a lead and sections", () => {
  const recentRuns: FrontPageInput["recentRuns"] = {
    ok: true,
    value: [run("r-morning", { agent: "routine", job: "morning-brief" }), run("r-other", { agent: "research", job: "digest" })],
  };
  const view = frontPageView({
    ...empty,
    recentRuns,
    briefs: {
      ok: true,
      value: [
        brief("other", { runId: "r-other", kind: "digest", title: "Reading list", createdAt: ago(1) }),
        queue([], ago(1)),
        brief("morning", {
          runId: "r-morning",
          title: "Tuesday",
          body: "The short of it.\n\n## Markets\n\nQuiet.\n\n## Work\n\nTwo PRs merged.",
          createdAt: ago(3),
        }),
      ],
    },
    briefsCut: true,
  });
  const list = view.briefs.list.ok ? view.briefs.list.value : [];
  assert.deepEqual(
    list.map((b) => [b.id, b.slot, b.kicker]),
    [
      ["morning", "morning", "Morning brief · routine"],
      ["other", null, "Digest · routine"],
    ],
  );
  assert.deepEqual(
    list[0]?.sections.map((section) => section.heading),
    ["Markets", "Work"],
  );
  assert.equal(markdownPlain(list[0]?.lead ?? []), "The short of it.");
  // The queue brief is read as lines, not shown here, so the note counts only the briefs drawn.
  assert.match(view.briefs.note, /The newest 2 of the last 24 hours/);
});

test("More keeps the departments, the week and the memory setting", () => {
  const busy = Array.from({ length: 3 }, (_, i) => run(`busy-${i}`, { agent: "cto", startedAt: NOW }));
  const more = morePageView({
    ...emptyMore,
    departments: { ok: true, value: [department("cto"), department("writing")] },
    recentRuns: { ok: true, value: busy },
    recentRunsCut: true,
    mode: "auto",
  });
  assert.ok(more.departments.ok);
  assert.deepEqual(
    more.departments.value.map((d) => [d.name, d.status?.words ?? null, d.latest]),
    [
      ["cto", "Done", "weekly review · Nov 30, 3:00 PM UTC"],
      ["writing", null, "No recent runs"],
    ],
  );
  assert.match(more.memory.words, /apply at once/);
  assert.equal(more.memory.link.href, "/history#memory-mode");
  // Runs that couldn't load don't make every department claim it never ran.
  const failed = morePageView({ ...emptyMore, recentRuns: { ok: false, message: "Couldn't load this week's runs." } });
  assert.ok(failed.departments.ok);
  assert.equal(failed.departments.value[0]?.latest, "Runs couldn't be loaded");
  assert.deepEqual(failed.week.list, { ok: false, message: "Couldn't load this week's runs." });
});

test("the signed-out page is the login form under the masthead", () => {
  const html = loginPage({ returnTo: "/" });
  assert.match(html, /<h1 class="nameplate">The Mirror<\/h1>/);
  assert.match(html, /<h2 id="sign-in">Sign in<\/h2>/);
  assert.match(html, /<form method="post" action="\/login"/);
  assert.match(html, /<input type="password" name="key"/);
  assert.match(html, /<input type="hidden" name="returnTo" value="\/">/);
  assert.doesNotMatch(html, /role="alert"/);
  assert.match(
    loginPage({ returnTo: "/", error: "That owner key is <not> right." }),
    /role="alert"><strong>Problem:<\/strong> That owner key is &#60;not&#62; right\./,
  );
  assert.doesNotMatch(html, /<script/i);
});

test("brief words: reactions read from the form, only http(s) item links, long bodies previewed at a word", () => {
  assert.equal(reactionOf("more"), "more");
  assert.equal(reactionOf("love"), undefined);
  assert.equal(briefItemHref("https://example.com/a"), "https://example.com/a");
  assert.equal(briefItemHref("javascript:alert(1)"), null);
  assert.equal(briefItemHref(undefined), null);
  assert.equal(briefPreview(briefBody("Short.")), null);
  const preview = briefPreview(briefBody("word ".repeat(100))) ?? [];
  assert.ok(markdownPlain(preview).endsWith("word…"));
  assert.ok(markdownPlain(preview).length <= 361);
});

test("when the newest runs were cut off, the page says so instead of claiming a department never ran", () => {
  assert.equal(noRunWords(false), "No runs yet");
  assert.equal(noRunWords(true), "No recent runs");
  const read = Array.from({ length: 3 }, () => ({}));
  assert.equal(weekCut(true, read, read), true);
  assert.equal(weekCut(true, read.slice(1), read), false, "older runs were read too, so the week is complete");
  assert.equal(weekCut(false, read, read), false);
  const list = weekList(Array.from({ length: 11 }, (_, i) => i));
  assert.equal(list.shown.length, 8);
  assert.equal(list.more, "And 3 more; each department's page has them all.");
  assert.equal(weekList([1]).more, "");
});

test("counts for a list that was cut off read as a floor, and an answered question isn't waiting", () => {
  assert.equal(noRunWords(false, false), "Runs couldn't be loaded");
  assert.equal(countLabel(10, true), "10+");
  assert.equal(countLabel(3, false), "3");
  // Asked again after an answer: the old answer's text stays on the run, but decidedAt is cleared, so it waits again.
  const asked = run("again", { status: "needs_decision", decision: "Ship it.", decidedAt: null });
  assert.equal(runStatusLabel(asked).words, "Needs you");
  const view = frontPageView({ ...empty, runs: { ok: true, value: [asked] } });
  assert.deepEqual(
    view.needsYou.list.map((row) => row.id),
    ["again"],
  );
});

test("the sky follows the hour where the owner is", () => {
  assert.equal(skyOf("2026-11-30T06:00:00.000Z"), "dawn");
  assert.equal(skyOf("2026-11-30T12:00:00.000Z"), "day");
  assert.equal(skyOf("2026-11-30T18:00:00.000Z"), "dusk");
  assert.equal(skyOf("2026-11-30T00:30:00.000Z"), "night");
  assert.equal(skyOf("2026-11-30T06:00:00.000Z", "America/Los_Angeles"), "night");
});

test("each department keeps one colour, and the starter departments don't share any", () => {
  const starters = ["cto", "gtm", "product", "routine", "sales", "writing", "x"];
  assert.equal(new Set(starters.map(hueOf)).size, starters.length);
  for (const name of [...starters, "", "département", "a-department-with-a-long-name"]) {
    assert.equal(hueOf(name), hueOf(name));
    assert.ok(hueOf(name) >= 0 && hueOf(name) < HUES);
  }
});

test("a house lights a window per run, hangs a lantern when it asks, and never guesses at what didn't load", () => {
  const week = [run("1"), run("2"), run("3", { agent: "writing" })];
  const [research, writing, sales] = harbour([department("research"), department("writing"), department("sales")], week, [
    run("3", { agent: "writing" }),
  ]);
  assert.deepEqual([research?.lit, research?.asks, research?.words], [2, false, "2 runs"]);
  assert.deepEqual([writing?.lit, writing?.asks, writing?.words], [1, true, "Asks you"]);
  assert.deepEqual([sales?.lit, sales?.words], [0, "No runs"]);
  assert.equal(harbour([department("research")], null, null)[0]?.words, "");
  assert.equal(harbour([department("research")], week, [], true)[0]?.words, "2+ runs");
  const many = Array.from({ length: 30 }, (_, i) => run(String(i)));
  assert.equal(harbour([department("research")], many, [])[0]?.lit, HOUSE_WINDOWS);
});

test("a part that didn't load is never shown as a quiet day, and a cut list of finished runs counts as a floor", () => {
  const failed = frontPageView({ ...empty, runs: { ok: false, message: "Couldn't load the questions waiting on you." } });
  assert.equal(failed.masthead.headline, "Part of this page couldn't be loaded");
  assert.deepEqual(failed.needsYou.problems, ["Couldn't load the questions waiting on you."]);
  const cut = frontPageView({
    ...empty,
    recentRuns: { ok: true, value: [run("r1", { status: "done", finishedAt: NOW })] },
    finishedCut: true,
  });
  assert.equal(cut.done.count, "1+");
  const briefsCut = frontPageView({
    ...empty,
    recentRuns: { ok: true, value: [run("r1", { status: "done", finishedAt: NOW })] },
    briefsCut: true,
  });
  assert.equal(briefsCut.done.count, "1+", "a cut list of the day's briefs is a floor too");
  const answeredCut = frontPageView({
    ...empty,
    recentRuns: { ok: true, value: [run("r1", { status: "done", finishedAt: NOW })] },
    answeredCut: true,
  });
  assert.equal(answeredCut.done.count, "1+", "a cut list of answered questions is a floor too");
});

test("an answered question leaves Needs you and shows under Done as waiting on its department until it finishes", () => {
  const asks = run("asks", { agent: "cto", status: "needs_decision", job: "ship-it", needsDecision: "Ship it?", updatedAt: ago(1) });
  const answered = run("answered", {
    agent: "cto",
    status: "needs_decision",
    job: "fix-flaky-test",
    needsDecision: "Merge?",
    decision: "Yes, merge.",
    decidedAt: ago(2),
    updatedAt: ago(2),
  });
  const pickedUp = run("picked-up", {
    agent: "gtm",
    status: "running",
    job: "launch-plan",
    decision: "Thursday.",
    decidedAt: ago(3),
    updatedAt: ago(3),
  });
  const old = run("old", { agent: "gtm", status: "needs_decision", decision: "No.", decidedAt: ago(30), updatedAt: ago(30) });
  const done = run("finished", { agent: "gtm", status: "done", decision: "Go.", decidedAt: ago(4), finishedAt: ago(1) });
  const view = frontPageView({
    ...empty,
    // The open questions, and separately the runs answered in the last day, so answers never crowd out questions.
    runs: { ok: true, value: [asks, answered] },
    answered: { ok: true, value: [answered, pickedUp, old, done] },
  });
  assert.deepEqual(
    view.needsYou.list.map((row) => row.id),
    ["asks"],
  );
  const rows = view.done.list.flatMap((row) => (row.kind === "run" ? [[row.line, row.status.words]] : []));
  assert.deepEqual(rows, [
    ["You answered cto · fix flaky test", "Answered, waiting on cto"],
    ["You answered gtm · launch plan", "Answered, gtm is on it"],
  ]);
});

test("times read in the copy's own zone, else the browser's, else UTC; a made-up zone is ignored", () => {
  assert.equal(pageTimeZone("Europe/Paris", "America/New_York"), "Europe/Paris");
  assert.equal(pageTimeZone(undefined, "America/New_York"), "America/New_York");
  assert.equal(pageTimeZone("", "Asia/Tokyo"), "Asia/Tokyo");
  assert.equal(pageTimeZone(undefined, "Not/AZone"), "UTC");
  assert.equal(pageTimeZone(undefined, "<script>"), "UTC");
  assert.equal(pageTimeZone(undefined, undefined), "UTC");
});
