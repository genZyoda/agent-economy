// The view rules: a definition is only the parts the page knows, with their
// defaults filled in; a drafts part selects by status and tag up to its
// limit; and only the newest change, with the view still as it left it, can
// be undone. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { draftsFor, undoable, viewChangeWords, ViewDefinitionSchema, type ViewChange } from "../worker/src/models/views.ts";

test("a definition fills in each part's defaults and refuses anything the page can't draw", () => {
  const parsed = ViewDefinitionSchema.parse({ title: "Example", parts: [{ type: "drafts" }] });
  assert.deepEqual(parsed.parts[0], { type: "drafts", groupBy: "status", text: "preview", comments: true, limit: 20 });
  assert.equal(ViewDefinitionSchema.safeParse({ title: "Code", parts: [{ type: "script", body: "alert(1)" }] }).success, false);
  assert.equal(ViewDefinitionSchema.safeParse({ title: "No parts", parts: [] }).success, false);
  assert.equal(
    ViewDefinitionSchema.safeParse({ title: "Bad link", parts: [{ type: "links", links: [{ title: "x", url: "javascript:alert(1)" }] }] })
      .success,
    false,
  );
});

test("a drafts part selects by status and tag, newest first, up to its limit", () => {
  const drafts = [
    { id: "1", status: "rough" as const, tags: ["blog"] },
    { id: "2", status: "final" as const, tags: ["blog"] },
    { id: "3", status: "rough" as const, tags: ["essay"] },
    { id: "4", status: "rough" as const, tags: ["blog", "essay"] },
  ];
  const part = ViewDefinitionSchema.parse({ title: "t", parts: [{ type: "drafts", statuses: ["rough"], tags: ["blog"], limit: 1 }] })
    .parts[0];
  assert.ok(part?.type === "drafts");
  assert.deepEqual(
    draftsFor(part, drafts).map((d) => d.id),
    ["1"],
  );
  assert.deepEqual(
    draftsFor({ ...part, limit: 10 }, drafts).map((d) => d.id),
    ["1", "4"],
  );
});

test("only the newest change, with the view as it left it, can be undone", () => {
  const a = ViewDefinitionSchema.parse({ title: "A", parts: [{ type: "note", body: "a" }] });
  const b = ViewDefinitionSchema.parse({ title: "B", parts: [{ type: "note", body: "b" }] });
  const change: ViewChange = { id: "c2", at: "", name: "v", before: a, after: b, agent: "", runId: "", undoes: "", undoneAt: null };
  assert.equal(undoable(change, change, b), true);
  assert.equal(undoable(change, { ...change, id: "c3" }, b), false, "a newer change came after it");
  assert.equal(undoable(change, change, a), false, "the view isn't as it left it");
  assert.equal(undoable({ ...change, undoneAt: "x" }, change, b), false, "already undone");
  assert.equal(viewChangeWords({ before: null, after: a, undoes: "" }), "Made this view");
  assert.equal(viewChangeWords({ before: a, after: null, undoes: "" }), "Removed this view");
  assert.equal(viewChangeWords({ before: a, after: b, undoes: "" }), "Changed this view");
  assert.equal(viewChangeWords({ before: null, after: a, undoes: "c1" }), "Brought back");
});
