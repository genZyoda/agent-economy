// The change feed's rules that need no running Worker: how a write raises
// topic versions, and which topics a client reloads after missing some.
import test from "node:test";
import assert from "node:assert/strict";
import { BumpSchema, ChangeMessageSchema, bumped, movedTopics } from "../worker/src/models/changes.ts";
import { registry } from "../worker/src/services/index.ts";

test("a write raises each topic it changed once, and leaves the others", () => {
  assert.deepEqual(bumped({}, ["runs"]), { runs: 1 });
  assert.deepEqual(bumped({ runs: 4, inbox: 2 }, ["runs", "memory", "runs"]), { runs: 5, inbox: 2, memory: 1 });
});

test("a client reloads only the topics whose version moved since it last looked", () => {
  assert.deepEqual(movedTopics({}, {}), []);
  assert.deepEqual(movedTopics({ runs: 3, inbox: 1 }, { runs: 4, inbox: 1, briefs: 2 }), ["runs", "briefs"]);
  // A feed that started over (a fresh copy) still counts as moved.
  assert.deepEqual(movedTopics({ runs: 9 }, { runs: 1 }), ["runs"]);
});

test("the feed takes only known topics, and its messages carry only versions", () => {
  assert.equal(BumpSchema.safeParse({ topics: ["runs", "inbox"] }).success, true);
  assert.equal(BumpSchema.safeParse({ topics: [] }).success, false);
  assert.equal(BumpSchema.safeParse({ topics: ["secrets"] }).success, false);
  assert.equal(ChangeMessageSchema.safeParse({ versions: { runs: 2 } }).success, true);
  assert.equal(ChangeMessageSchema.safeParse({ versions: { runs: -1 } }).success, false);
});

test("the writes clients show say so: runs, the inbox, briefs, memory and departments", () => {
  const changes = (id: string) => registry.get(id)?.changes ?? [];
  assert.ok(changes("mirror.reportRun").includes("runs"));
  assert.ok(changes("mirror.decideRun").includes("runs"));
  assert.ok(changes("mirror.answerRunForOwner").includes("runs"));
  assert.ok(changes("mirror.propose").includes("inbox"));
  assert.ok(changes("mirror.decideInbox").includes("inbox"));
  assert.ok(changes("mirror.publishBrief").includes("briefs"));
  // More or less on a brief writes or reinforces an interest memory.
  assert.ok(changes("mirror.reactToBrief").includes("memory"));
  assert.ok(changes("mirror.remember").includes("memory"));
  assert.ok(changes("mirror.saveAgent").includes("agents"));
  assert.ok(changes("mirror.setIntegrationHidden").includes("integrations"));
  // A turn uploaded on every prompt changes nothing a client shows, so it wakes no one.
  assert.deepEqual(changes("mirror.recordEvents"), []);
});
