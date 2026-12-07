// The front page and its harbour: the words it leads with, the houses, how an
// inbox item reads, and the key states (nothing waiting, several proposals, a
// run asking a question, signed out), all escaped and with no scripts.
import test from "node:test";
import assert from "node:assert/strict";
import {
  runStatusLabel,
  briefsCutWords,
  countLabel,
  noRunWords,
  weekCut,
  weekList,
  briefItemHref,
  briefBody,
  briefPreview,
  reactionOf,
  editionDate,
  frontPageLead,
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
import { briefToggleWords, frontPageView } from "../worker/src/models/front-page.ts";
import { markdownPlain } from "../worker/src/models/markdown.ts";
import { NOW, brief, department, empty, run } from "./support/front-page-fixtures.ts";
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

test("the lead says what is waiting, sums up the week, and never guesses at what didn't load", () => {
  const quiet = frontPageLead({ openDecisions: 0, pendingProposals: 0, weekRuns: [], offSchedule: [] });
  assert.equal(quiet.headline, "Nothing needs you today");
  assert.equal(quiet.dek, "Your departments haven't filed a run this week.");
  assert.deepEqual(quiet.jumps, []);
  const busy = frontPageLead({
    openDecisions: 1,
    pendingProposals: 3,
    weekRuns: [
      { status: "done", decidedAt: null },
      { status: "done", decidedAt: null },
      { status: "failed", decidedAt: null },
    ],
    offSchedule: [{ agent: "routine", routine: "weekly-review", overdue: true }],
  });
  assert.equal(busy.headline, "One question and 3 proposals are waiting on you");
  assert.equal(busy.dek, "This week your departments ran 3 jobs: 2 done, 1 failed. routine · weekly-review is overdue.");
  assert.deepEqual(
    busy.jumps.map((j) => j.label),
    ["Answer the question", "Decide 3 proposals"],
  );
  assert.equal(
    frontPageLead({ openDecisions: 0, pendingProposals: 1, weekRuns: null, offSchedule: [] }).headline,
    "One proposal waits for your yes or no",
  );
  const unknown = frontPageLead({ openDecisions: null, pendingProposals: 0, weekRuns: null, offSchedule: [] });
  assert.equal(unknown.headline, "Part of this page couldn't be loaded");
  assert.equal(unknown.dek, "");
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
  assert.equal(briefToggleWords(false), "Read it all");
  assert.equal(briefToggleWords(true), "Show less");
  assert.equal(briefPreview(briefBody("Short.")), null);
  const preview = briefPreview(briefBody("word ".repeat(100))) ?? [];
  assert.ok(markdownPlain(preview).endsWith("word…"));
  assert.ok(markdownPlain(preview).length <= 361);
  assert.equal(
    frontPageLead({ openDecisions: 0, pendingProposals: 0, weekRuns: null, briefsToday: 2, offSchedule: [] }).dek,
    "2 briefs came in today.",
  );
});

test("when the newest runs were cut off, the page says so instead of claiming a department never ran", () => {
  assert.equal(noRunWords(false), "No runs yet");
  assert.equal(noRunWords(true), "No recent runs");
  const read = Array.from({ length: 3 }, () => ({}));
  assert.equal(weekCut(true, read, read), true);
  assert.equal(weekCut(true, read.slice(1), read), false, "older runs were read too, so the week is complete");
  assert.equal(weekCut(false, read, read), false);
  const runs = Array.from({ length: 50 }, (_, i) => ({ status: i < 40 ? ("done" as const) : ("failed" as const), decidedAt: null }));
  assert.equal(
    frontPageLead({ openDecisions: 0, pendingProposals: 0, weekRuns: runs, weekCut: true, offSchedule: [] }).dek,
    "This week your departments ran more than 50 jobs; of the latest 50, 40 done, 10 failed.",
  );
  const list = weekList(Array.from({ length: 11 }, (_, i) => i));
  assert.equal(list.shown.length, 8);
  assert.equal(list.more, "And 3 more; each department's page has them all.");
  assert.equal(weekList([1]).more, "");
  // One busy department filled the newest runs: the quiet one reads "No recent runs".
  const busy = Array.from({ length: 3 }, (_, i) => run(`busy-${i}`, { agent: "cto", startedAt: NOW }));
  const view = frontPageView({
    ...empty,
    departments: { ok: true, value: [department("cto"), department("writing")] },
    recentRuns: { ok: true, value: busy },
    recentRunsCut: true,
  });
  assert.ok(view.departments.ok);
  assert.deepEqual(
    view.departments.value.map((d) => [d.name, d.status?.words ?? null, d.latest]),
    [
      ["cto", "Done", "weekly-review · Nov 30, 3:00 PM UTC"],
      ["writing", null, "No recent runs"],
    ],
  );
});

test("when today's briefs were cut off, the lead, the index and the briefs section say so", () => {
  assert.equal(noRunWords(false, false), "Runs couldn't be loaded");
  assert.equal(countLabel(10, true), "10+");
  assert.equal(countLabel(3, false), "3");
  assert.equal(briefsCutWords(3, false), "");
  assert.equal(
    frontPageLead({ openDecisions: 0, pendingProposals: 0, weekRuns: null, briefsToday: 10, briefsCut: true, offSchedule: [] }).dek,
    "More than 10 briefs came in today; the newest 10 are on this page.",
  );
  const view = frontPageView({ ...empty, briefs: { ok: true, value: [brief("b1"), brief("b2")] }, briefsCut: true });
  assert.deepEqual(view.index[0], { anchor: "briefs", label: "Today's briefs", count: "2+" });
  assert.match(view.briefs.note, /The newest 2 of the last 24 hours/);
  assert.match(view.lead.dek, /More than 2 briefs came in today; the newest 2 are on this page\./);
  // Runs that couldn't load don't make every department claim it never ran.
  const failed = frontPageView({ ...empty, recentRuns: { ok: false, message: "Couldn't load this week's runs." } });
  assert.ok(failed.departments.ok);
  assert.equal(failed.departments.value[0]?.latest, "Runs couldn't be loaded");
  assert.deepEqual(failed.week.list, { ok: false, message: "Couldn't load this week's runs." });
});

test("a question the owner already answered isn't counted as waiting on them", () => {
  const dek = frontPageLead({
    openDecisions: 0,
    pendingProposals: 0,
    weekRuns: [
      { status: "needs_decision", decidedAt: "2026-11-30T12:00:00.000Z" },
      { status: "needs_decision", decidedAt: null },
    ],
    offSchedule: [],
  }).dek;
  assert.equal(dek, "This week your departments ran 2 jobs: 1 waiting on your answer, 1 answered by you.");
  // Asked again after an answer: the old answer's text stays on the run, but decidedAt is cleared, so it waits again.
  const asked = run("again", { status: "needs_decision", decision: "Ship it.", decidedAt: null });
  assert.equal(
    frontPageLead({ openDecisions: 1, pendingProposals: 0, weekRuns: [asked], offSchedule: [] }).dek,
    "This week your departments ran one job: 1 waiting on your answer.",
  );
  assert.equal(runStatusLabel(asked).words, "Needs you");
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
