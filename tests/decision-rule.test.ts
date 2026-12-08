// The decision rule, said one way everywhere: the owner decides; their own assistant may apply the owner's inbox
// decisions with decide_inbox, and send the owner's answer to a run with answer_run, only on the owner's explicit
// instruction, where the owner turned it on; departments, routines and subagents never decide or answer. The older
// absolute wording ("no MCP tool can decide", "runs are answered only by the owner", "point them to their approval
// page") contradicts that, so it fails here wherever it comes back; and every rule that names decide_inbox names
// answer_run too. Also the pure rules behind it: when two proposals
// are about the same thing, and how a deploy reads the owner's choice. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pendingMatch, proposalTarget } from "../worker/src/models/approval.ts";
import { agentDecisionsOn } from "../worker/src/env.ts";
import { agentDecisionsChoice, agentDecisionsOnIn, fillConfig } from "../scripts/setup/wrangler-config.ts";

/** Wording that says no assistant or MCP tool may ever decide, or that runs and inbox items are approved only on the page. */
const RETIRED = [
  /only the owner approves/i,
  /never try to decide for them/i,
  /never decide inbox items or answer runs for them/i,
  /assistants can't decide inbox items/i,
  /no kit token, connector token, owner key or MCP tool can do it/i,
  /(token, key or MCP path|MCP path) that can decide/i,
  /only the approval-page session (decides|may decide)/i,
  /Deciding is `session` only\.\s*\|/,
  /runs are answered only/i,
  /answered only by the owner/i,
  /answered only on (the|your|their) approval page/i,
  /point (them|the owner) to (their|your|the) approval page/i,
  /go to (your|their) approval page/i,
  /never answers runs/i,
  /never for runs/i,
  /Runs are never answered with it/i,
];

/** The rules and docs that state the decision rule: each names both tools, so neither can be described without the other. */
const RULE_FILES = [
  "AGENTS.md",
  "CONTRIBUTING.md",
  "README.md",
  "SECURITY.md",
  ".cursor/BUGBOT.md",
  ".claude/agents/pr-reviewer.md",
  ".claude/skills/backend-coding/SKILL.md",
  ".github/PULL_REQUEST_TEMPLATE.md",
  "docs/api.md",
  "docs/mirror.md",
  "kit/lib/persona.ts",
  "kit/persona/employee-0.md",
  "kit/routines/morning-brief.md",
  "llms.txt",
  "worker/src/views/llms-txt.ts",
  "worker/src/controllers/mcp.ts",
  "worker/src/models/memory-changes.ts",
];

const TEXT = /\.(ts|tsx|md|mdc|txt|json|jsonc|yml|yaml)$/;
const THIS_FILE = "tests/decision-rule.test.ts";

test("no file states the retired absolute decision rule", () => {
  const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" })
    .split("\n")
    .filter((file) => TEXT.test(file) && file !== THIS_FILE && !file.includes("node_modules/") && !file.startsWith("worker/migrations/"));
  const hits: string[] = [];
  for (const file of files) {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const pattern of RETIRED) if (pattern.test(text)) hits.push(`${file}: ${pattern}`);
  }
  assert.deepEqual(
    hits,
    [],
    "say instead: the owner decides; decide_inbox and answer_run only on their explicit instruction, where they turned it on",
  );
});

test("every rule that names decide_inbox names answer_run too", () => {
  const missing = RULE_FILES.filter((file) => {
    const text = readFileSync(file, "utf8");
    return !text.includes("decide_inbox") || !text.includes("answer_run");
  });
  assert.deepEqual(missing, [], "these state the decision rule without both tools");
});

const item = (
  kind: "memory" | "pin" | "update" | "forget" | "agent" | "recommendation",
  namespace: string,
  payload: Record<string, unknown>,
) => ({
  kind,
  namespace,
  payload,
});

