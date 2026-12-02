import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PLACEHOLDER_ORIGIN, llmsTxt } from "../worker/src/views/llms-txt.ts";

test("the repository's llms.txt is the served guide with a placeholder address", () => {
  assert.equal(readFileSync("llms.txt", "utf8"), llmsTxt(), "llms.txt is out of date: run npm run llms:txt");
});

test("the served guide uses the deployment's origin everywhere and stays generic", () => {
  const origin = "https://back-office.example.test";
  const text = llmsTxt(origin);
  assert.ok(!text.includes(PLACEHOLDER_ORIGIN));
  for (const path of ["/mcp", "/v1/openapi.json", "/v1/health"]) assert.ok(text.includes(`${origin}${path}`), path);
  for (const rule of ["never calls a model", "Only the owner approves", "npm run setup -- --join", "npm run deploy"])
    assert.ok(text.includes(rule), rule);
  assert.doesNotMatch(text, /aek_[A-Za-z0-9]|Owner [A-Za-z0-9_-]{20,}/, "no credential-shaped text");
});
