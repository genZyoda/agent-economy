// The owner page's WebMCP tools as data (worker/src/models/webmcp.ts): the
// names never reach merging, money, publishing, the memory setting or tokens;
// every input schema is closed; acting tools only prepare a confirmation; and
// answers are words and Markdown blocks. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { frontPageView } from "../worker/src/models/front-page.ts";
import { reviewText } from "../worker/src/models/approval.ts";
import {
  decidableKind,
  needsYouAnswer,
  prepareAnswer,
  prepareDecision,
  prepareUndo,
  WEBMCP_NEVER,
  WEBMCP_TOOLS,
} from "../worker/src/models/webmcp.ts";
import { empty, run } from "./support/front-page-fixtures.ts";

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
  for (const kind of ["memory", "pin", "update", "forget", "agent", "unreadable"]) assert.equal(decidableKind(kind), false, kind);
  assert.equal(decidableKind("recommendation"), true);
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