test("a proposal's target: the memory it changes, the department it defines, or the words it adds", () => {
  assert.equal(proposalTarget(item("forget", "cto", { memoryId: "m1", expectedVersion: 2 })), "forget:m1");
  assert.equal(proposalTarget(item("update", "cto", { memoryId: "m1", expectedVersion: 2, body: "x" })), "update:m1");
  assert.equal(proposalTarget(item("agent", "writing", { name: "writing" })), "agent:writing");
  assert.equal(
    proposalTarget(item("memory", "global", { type: "rule", body: "  Keep  it SHORT. " })),
    proposalTarget(item("memory", "global", { type: "rule", body: "keep it short" })),
  );
  assert.notEqual(
    proposalTarget(item("memory", "global", { type: "rule", body: "keep it short" })),
    proposalTarget(item("memory", "self", { type: "rule", body: "keep it short" })),
  );
});

test("pendingMatch merges the same change, refuses another change to the same thing, and ignores the rest", () => {
  const waiting = [
    { id: "a", ...item("forget", "cto", { memoryId: "m1", expectedVersion: 2, body: "old words" }) },
    { id: "b", ...item("update", "cto", { memoryId: "m2", expectedVersion: 1, body: "New words." }) },
    { id: "c", ...item("memory", "global", { type: "rule", body: "Keep replies short." }) },
  ];
  // A forget filed again, read at another version, quoting the same words: the same change. Other words: a clash.
  assert.equal(pendingMatch(waiting, item("forget", "cto", { memoryId: "m1", expectedVersion: 3, body: "old words" }))?.item.id, "a");
  assert.equal(pendingMatch(waiting, item("forget", "cto", { memoryId: "m1", expectedVersion: 3, body: "old words" }))?.kind, "same");
  assert.equal(pendingMatch(waiting, item("forget", "cto", { memoryId: "m1", expectedVersion: 3, body: "Old words" }))?.kind, "clash");
  assert.equal(pendingMatch(waiting, item("forget", "cto", { memoryId: "m1", expectedVersion: 3 }))?.kind, "clash");
  // The same update, spaced differently: the same change. Different words: a clash with the one that waits.
  assert.equal(pendingMatch(waiting, item("update", "cto", { memoryId: "m2", expectedVersion: 1, body: "new  words" }))?.kind, "same");
  const clash = pendingMatch(waiting, item("update", "cto", { memoryId: "m2", expectedVersion: 1, body: "Other words." }));
  assert.equal(clash?.kind, "clash");
  assert.equal(clash?.item.id, "b");
  // The same words as a pinned rule are another change to the same words.
  assert.equal(pendingMatch(waiting, item("memory", "global", { type: "rule", body: "keep replies short" }))?.kind, "same");
  assert.equal(pendingMatch(waiting, item("memory", "global", { type: "rule", body: "Keep replies short.", pinned: true }))?.kind, "clash");
  // Another kind for the same memory, or another memory, is nothing waiting.
  assert.equal(pendingMatch(waiting, item("pin", "cto", { memoryId: "m1", pinned: true, expectedVersion: 2 })), null);
  assert.equal(pendingMatch(waiting, item("forget", "cto", { memoryId: "m9", expectedVersion: 1 })), null);
});

test("decide_inbox is off unless the owner said on, and a deploy keeps the owner's last choice", () => {
  assert.equal(agentDecisionsOn(undefined), false);
  assert.equal(agentDecisionsOn(""), false);
  assert.equal(agentDecisionsOn("off"), false);
  assert.equal(agentDecisionsOn(" ON "), true);

  const ids = { databaseId: "00000000-0000-0000-0000-000000000001", kvId: "kv" };
  const template = {
    d1_databases: [{ binding: "DB", database_name: "agent-economy", database_id: "0" }],
    kv_namespaces: [{ binding: "OAUTH_KV", id: "0" }],
    vars: {},
  };
  const off = fillConfig(template, ids);
  const on = fillConfig(template, ids, "on", "on");
  assert.equal(agentDecisionsOnIn(off), false);
  assert.equal(agentDecisionsOnIn(on), true);
  assert.equal(agentDecisionsChoice({}, undefined), "off");
  assert.equal(agentDecisionsChoice({}, on), "on");
  assert.equal(agentDecisionsChoice({}, off), "off");
  assert.equal(agentDecisionsChoice({ AGENT_ECONOMY_AGENT_DECISIONS: "on" }, off), "on");
  assert.equal(agentDecisionsChoice({ AGENT_ECONOMY_AGENT_DECISIONS: "off" }, on), "off");
  assert.equal(agentDecisionsChoice({ CI: "1" }, undefined), "off");
});
