import test from "node:test";
import assert from "node:assert/strict";
import { mergeIntegrations, type IntegrationRow } from "../worker/src/models/integrations.ts";

const row = (over: Partial<IntegrationRow>): IntegrationRow => ({
  machine: "laptop",
  source: "claude-code",
  app: "gmail",
  name: "Gmail",
  kind: "mcp",
  status: "ok",
  lastUsedAt: null,
  reportedAt: "2026-12-01T09:00:00.000Z",
  ...over,
});

test("merge: one entry per app, the best status wins, machines, sources and times are combined", () => {
  const merged = mergeIntegrations([
    row({ status: "needs-auth", machine: "desktop", lastUsedAt: "2026-12-01T08:00:00.000Z" }),
    row({ lastUsedAt: "2026-11-30T08:00:00.000Z", reportedAt: "2026-12-02T09:00:00.000Z" }),
    row({ app: "x", name: "X", kind: "custom", source: "t3code" }),
    row({ app: "example-notes", name: "Example Notes", status: "failed" }),
  ]);
  assert.deepEqual(
    merged.map((i) => [i.app, i.status, i.machines, i.sources, i.lastUsedAt, i.reportedAt]),
    [
      ["example-notes", "failed", ["laptop"], ["claude-code"], null, "2026-12-01T09:00:00.000Z"],
      ["gmail", "ok", ["desktop", "laptop"], ["claude-code"], "2026-12-01T08:00:00.000Z", "2026-12-02T09:00:00.000Z"],
      ["x", "ok", ["laptop"], ["t3code"], null, "2026-12-01T09:00:00.000Z"],
    ],
  );
});
