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
  chosenReactions,
  doneOf,
  DONE_WORDS,
  landedBefore,
  landedOf,
  landingUrl,
  reactionButtonWords,
  spotOf,
  spotParam,
  type Spot,
} from "../worker/src/models/approval.ts";
import { computeMetrics, type AgentDefinition, type Brief, type InboxItem, type Run } from "../worker/src/models/mirror.ts";
import { approvalPage, placeLanded, type ApprovalPageData } from "../worker/src/views/approval-page.ts";
import { required } from "./support/json.ts";
import { loginPage } from "../worker/src/views/login-page.ts";

const NOW = "2026-11-30T15:00:00.000Z";

const department = (name: string): AgentDefinition => ({
  name,
  description: `The ${name} department.`,
  prompt: `You are ${name}.`,
  namespace: name,
  tools: null,
  mode: "spawned",
  approval: "standard",
  routines: [],
  model: "",
  effort: "",
  updatedAt: NOW,
  version: 1,
});

const item = (id: string, kind: InboxItem["kind"], payload: Record<string, unknown>, fields: Partial<InboxItem> = {}): InboxItem => ({
  id,
  kind,
  namespace: "self",
  payload,
  reason: "",
  source: "assistant:kit:synthetic-laptop",
  agent: "",
  runId: null,
  status: "pending",
  decisionNote: "",
  resultId: null,
  createdAt: "2026-11-30T14:00:00.000Z",
  decidedAt: null,
  ...fields,
});

const run = (id: string, fields: Partial<Run> = {}): Run => ({
  id,
  agent: "research",
  status: "done",
  summary: "",
  needsDecision: "",
  decision: "",
  harness: "claude-code",
  sessionId: "",
  job: "weekly-review",
  threadUrl: "",
  inputTokens: null,
  outputTokens: null,
  cacheReadTokens: null,
  cacheWriteTokens: null,
  costUsd: null,
  model: "",
  startedAt: "2026-11-29T10:00:00.000Z",
  finishedAt: null,
  decidedAt: null,
  updatedAt: "2026-11-29T10:00:00.000Z",
  ...fields,
});

const metrics = computeMetrics({
  now: Date.parse(NOW),
  memories: { total: 0, pinned: 0, createdThisWeek: 0, reinforcedThisWeek: 0, usedThisWeek: 0 },
  inbox: { pending: 0, approvedThisWeek: 0, rejectedThisWeek: 0 },
  events: { thisWeek: 0, unprocessed: 0, sessionsThisWeek: 0 },
  recallsThisWeek: 0,
  memoryLog: { injections: 0, recalls: 0, recallHits: 0, recallMisses: 0, misses: 0 },
  agents: [],
  lastRuns: [],
  openDecisions: 0,
});

const empty: ApprovalPageData = {
  runs: { ok: true, value: [] },
  recentRuns: { ok: true, value: [] },
  briefs: { ok: true, value: [] },
  now: NOW,
  inbox: { ok: true, value: [] },
  memories: { found: new Map(), failed: false },
  proposalThreads: new Map(),
  agents: [department("research")],
  metrics: { ok: true, value: metrics },
  connections: { ok: true, value: [] },
  departments: { ok: true, value: [department("research")] },
  exchanges: { ok: true, value: [] },
  memoryLog: { ok: true, value: [] },
  timeZone: "UTC",
};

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

test("an empty inbox: the masthead, a quiet lead and both empty states", () => {
  const html = approvalPage(empty);
  assert.match(html, /<h1 class="nameplate">The Mirror<\/h1>/);
  assert.match(html, /<span class="dateline">Monday, November 30, 2026<\/span>/);
  assert.match(html, /<h2 id="lead" class="headline">Nothing needs you today<\/h2>/);
  assert.match(html, /Nothing is waiting on you\./);
  assert.match(html, /No proposals to decide\./);
  assert.match(html, /<form method="post" action="\/logout">/);
  assert.doesNotMatch(html, /class="jump"/);
  assert.doesNotMatch(html, /<script/i);
});

