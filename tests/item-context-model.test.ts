// The item-context model: pull request links found in what agents wrote. Synthetic text only.
import test from "node:test";
import assert from "node:assert/strict";
import {
  canonicalPullRequest,
  MAX_PULL_REQUESTS,
  memoryChange,
  namesPullRequest,
  pullRequestUrls,
} from "../worker/src/models/item-context.ts";

test("canonicalPullRequest keeps only GitHub pull request links, in one form", () => {
  assert.equal(canonicalPullRequest("https://github.com/acme/app/pull/12"), "https://github.com/acme/app/pull/12");
  assert.equal(canonicalPullRequest(" https://github.com/acme/app/pull/12/files?x=1#y "), "https://github.com/acme/app/pull/12");
  assert.equal(canonicalPullRequest("https://github.com/acme/app/issues/12"), null);
  assert.equal(canonicalPullRequest("http://github.com/acme/app/pull/12"), null);
  assert.equal(canonicalPullRequest("https://github.com.evil.example/acme/app/pull/12"), null);
  assert.equal(canonicalPullRequest("https://github.com/acme/app/pull/12abc"), null);
});

test("pullRequestUrls finds each pull request once, in order, and caps the list", () => {
  assert.deepEqual(
    pullRequestUrls([
      "Opened https://github.com/acme/app/pull/3 and https://github.com/acme/app/pull/12/files.",
      "Again: https://github.com/acme/app/pull/3",
      "Not one: https://github.com/acme/app/issues/4",
    ]),
    ["https://github.com/acme/app/pull/3", "https://github.com/acme/app/pull/12"],
  );
  const many = Array.from({ length: MAX_PULL_REQUESTS + 5 }, (_, i) => `https://github.com/acme/app/pull/${i + 1}`).join(" ");
  assert.equal(pullRequestUrls([many]).length, MAX_PULL_REQUESTS);
});

test("namesPullRequest matches exactly, past any number of other links, ignoring owner and repository case", () => {
  const many = Array.from({ length: 30 }, (_, i) => `https://github.com/acme/app/pull/${i + 100}`).join(" ");
  assert.equal(namesPullRequest([many, "and https://github.com/Acme/App/pull/1"], "https://github.com/acme/app/pull/1"), true);
  assert.equal(namesPullRequest(["https://github.com/acme/app/pull/12"], "https://github.com/acme/app/pull/1"), false);
  assert.equal(namesPullRequest(["anything"], "not a link"), false);
});

test("memoryChange keeps a private memory's words out without reading as a removal", () => {
  const isPrivate = (ns: string) => ns === "self";
  const shown = { namespace: "research", body: "Primary sources first.", version: 2 };
  const secret = { namespace: "self", body: "Synthetic private words.", version: 2 };
  const pin = { kind: "pin" as const, memoryId: "m1", expectedVersion: 2 };
  assert.deepEqual(memoryChange(pin, shown, isPrivate), {
    memoryId: "m1",
    before: "Primary sources first.",
    after: "Primary sources first.",
    removes: false,
    hidden: false,
    stale: false,
  });
  assert.deepEqual(memoryChange(pin, secret, isPrivate), {
    memoryId: "m1",
    before: null,
    after: null,
    removes: false,
    hidden: true,
    stale: false,
  });
  assert.deepEqual(memoryChange({ ...pin, kind: "update", proposedBody: "New words." }, secret, isPrivate), {
    memoryId: "m1",
    before: null,
    after: null,
    removes: false,
    hidden: true,
    stale: false,
  });
  assert.deepEqual(memoryChange({ ...pin, kind: "forget" }, secret, isPrivate), {
    memoryId: "m1",
    before: null,
    after: null,
    removes: true,
    hidden: true,
    stale: false,
  });
  assert.deepEqual(memoryChange({ ...pin, kind: "forget" }, shown, isPrivate), {
    memoryId: "m1",
    before: "Primary sources first.",
    after: null,
    removes: true,
    hidden: false,
    stale: false,
  });
  assert.deepEqual(memoryChange(pin, null, isPrivate), {
    memoryId: "m1",
    before: null,
    after: null,
    removes: false,
    hidden: false,
    stale: true,
  });
  assert.equal(memoryChange(pin, { ...shown, version: 3 }, isPrivate).stale, true);
});
