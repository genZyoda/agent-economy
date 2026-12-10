// The owner page's WebMCP tools as data (worker/src/models/webmcp.ts): the
// names never reach merging, money, publishing, the memory setting or tokens;
// every input schema is closed; acting tools only prepare a confirmation; and
// answers are words and Markdown blocks. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { frontPageView } from "../worker/src/models/front-page.ts";
import { reviewText } from "../worker/src/models/approval.ts";
import {
  briefAnswer,
  decidableKind,
  memoryChangeAnswer,
  doneTodayAnswer,
  needsYouAnswer,
  prepareAnswer,
  prepareDecision,
  prepareUndo,
  WEBMCP_NEVER,
  WEBMCP_TOOLS,
} from "../worker/src/models/webmcp.ts";
import { brief, empty, run } from "./support/front-page-fixtures.ts";

test("seven tools: four that read, three that act only through the owner, none near money, merging, publishing or settings", () => {
  assert.deepEqual(
    WEBMCP_TOOLS.filter((t) => !t.acts).map((t) => t.name),
    ["get_needs_you", "get_done_today", "get_brief", "get_memory_change"],
  );
  assert.deepEqual(
    WEBMCP_TOOLS.filter((t) => t.acts).map((t) => t.name),
    ["undo_memory_change", "answer_run", "decide_item"],
  );
  for (const tool of WEBMCP_TOOLS) {
    assert.doesNotMatch(tool.name, WEBMCP_NEVER, tool.name);
    assert.equal(tool.inputSchema.additionalProperties, false, tool.name);
    for (const key of tool.inputSchema.required) assert.ok(key in tool.inputSchema.properties, `${tool.name}.${key}`);
    if (tool.acts) assert.match(tool.description, /owner/, `${tool.name} says the owner confirms`);
  }
  for (const word of ["merge_pr", "spend_money", "publish_post", "set_memory_mode", "mint_token", "revoke_connection"])
    assert.match(word, WEBMCP_NEVER, word);
});

test("only items that aren't about memory or a department can be put to the owner by an agent", () => {
  for (const kind of ["memory", "pin", "update", "forget", "agent", "recommendation", "unreadable"])
    assert.equal(decidableKind(kind), false, kind);
  assert.equal(decidableKind("recommendation"), false, "approved, a recommendation is a pinned rule");
  assert.equal(decidableKind("example-kind"), true);
});

test("an acting tool prepares a confirmation in words and the request it would send; unknown ids prepare nothing", () => {
  const view = frontPageView({
    ...empty,
    runs: {
      ok: true,
      value: [run("r1", { agent: "cto", status: "needs_decision", needsDecision: "Ship it?", updatedAt: "2026-11-30T12:00:00.000Z" })],
    },
  });
  const prepared = prepareAnswer(view, "r1", reviewText("Yes, **ship**."), "Yes, **ship**.");
  assert.ok(prepared.ok);
  assert.equal(prepared.confirmation.title, "Send this answer to the cto department?");
  assert.equal(prepared.confirmation.confirm, "Send answer");
  assert.deepEqual(prepared.send, { kind: "answer", id: "r1", decision: "Yes, **ship**.", expectedUpdatedAt: "2026-11-30T12:00:00.000Z" });
  assert.equal(prepareAnswer(view, "r1", [], "   ").ok, false);
  assert.equal(prepareAnswer(view, "nope", [], "x").ok, false);
  assert.equal(prepareUndo(view, "nope").ok, false);
  assert.equal(prepareDecision([], "nope", "approve").ok, false);
  const answer = needsYouAnswer(view);
  assert.equal(answer.text, "One thing needs you.");
  assert.doesNotMatch(JSON.stringify(answer), /<[a-z]/);
});

