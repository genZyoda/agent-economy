import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cacheReadShare,
  departmentFrom,
  groupByDepartment,
  listCost,
  markdownReport,
  parseTranscript,
  readTranscripts,
  refuseInsideWorkTree,
  totalsOf,
} from "../scripts/token-usage.ts";

// A synthetic transcript in Claude Code's shape: one line per content block, each repeating its message's usage.
const departments = new Set(["cto", "writing"]);
const call = (id: string, at: string, usage: Record<string, unknown>, model = "claude-opus-5-5") =>
  JSON.stringify({ type: "assistant", timestamp: at, message: { id, model, usage } });
const usage = (input: number, read: number, write: number, output: number, oneHour = 0) => ({
  input_tokens: input,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: write,
  cache_creation: { ephemeral_5m_input_tokens: write - oneHour, ephemeral_1h_input_tokens: oneHour },
  output_tokens: output,
});
const transcript = [
  JSON.stringify({ type: "custom-title", customTitle: "CTO · token-work · run 1234" }),
  JSON.stringify({ type: "user", message: { role: "user", content: "Do the thing." } }),
  call("m1", "2026-01-01T10:00:00.000Z", usage(2, 0, 20_000, 100, 20_000)),
  call("m1", "2026-01-01T10:00:00.000Z", usage(2, 0, 20_000, 100, 20_000)), // the same message's second block
  call("m2", "2026-01-01T10:01:00.000Z", usage(1, 20_000, 500, 50)),
  "not json",
  call("m3", "2026-01-01T10:20:00.000Z", usage(1, 0, 20_500, 10)), // after a 19-minute pause: the cache is re-written
  JSON.stringify({ type: "assistant", message: { id: "s", model: "<synthetic>", usage: usage(0, 0, 0, 0) } }),
].join("\n");

test("calls are counted once per message, with cache reads, writes and the first prompt", () => {
  const parsed = parseTranscript(transcript, { kind: "session", sessionId: "s1", departments });
  assert.equal(parsed.department, "cto");
  assert.equal(parsed.calls.length, 3);
  const totals = totalsOf(parsed);
  assert.equal(totals.input, 4);
  assert.equal(totals.cacheRead, 20_000);
  assert.equal(totals.cacheWrite1h, 20_000);
  assert.equal(totals.cacheWrite5m, 21_000);
  assert.equal(totals.output, 160);
  assert.equal(totals.firstPrompt, 20_002);
  assert.equal(totals.gapsOver5m, 1);
  assert.equal(totals.gapsOver1h, 0);
  assert.equal(totals.rewriteAfterGap, 20_500);
  assert.equal(Math.round(cacheReadShare(totals) * 100), 33);
});

test("departments come from a subagent's type, a thread title or a brief, and only known ones count", () => {
  assert.equal(departmentFrom("Writing · weekly-draft · run 9", departments), "writing");
  assert.equal(departmentFrom("[note]\n\nYou are the CTO department (back office).", departments), "cto");
  assert.equal(departmentFrom("Lunch · plans", departments), undefined);
  const sub = parseTranscript(call("a", "2026-01-01T00:00:00.000Z", usage(1, 0, 10, 1)), {
    kind: "subagent",
    sessionId: "s1",
    agentType: "mirror-writing",
    departments,
  });
  assert.equal(sub.department, "writing");
  assert.equal(sub.label, "mirror-writing");
});

test("a projects directory reads sessions and their subagents, grouped by department", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "token-usage-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const project = join(dir, "-tmp-project");
  mkdirSync(join(project, "s1", "subagents"), { recursive: true });
  writeFileSync(join(project, "s1.jsonl"), transcript);
  writeFileSync(join(project, "s1", "subagents", "agent-a.jsonl"), call("x", "2026-01-01T10:05:00.000Z", usage(3, 100, 0, 7)));
  writeFileSync(join(project, "s1", "subagents", "agent-a.meta.json"), JSON.stringify({ agentType: "Explore" }));
  const all = readTranscripts(dir, departments);
  assert.deepEqual(all.map((t) => `${t.kind}:${t.department ?? "-"}`).sort(), ["session:cto", "subagent:-"]);
  assert.deepEqual(
    groupByDepartment(all).map((g) => g.key),
    ["cto / session", "(none) / subagent"],
  );
  assert.match(markdownReport(all), /\| \*\*All\*\* \| 2 \| 4 \|/);
});

test("list prices: cache reads, 5-minute and 1-hour writes, and output, by model or alias", () => {
  const u = { input: 1_000_000, cacheRead: 1_000_000, cacheWrite5m: 1_000_000, cacheWrite1h: 1_000_000, output: 1_000_000 };
  assert.equal(listCost("claude-opus-5-5", u), 4 + 0.2 + 5 + 8 + 20);
  assert.equal(listCost("sonnet", u), 2 + 0.1 + 2.5 + 4 + 10);
  assert.equal(listCost("some-other-model", u), undefined);
});

test("personal usage reports are refused inside a Git working tree", (t) => {
  const root = mkdtempSync(join(tmpdir(), "ae-tokens-tree-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "repo", ".git"), { recursive: true });
  mkdirSync(join(root, "repo", "reports"));
  assert.throws(() => refuseInsideWorkTree(join(root, "repo", "reports", "tokens.md")), /inside a Git working tree/);
  assert.doesNotThrow(() => refuseInsideWorkTree(join(root, "tokens.md")));
});
