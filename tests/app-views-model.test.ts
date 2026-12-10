// The owner page's views for chat clients (MCP Apps): built with the owner
// page's own rules, parsed by the schema the view uses, worded for clients
// that draw no views, and linked to a view resource that can reach nothing.
// Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import {
  APP_TOOL_META,
  APP_VIEW,
  APP_VIEW_META,
  AppViewSchema,
  briefApp,
  HISTORY_LINK,
  needsYouApp,
  NO_BRIEF,
  noBriefWithin,
  ON_YOUR_PAGE,
  pickBrief,
  todayApp,
  viewHref,
} from "../worker/src/models/app-views.ts";
import { doneView, needsYouView } from "../worker/src/models/front-page.ts";
import { TODAYS_BRIEFS, todaysBriefs } from "../worker/src/models/approval.ts";
import { brief, empty, item, NOW, run } from "./support/front-page-fixtures.ts";

const ORIGIN = "https://mirror.example.com";
const off = { origin: ORIGIN, decisions: false };
const on = { origin: ORIGIN, decisions: true };

const asking = run("q1", {
  agent: "cto",
  status: "needs_decision",
  needsDecision: "Ship the **parser** now, or wait for review?",
  updatedAt: "2026-11-30T14:30:00.000Z",
});
const queue = brief("qb", {
  kind: "queue",
  createdAt: "2026-11-30T14:00:00.000Z",
  items: [{ key: "pr-1", title: "Parser PR is green", url: "https://github.com/example/repo/pull/1", app: "github", need: "merge" }],
});

test("the view resource is an MCP App page that declares no outside origin, and the tools point at it", () => {
  assert.ok(APP_VIEW.uri.startsWith("ui://"));
  assert.equal(APP_VIEW.mimeType, "text/html;profile=mcp-app");
  assert.deepEqual(APP_VIEW_META.ui.csp, { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [] });
  assert.ok(!("domain" in APP_VIEW_META.ui), "no dedicated origin: the view calls no API and runs no sign-in");
  assert.equal(APP_TOOL_META.ui.resourceUri, APP_VIEW.uri);
  assert.equal(APP_TOOL_META["ui/resourceUri"], APP_VIEW.uri);
  assert.deepEqual(APP_TOOL_META.ui.visibility, ["model", "app"]);
});

test("needs you is the owner page's section, parsed by the view's schema, with its words for clients without views", () => {
  const input = { ...empty, runs: { ok: true as const, value: [asking] }, queue: { ok: true as const, value: queue } };
  const view = needsYouApp(input, off);
  assert.deepEqual(view.needsYou, needsYouView(input), "the same rows, ranked the same way, as the owner page");
  assert.equal(AppViewSchema.parse(view).view, "needs-you");
  assert.equal(view.headline, "2 things need you");
  assert.match(view.text, /The cto department asks .*Ship the parser now, or wait for review\?/);
  assert.match(view.text, /Parser PR is green \(github, Ready to merge\) https:\/\/github\.com\/example\/repo\/pull\/1/);
  assert.match(view.text, new RegExp(`${ON_YOUR_PAGE}: ${ORIGIN}/`));
  assert.doesNotMatch(view.text, /\*\*/, "Markdown is read into words, not shown as syntax");
  assert.match(needsYouApp(input, on).text, /answer_run sends an answer only on their explicit instruction/);
});

test("proposals left on More are a link to the owner's page, never something the view decides", () => {
  const input = { ...empty, inbox: { ok: true as const, value: [item("i1", "memory", { type: "rule", body: "A synthetic rule." })] } };
  const view = needsYouApp(input, on);
  const [row] = view.needsYou.list;
  assert.equal(row?.kind, "proposals");
  assert.match(view.text, new RegExp(`${ORIGIN}/more#inbox`));
});

test("today is the owner page's Done, and points to the history for memory changes and Undo", () => {
  const finished = run("d1", { status: "done", summary: "Merged the parser.", finishedAt: "2026-11-30T13:00:00.000Z" });
  const input = {
    ...empty,
    recentRuns: { ok: true as const, value: [finished] },
    briefs: { ok: true as const, value: [brief("b1", { title: "Morning brief" })] },
  };
  const view = todayApp(input, off);
  assert.deepEqual(view.done, doneView(input));
  assert.deepEqual(view.history, HISTORY_LINK);
  assert.equal(AppViewSchema.parse(view).view, "today");
  assert.match(view.text, /research · weekly review \[Done\]/);
  assert.match(view.text, /Morning brief/);
  assert.match(view.text, new RegExp(`${ORIGIN}/history`));
});