test("several inbox items each read in plain words, with Approve and Reject and the internals behind a toggle", () => {
  const html = approvalPage({
    ...empty,
    inbox: {
      ok: true,
      value: [
        item(
          "i-1",
          "memory",
          { type: "preference", body: "Short <b>replies</b>, please." },
          { source: 'assistant:kit:laptop — "mirror-cli"' },
        ),
        item("i-2", "recommendation", { text: "Cite sources." }, { namespace: "research", agent: "research" }),
        item("i-3", "agent", { name: "sales", description: "Finds customers." }, { namespace: "sales", source: "owner" }),
      ],
    },
  });
  assert.match(html, /Inbox <span class="muted">\(3\)<\/span>/);
  assert.match(html, /<h2 id="lead" class="headline">3 proposals wait for your yes or no<\/h2>/);
  assert.match(html, /<a href="#inbox">Decide 3 proposals<\/a>/);
  assert.match(html, /<h3 id="inbox-i-1">Remember about you<\/h3>\s*<p class="quote">Short &#60;b&#62;replies&#60;\/b&#62;, please\.<\/p>/);
  assert.match(html, /<h3 id="inbox-i-2">Add a standing rule for the research department<\/h3>/);
  assert.match(html, /<h3 id="inbox-i-3">Add the sales department<\/h3>/);
  assert.match(html, /From an agent on laptop/);
  assert.match(html, /From the research department on synthetic-laptop/);
  assert.match(html, /From you/);
  assert.equal(html.match(/<button class="approve" name="decision" value="approve">Approve/g)?.length, 3);
  assert.equal(html.match(/<button class="reject" name="decision" value="reject">Reject/g)?.length, 3);
  for (const id of ["i-1", "i-2", "i-3"])
    assert.match(html, new RegExp(`<form class="decide" method="post" action="/inbox/${id}/decision">`));
  // The caller string and the item id show only inside the details toggle.
  const outside = html.replace(/<details class="more">[\s\S]*?<\/details>/g, "");
  assert.doesNotMatch(outside, /mirror-cli|assistant:kit|i-1<|i-2</);
  assert.match(html, /<dt>Proposed by<\/dt><dd>assistant:kit:laptop — &#34;mirror-cli&#34;<\/dd>/);
  assert.match(html, /<dt>Item<\/dt><dd>i-1<\/dd>/);
  assert.doesNotMatch(html, /<script|<b>/i);
});

test("a run that needs a decision leads the page with its question and an answer box", () => {
  const asking = run("run-1", {
    agent: "cto",
    status: "needs_decision",
    needsDecision: "Approve the <merge>?",
    summary: "Opened the pull request.",
    threadUrl: "https://example.com/pr/1",
    updatedAt: "2026-11-30T12:00:00.000Z",
  });
  const html = approvalPage({ ...empty, runs: { ok: true, value: [asking] }, recentRuns: { ok: true, value: [asking, run("run-2")] } });
  assert.match(html, /<h2 id="lead" class="headline">One question is waiting on your answer<\/h2>/);
  assert.match(html, /<a href="#needs-you">Answer the question<\/a>/);
  assert.match(html, /Needs you <span class="muted">\(1\)<\/span>/);
  assert.match(html, /<span class="kicker">The cto department asks<\/span>/);
  assert.match(html, /<h3 id="run-run-1" class="pre">Approve the &#60;merge&#62;\?<\/h3>/);
  assert.match(html, /<form class="decide" method="post" action="\/runs\/run-1\/decision">/);
  assert.match(html, /<input type="hidden" name="updatedAt" value="2026-11-30T12:00:00.000Z">/);
  assert.match(html, /<textarea name="decision"[^>]*required>/);
  assert.match(html, /<a href="https:\/\/example\.com\/pr\/1" rel="noreferrer noopener">Open the thread<\/a>/);
  // This week's column and the department's newest run.
  assert.match(html, /<h2 id="this-week">This week <span class="muted">\(2\)<\/span>/);
  assert.match(html, /This week your departments ran 2 jobs: 1 done, 1 waiting on your answer\./);
  assert.doesNotMatch(html, /<script/i);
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
  assert.equal(briefPreview("Short."), null);
  const preview = briefPreview("word ".repeat(100));
  assert.ok(preview?.endsWith("word…"));
  assert.ok((preview?.length ?? 0) <= 361);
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
  const html = approvalPage({
    ...empty,
    departments: { ok: true, value: [department("cto"), department("writing")] },
    recentRuns: { ok: true, value: busy },
    recentRunsCut: true,
  });
  assert.match(
    html,
    /<a href="\/departments\/writing">writing<\/a><\/h3><p class="small muted">The writing department\.<\/p><p class="meta-line">No recent runs<\/p>/,
  );
  assert.doesNotMatch(html, /No runs yet/);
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
  const brief = (id: string): Brief => ({
    id,
    runId: "r",
    agent: "routine",
    kind: "note",
    title: `Brief ${id}`,
    body: "",
    items: [],
    createdAt: NOW,
  });
  const html = approvalPage({ ...empty, briefs: { ok: true, value: [brief("b1"), brief("b2")] }, briefsCut: true });
  assert.match(html, /<a href="#briefs">Today&#39;s briefs<\/a><span class="muted">2\+<\/span>/);
  assert.match(html, /The newest 2 of the last 24 hours/);
  assert.match(html, /More than 2 briefs came in today; the newest 2 are on this page\./);
  // Runs that couldn't load don't make every department claim it never ran.
  const failed = approvalPage({ ...empty, recentRuns: { ok: false, message: "Couldn't load this week's runs." } });
  assert.match(failed, /<p class="meta-line">Runs couldn&#39;t be loaded<\/p>/);
  assert.doesNotMatch(failed, /No runs yet/);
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

test("the harbour links every department, escaped, with no script or outside image", () => {
  const html = approvalPage({
    ...empty,
    departments: { ok: true, value: [department("research"), department("<b>odd")] },
    recentRuns: { ok: true, value: [run("1"), run("2")] },
  });
  const scene = html.slice(html.indexOf('<div class="harbour sky-day">'), html.indexOf('<nav class="index"'));
  assert.match(scene, /<a href="\/departments\/research">/);
  assert.match(scene, /<strong>research<\/strong><span>2 runs<\/span>/);
  assert.match(scene, /<strong>&#60;b&#62;odd<\/strong>/);
  // Each house is drawn twice: once on the quay and once in the water, which screen readers skip.
  assert.equal(scene.match(/class="lit"/g)?.length, 4);
  assert.equal(scene.match(/<div class="reflection" aria-hidden="true">/g)?.length, 2);
  assert.doesNotMatch(html, /<script|<img|<image|<b>|url\((?!#)/i);
  assert.match(approvalPage({ ...empty, departments: { ok: false, message: "Couldn't load." } }), /<div class="town"><\/div>/);
});

test("white text is readable on every department colour, and on the lighthouse's and the setting's", () => {
  const html = approvalPage(empty);
  const colours = [...html.matchAll(/--hue:#([0-9a-f]{6})/g)].map((match) => match[1] ?? "");
  assert.equal([...html.matchAll(/\.hue-\d\{--hue:/g)].length, HUES);
  assert.equal(colours.length, HUES + 3);
  for (const colour of colours) {
    const [r = 0, g = 0, b = 0] = [0, 2, 4].map((at) => {
      const channel = parseInt(colour.slice(at, at + 2), 16) / 255;
      return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    assert.ok(1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) >= 4.5, `#${colour}`);
  }
});

test("a pressed button lands back where it was pressed: spots read back safely, and the result goes where the card was", () => {
  const spots: Spot[] = [
    { kind: "inbox", next: "item-2" },
    { kind: "run", next: "" },
    { kind: "connection", next: "kit_1" },
    { kind: "brief", briefId: "b-1", itemKey: "rates:2026.q4" },
    { kind: "brief", briefId: "b-1", itemKey: null },
    { kind: "change", id: "c-9" },
    { kind: "mode" },
  ];
  for (const spot of spots) assert.deepEqual(spotOf(spotParam(spot)), spot);
  for (const bad of ["", "inbox", "house:x", "change:", "brief:/rates", "brief:b-1/", "inbox:<script>", "change:a b"])
    assert.equal(spotOf(bad), undefined, bad);
  assert.equal(
    landingUrl("/", "reacted-more", { kind: "brief", briefId: "b-1", itemKey: "rates" }),
    "/?done=reacted-more&at=brief%3Ab-1%2Frates#done",
  );
  assert.equal(
    landingUrl("/history", "undone", { kind: "change", id: "c-9" }, "days=30"),
    "/history?days=30&done=undone&at=change%3Ac-9#done",
  );
  assert.equal(doneOf("approved"), "approved");
  assert.equal(doneOf("hacked"), undefined);
  assert.equal(landedOf("hacked", "mode"), undefined);
  assert.deepEqual(
    landedOf("revoked", "nonsense"),
    { words: DONE_WORDS.revoked, spot: null },
    "an unreadable spot still shows, at the top",
  );

  const landed = required(landedOf("approved", "inbox:b"));
  assert.equal(landedBefore(landed, "inbox", ["a", "b", "c"]), 1, "before the card that followed it");
  assert.equal(landedBefore(landed, "inbox", ["a", "c"]), 2, "at the end when that card has gone too");
  assert.equal(landedBefore(landed, "run", ["a", "b"]), null, "another list");
  const cards = placeLanded(landed, "inbox", ["a", "b"], ["<A>", "<B>"]);
  assert.equal(cards.cards, `<A><p class="landed" id="done" role="status">Approved ✓ The change is applied.</p><B>`);
  assert.equal(
    placeLanded(landed, "inbox", [], []).lead,
    `<p class="landed" id="done" role="status">Approved ✓ The change is applied.</p>`,
  );
  assert.equal(placeLanded(landed, "run", ["a"], ["<A>"]).cards, "<A>");
});

test("the choice shown on a brief and its items is the newest reaction of each kind, from what was stored", () => {
  const at = (minute: number) => `2026-11-30T15:${String(minute).padStart(2, "0")}:00.000Z`;
  const choiceOf = chosenReactions([
    { briefId: "b", itemKey: "x", reaction: "less", createdAt: at(5) },
    { briefId: "b", itemKey: "x", reaction: "more", createdAt: at(1) },
    { briefId: "b", itemKey: null, reaction: "saved", createdAt: at(2) },
    { briefId: "b", itemKey: null, reaction: "more", createdAt: at(3) },
    { briefId: "b", itemKey: null, reaction: "skipped", createdAt: at(1) },
  ]);
  assert.deepEqual(choiceOf("b", "x"), { lean: "less", keep: null });
  assert.deepEqual(choiceOf("b", null), { lean: "more", keep: "saved" }, "leaning and keeping are chosen apart");
  assert.deepEqual(choiceOf("b", "y"), { lean: null, keep: null });
  assert.deepEqual(choiceOf("other", "x"), { lean: null, keep: null });
  assert.equal(reactionButtonWords(choiceOf("b", "x"), "less"), "Less like this ✓");
  assert.equal(reactionButtonWords(choiceOf("b", "x"), "more"), "More like this");
});
