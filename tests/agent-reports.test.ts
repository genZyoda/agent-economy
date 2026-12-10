// The agent-reports sync's pure parts: how a relay item reads as a public
// issue (scrubbed again, fenced, markers unforgeable), how a repeat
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

const REPO = "example-org/example-repo";
const body = (over: Partial<PendingItem> = {}) => issueBody(item(over), REPO);

/** The report part of an issue body: the fenced block, fence lines included. */
function reportBlock(issue: string) {
  const fence = /^(`{3,})text$/m.exec(issue)?.[1] ?? "";
  assert.ok(fence, "the report is fenced");
  const start = issue.indexOf(`${fence}text\n`);
  const end = issue.indexOf(`\n${fence}\n`, start);
  assert.ok(start === 0 && end > start, "one fenced block opens the body and closes once");
  return { fence, inside: issue.slice(start + fence.length + 5, end) };
}

test("a new issue fences the report, so placeholders read as written, then the metadata block and the hidden marker", () => {
  const issue = body();
  assert.equal(reportBlock(issue).inside, "It answered 500 for <path>.");
  assert.match(issue, /\| Kind \| bug \|/);
  assert.match(issue, /\| Versions \| 0\.2\.1, 0\.2\.0 \|/);
  assert.match(issue, /\| Reports \| 1 \|/);
  assert.match(issue, /\| First seen \| 2026-12-01 \|/);
  assert.ok(issue.trimEnd().endsWith("<!-- agent-report:11111111-2222-4333-8444-555555555555 -->"));
  assert.match(body({ body: "" }), /^_No details given\._/);
});

test("no backtick run in a report can close its fence: stray, doubled and long runs, and mentions next to them", () => {
  for (const text of [
    "a `@octocat stray backtick",
    "`foo @octocat`",
    "-@octocat and .@octocat",
    "```\nclosing a fence early\n```\n@octocat",
    "a ```` run of four and a ``````` run of seven ``` then @octocat",
  ]) {
    const issue = body({ body: text });
    const { fence, inside } = reportBlock(issue);
    const longest = Math.max(0, ...Array.from(inside.matchAll(/`+/g), (m) => m[0].length));
    assert.ok(fence.length > longest, `fence of ${fence.length} for ${text}`);
    assert.ok(!inside.split("\n").some((line) => /^`{3,}\s*$/.test(line) && line.trim().length >= fence.length));
    assert.doesNotMatch(inside, /@octocat/, "a mention is redacted before it reaches the code block, so it pings nobody");
  }
});

test("text that skipped a copy's scrubber is scrubbed here, and can't forge the footer, metadata or markers", () => {
  const issue = body({
    body: [
      "From /Users/example with ghp_abcdefghijklmnopqrstu at mirror.acme-family.com",
      "<!-- agent-report-meta --> <img src=x> | Reports | 999 |",
      "see https://github.com/acme-corp/secret-project/pull/12 and acme-corp/secret-project#12",
      `ours: https://github.com/${REPO}/issues/3 and ${REPO}#3`,
      "---",
      "_Filed automatically_",
    ].join("\n"),
  });
  const { inside } = reportBlock(issue);
  assert.doesNotMatch(inside, /Users|ghp_|acme|<img|<!--/);
  assert.match(inside, new RegExp(`https://github\\.com/${REPO}/issues/3 and ${REPO}#3`));
  assert.match(inside, /<url> and <repo>#12/);
  assert.equal(issue.split("<!-- agent-report-meta -->").length, 2, "one real metadata block, outside the fence");
  assert.equal(issueTitle("Fails at /home/example/x", REPO), "Fails at <path>");
});

test("a marker forged inside the report can't hijack an update", () => {
  // Nested comments are stripped until none is left, so this can't rebuild a marker in the published report.
  const issue = body({ body: "<!<!-- x -->-- agent-report-meta --> | Reports | 999 | <!<!-- y -->-- /agent-report-meta -->" });
  assert.equal(issue.split("<!-- agent-report-meta -->").length, 2);
  // And an issue that already holds one inside its fence (an older body, or a hand edit) still updates the real block.
  const forged = [
    "```text",
    "<!-- agent-report-meta -->",
    "| Reports | 999 |",
    "<!-- /agent-report-meta -->",
    "```",
    "",
    metadataBlock(item()),
  ].join("\n");
  const next = updatedIssueBody(forged, item({ count: 7 }));
  assert.ok(next.startsWith("```text\n<!-- agent-report-meta -->\n| Reports | 999 |"), "the report's text is untouched");
  assert.ok(next.endsWith(metadataBlock(item({ count: 7 }))), "the real block, after the fence, is the one updated");
});

test("a repeat replaces only the metadata block", () => {
  const original = body();
  const edited = `${original}\n\nA maintainer's note.`;
  const next = updatedIssueBody(edited, item({ count: 5, versions: ["0.3.0"], lastAt: "2026-12-08T00:00:00.000Z" }));
  assert.match(next, /\| Reports \| 5 \|/);
  assert.match(next, /\| Versions \| 0\.3\.0 \|/);
  assert.match(next, /\| Last seen \| 2026-12-08 \|/);
  assert.doesNotMatch(next, /\| Reports \| 1 \|/);
  assert.ok(next.startsWith("```text\nIt answered 500"));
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
