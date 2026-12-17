// The draft rules: a revision changes only what it names and moves one
// version on, a save that changes nothing is seen as such, and a link is an
// http(s) address or nothing. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { isDraftLink, newDraft, openComments, revisedDraft, unchanged, versionOf } from "../worker/src/models/drafts.ts";

const by = { agent: "writing", runId: "run-1", at: "2026-01-01T10:00:00.000Z" };
const first = newDraft({ id: "d1", title: "An example", status: "research", body: "Sources.", tags: ["blog", "blog", "essay"] }, by);

test("a new draft starts at version 1 with its tags once each and no link", () => {
  assert.equal(first.version, 1);
  assert.deepEqual(first.tags, ["blog", "essay"]);
  assert.equal(first.link, "");
  assert.equal(first.createdAt, first.updatedAt);
});

test("a revision changes only what it names and moves one version on", () => {
  const later = { agent: "employee-0", runId: "", at: "2026-01-02T10:00:00.000Z" };
  const next = revisedDraft(first, { status: "rough" }, later);
  assert.equal(next.version, 2);
  assert.equal(next.status, "rough");
  assert.equal(next.body, "Sources.");
  assert.equal(next.title, "An example");
  assert.equal(next.agent, "employee-0");
  assert.equal(next.createdAt, first.createdAt);
  assert.equal(next.updatedAt, later.at);
  assert.equal(unchanged(first, next), false);
  assert.equal(unchanged(first, revisedDraft(first, { status: "research", tags: ["blog", "essay"] }, later)), true);
  assert.equal(unchanged(first, revisedDraft(first, { tags: ["essay", "blog"] }, later)), false, "tag order counts");
});

test("a version keeps the draft's state and what changed", () => {
  const kept = versionOf(first, "First pass.");
  assert.equal(kept.draftId, "d1");
  assert.equal(kept.version, 1);
  assert.equal(kept.note, "First pass.");
  assert.equal(kept.at, first.updatedAt);
});

test("a link is an http(s) address or empty", () => {
  assert.equal(isDraftLink(""), true);
  assert.equal(isDraftLink("https://example.com/page"), true);
  assert.equal(isDraftLink("javascript:alert(1)"), false);
  assert.equal(isDraftLink("https://example.com/a b"), false);
});

test("open comments are the ones no version answered", () => {
  const base = { draftId: "d1", version: 1, body: "A note.", createdAt: by.at, addressedAt: null };
  const comments = [
    { ...base, id: "c1", addressedVersion: null },
    { ...base, id: "c2", addressedVersion: 2, addressedAt: by.at },
  ];
  assert.deepEqual(
    openComments(comments).map((c) => c.id),
    ["c1"],
  );
});
