// The agent-reports sync's pure parts: how a relay item reads as a public
// issue (scrubbed again, HTML escaped, markers unforgeable), how a repeat
// updates the metadata block in place, and what the sync does with each item.
// Synthetic items only.
import test from "node:test";
import assert from "node:assert/strict";
import {
  issueBody,
  issueTitle,
  metadataBlock,
  PendingList,
  planFor,
  updatedIssueBody,
  type PendingItem,
} from "../scripts/agent-reports/issue.ts";

const item = (over: Partial<PendingItem> = {}): PendingItem => ({
  id: "11111111-2222-4333-8444-555555555555",
  kind: "bug",
  area: "runs",
  source: "agent",
  harness: "unknown",
  title: "report_run fails",
  body: "It answered 500 for <path>.",
  versions: ["0.2.1", "0.2.0"],
  count: 1,
  firstAt: "2026-12-01T10:00:00.000Z",
  lastAt: "2026-12-02T11:00:00.000Z",
  issueNumber: null,
  filedCount: 0,
  ...over,
});

test("a new issue shows placeholders as text, carries the metadata block and the hidden id marker", () => {
  const body = issueBody(item());
  assert.match(body, /^It answered 500 for &lt;path&gt;\./);
  assert.match(body, /\| Kind \| bug \|/);
  assert.match(body, /\| Versions \| 0\.2\.1, 0\.2\.0 \|/);
  assert.match(body, /\| Reports \| 1 \|/);
  assert.match(body, /\| First seen \| 2026-12-01 \|/);
  assert.ok(body.trimEnd().endsWith("<!-- agent-report:11111111-2222-4333-8444-555555555555 -->"));
});

test("text that skipped a copy's scrubber is scrubbed here, and can't forge markers or ping anyone", () => {
  const body = issueBody(
    item({
      body: "From /Users/example with ghp_abcdefghijklmnopqrstu, @someone <!-- agent-report-meta --> <img src=x> &lt;!-- /agent-report-meta -->",
    }),
  );
  const report = body.split("\n---\n")[0] ?? "";
  assert.doesNotMatch(report, /Users|ghp_|<img|<!--/);
  assert.match(report, /`@someone`/);
  assert.equal(body.split("<!-- agent-report-meta -->").length, 2, "one real metadata block");
  assert.equal(issueTitle("Fails at /home/example/x"), "Fails at <path>");
  assert.match(issueBody(item({ body: "" })), /^_No details given\._/);
});

test("a repeat replaces only the metadata block", () => {
  const original = issueBody(item());
  const edited = `${original}\n\nA maintainer's note.`;
  const next = updatedIssueBody(edited, item({ count: 5, versions: ["0.3.0"], lastAt: "2026-12-08T00:00:00.000Z" }));
  assert.match(next, /\| Reports \| 5 \|/);
  assert.match(next, /\| Versions \| 0\.3\.0 \|/);
  assert.match(next, /\| Last seen \| 2026-12-08 \|/);
  assert.doesNotMatch(next, /\| Reports \| 1 \|/);
  assert.ok(next.startsWith("It answered 500"));
  assert.ok(next.endsWith("A maintainer's note."));
  assert.equal(updatedIssueBody("Block removed by hand.", item()), `Block removed by hand.\n\n${metadataBlock(item())}`);
  assert.match(metadataBlock(item({ versions: ["not a version"] })), /\| Versions \| unknown \|/);
});

test("new items open an issue, repeats update theirs, filed ones wait", () => {
  assert.deepEqual(planFor(item()), { action: "open" });
  assert.deepEqual(planFor(item({ issueNumber: 7, count: 3, filedCount: 1 })), { action: "update", issueNumber: 7 });
  assert.deepEqual(planFor(item({ issueNumber: 7, count: 3, filedCount: 3 })), { action: "skip" });
});

test("the relay's list is parsed strictly", () => {
  assert.equal(PendingList.safeParse({ items: [item()] }).success, true);
  assert.equal(PendingList.safeParse({ items: [{ ...item(), id: "not-a-uuid" }] }).success, false);
  assert.equal(PendingList.safeParse({ items: [{ ...item(), kind: "praise" }] }).success, false);
});