test("today's briefs are chosen as the owner page chooses them: queue and log briefs take no brief's place, and the log stays", () => {
  const read = [
    brief("q", { kind: "queue" }),
    brief("l", { kind: "log" }),
    ...Array.from({ length: TODAYS_BRIEFS + 2 }, (_, i) => brief(`b${i}`, { title: `Brief ${i}` })),
  ];
  const chosen = todaysBriefs(read, false);
  assert.equal(chosen.briefs.filter((b) => b.kind !== "log").length, TODAYS_BRIEFS);
  assert.ok(
    chosen.briefs.some((b) => b.id === "l"),
    "the day's log line is kept",
  );
  assert.ok(!chosen.briefs.some((b) => b.kind === "queue"));
  assert.equal(chosen.cut, true);
  assert.equal(todaysBriefs(read.slice(0, 3), false).cut, false);
  assert.equal(todaysBriefs(read.slice(0, 3), true).cut, true, "more of the day unread");
});

test("show_brief picks the newest morning or evening brief by its run's job or title, never a queue or log", () => {
  const morning = brief("m", { runId: "rm", title: "Today", createdAt: "2026-11-30T07:00:00.000Z" });
  const evening = brief("e", { runId: "re", title: "Evening brief: a quiet day", createdAt: "2026-11-29T20:00:00.000Z" });
  const log = brief("l", { kind: "log", createdAt: "2026-11-30T14:50:00.000Z" });
  const newestQueue = brief("q", { kind: "queue", createdAt: "2026-11-30T14:55:00.000Z" });
  const runs = new Map([["rm", run("rm", { job: "morning-brief" })]]);
  const briefs = [newestQueue, log, morning, evening];
  assert.equal(pickBrief(briefs, runs, "morning")?.id, "m");
  assert.equal(pickBrief(briefs, runs, "evening")?.id, "e");
  assert.equal(pickBrief(briefs, runs, "newest")?.id, "m");
  assert.equal(pickBrief([log, newestQueue], runs, "newest"), null);
  // Past what it looked through, it says how far it looked instead of that none has come in.
  assert.match(noBriefWithin("morning", 500), /^No morning brief among your newest 500 briefs/);
  assert.equal(noBriefWithin("newest", 500), NO_BRIEF.newest);
});

test("a brief is set as the owner page sets it, and in words; none says so", () => {
  const body = "Lead line with a [link](https://example.com/a).\n\n## Markets\n\nQuiet day. <script>alert(1)</script>";
  const one = brief("m", { runId: "rm", title: "Morning brief", body });
  const input = {
    ...empty,
    briefs: { ok: true as const, value: [one] },
    recentRuns: { ok: true as const, value: [run("rm", { job: "morning-brief" })] },
  };
  const view = briefApp(input, off, NO_BRIEF.morning);
  assert.equal(view.brief?.slot, "morning");
  assert.equal(view.brief?.sections[0]?.heading, "Markets");
  assert.equal(AppViewSchema.parse(view).view, "brief");
  assert.match(view.text, /Good morning\. Morning brief/);
  assert.match(view.text, /Markets\nQuiet day\./);
  assert.match(view.text, new RegExp(`${ORIGIN}/#brief-m`));
  const none = briefApp({ ...empty }, off, NO_BRIEF.morning);
  assert.equal(none.brief, null);
  assert.equal(none.text, NO_BRIEF.morning);
});

test("a view opens only the back office's own paths and the links the model already checked", () => {
  assert.equal(viewHref(ORIGIN, "/more#inbox"), `${ORIGIN}/more#inbox`);
  assert.equal(viewHref(ORIGIN, "#brief-b1"), `${ORIGIN}/#brief-b1`);
  assert.equal(viewHref(ORIGIN, "https://github.com/example/repo/pull/1"), "https://github.com/example/repo/pull/1");
  assert.equal(viewHref(ORIGIN, "t3code://threads/env/thread"), "t3code://threads/env/thread");
  assert.equal(viewHref(ORIGIN, "javascript:alert(1)"), null);
  assert.equal(viewHref(ORIGIN, "//evil.example.com/x"), null);
  assert.equal(viewHref(ORIGIN, "data:text/html,x"), null);
});

test("the view's schema refuses what it can't draw", () => {
  assert.equal(AppViewSchema.safeParse({ view: "needs-you", origin: ORIGIN }).success, false);
  assert.equal(AppViewSchema.safeParse({ view: "settings", origin: ORIGIN, decisions: true, text: "" }).success, false);
  assert.ok(NOW);
});