test("a brief line's id from get_done_today is the id get_brief takes", () => {
  const view = frontPageView({
    ...empty,
    briefs: { ok: true, value: [brief("b-7", { title: "Tuesday", body: "Lead.\n\n## Work\n\nTwo merged." })] },
  });
  const line = doneTodayAnswer(view).items;
  assert.ok(Array.isArray(line));
  const id = JSON.parse(JSON.stringify(line)).find((row: { kind: string }) => row.kind === "brief")?.id;
  assert.equal(id, "b-7");
  const read = briefAnswer(view, id);
  assert.equal(read.title, "Tuesday");
  assert.equal(briefAnswer(view, "brief:b-7").title, "Tuesday", "the Done row's own id works too");
});

test("an id on a part of the page that couldn't be read isn't called missing: the answer says the part didn't load", () => {
  const failed = frontPageView({
    ...empty,
    runs: { ok: false, message: "Couldn't load the questions waiting on you." },
    briefs: { ok: false, message: "Couldn't load today's briefs." },
    memory: { mode: "approve", cut: false, changes: { ok: false, message: "Couldn't load what changed in memory." } },
  });
  assert.match(briefAnswer(failed, "b-1").text, /couldn't be loaded \(Couldn't load today's briefs\.\)/);
  assert.match(memoryChangeAnswer(failed, "c-1").text, /Couldn't load what changed in memory/);
  const undo = prepareUndo(failed, "c-1");
  assert.ok(!undo.ok);
  assert.match(undo.answer.text, /Try again/);
  const answer = prepareAnswer(failed, "r-1", [], "Yes");
  assert.ok(!answer.ok);
  assert.match(answer.answer.text, /Couldn't load the questions waiting on you/);
  const decision = prepareDecision([], "i-1", "approve", ["Couldn't load the More page."]);
  assert.ok(!decision.ok);
  assert.match(decision.answer.text, /Couldn't load the More page/);
  // Loaded and simply not there: that is what it says.
  assert.match(briefAnswer(frontPageView(empty), "b-1").text, /^There is no brief/);
});

test("get_done_today says when part of the day couldn't be loaded, and answer_run's confirmation shows the whole question", () => {
  const failed = frontPageView({
    ...empty,
    recentRuns: { ok: false, message: "Couldn't load what your departments finished." },
  });
  const done = doneTodayAnswer(failed);
  assert.match(done.text, /^Nothing that loaded was done.*couldn't be loaded: Couldn't load what your departments finished\./);
  assert.equal(doneTodayAnswer(frontPageView(empty)).text, "Nothing was done in the last 24 hours.");
  const view = frontPageView({
    ...empty,
    runs: {
      ok: true,
      value: [
        run("r1", {
          agent: "cto",
          status: "needs_decision",
          needsDecision: "Two options:\n\n- Ship on Friday\n- Wait for the review",
          updatedAt: "2026-11-30T12:00:00.000Z",
        }),
      ],
    },
  });
  const prepared = prepareAnswer(view, "r1", reviewText("The second one."), "The second one.");
  assert.ok(prepared.ok);
  const shown = JSON.stringify(prepared.confirmation.words);
  assert.match(shown, /The question.*Two options.*Ship on Friday.*Wait for the review.*The answer.*The second one\./);
});

test("get_needs_you says which queue lines only the owner can answer, and get_done_today reads the day's log line", () => {
  const view = frontPageView({
    ...empty,
    briefs: { ok: true, value: [brief("log1", { kind: "log", title: "Today", body: "Merged two pull requests." })] },
    queue: {
      ok: true,
      value: brief("q", {
        kind: "queue",
        title: "Queue",
        body: "What waits on you.",
        items: [{ key: "pr", title: "PR #7", app: "github", need: "merge", url: "https://example.com/pr/7", blocks: "the 0.3 release" }],
      }),
    },
  });
  const needs = JSON.stringify(needsYouAnswer(view).items);
  assert.match(needs, /"need":"Ready to merge"/);
  assert.match(needs, /"holdsUp":"the 0.3 release"/);
  assert.match(JSON.stringify(doneTodayAnswer(view).items), /"kind":"log".*"line":"Merged two pull requests\."/);
});
