// Owner-key, login and connector OAuth endpoints are rate limited per visitor
// IP when the optional bindings are configured (Cloudflare's rate limiter,
// simulated here by Miniflare).
import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { readJson, ApiError } from "../support/json.ts";
import { origin, startWorker } from "../support/worker-harness.ts";

const OAuthError = z.object({ error: z.string() });

test("owner-key guesses share one budget across the login form and the owner endpoints", async () => {
  const w = await startWorker({}, { ratelimits: { AUTH_RATE_LIMITER: { namespace_id: "1001", simple: { limit: 3, period: 60 } } } });
  try {
    const ip = { "cf-connecting-ip": "203.0.113.7" };
    const guess = (i: number) =>
      i % 2
        ? w.request("/v1/owner/kit-token", {
            method: "POST",
            headers: { ...ip, authorization: `Owner ${"x".repeat(40)}${i}`, "content-type": "application/json" },
            body: JSON.stringify({ label: "guess" }),
          })
        : w.request("/login", {
            method: "POST",
            headers: { ...ip, origin, "content-type": "application/x-www-form-urlencoded" },
            body: `key=${"y".repeat(40)}${i}`,
          });
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await guess(i)).status);
    assert.deepEqual(statuses, [401, 401, 401]);
    const limited = await guess(3);
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("retry-after"), "60");
    assert.equal((await readJson(limited, ApiError)).error.code, "rate_limited");
    assert.equal((await guess(4)).status, 429, "the login form shares the budget");
    // Even the right key waits out the minute from this address; another visitor isn't affected.
    assert.equal(
      (
        await w.request("/login", {
          method: "POST",
          headers: { ...ip, origin, "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ key: w.ownerKey }).toString(),
        })
      ).status,
      429,
    );
    assert.equal(
      (await w.request("/v1/owner/login-link", { method: "POST", headers: { "cf-connecting-ip": "203.0.113.8", ...w.ownerHeaders() } }))
        .status,
      200,
    );
    // Ordinary reads don't use this budget.
    for (let i = 0; i < 5; i++) assert.equal((await w.request("/v1/mirror/inbox", { headers: ip })).status, 401);
  } finally {
    await w.dispose();
  }
});

test("private API and MCP share a budget before credential lookups", async () => {
  const w = await startWorker({}, { ratelimits: { PRIVATE_RATE_LIMITER: { namespace_id: "1003", simple: { limit: 2, period: 60 } } } });
  try {
    const headers = { "cf-connecting-ip": "203.0.113.12", cookie: `ae_session=${"0".repeat(64)}` };
    assert.equal((await w.request("/v1/mirror/inbox", { headers })).status, 401);
    assert.equal((await w.request("/v1/mirror/runs", { headers })).status, 401);
    assert.equal((await w.request("/mcp", { headers })).status, 429);
    assert.equal((await w.request("/%761/mirror/inbox?fresh=1", { headers })).status, 429);
    assert.equal((await w.request("/v1/health", { headers })).status, 200, "health is never limited");
    assert.equal((await w.request("/v1/mirror/inbox", { headers: { "cf-connecting-ip": "203.0.113.13" } })).status, 401);
  } finally {
    await w.dispose();
  }
});

test("a rate-limited token request gets an OAuth-shaped error", async () => {
  const w = await startWorker({}, { ratelimits: { AUTH_RATE_LIMITER: { namespace_id: "1001", simple: { limit: 1, period: 60 } } } });
  try {
    const request = () =>
      w.request("/oauth/token", {
        method: "POST",
        headers: { "cf-connecting-ip": "203.0.113.9", "Content-Type": "application/x-www-form-urlencoded" },
        body: "grant_type=refresh_token&refresh_token=a:b:c&client_id=synthetic",
      });
    assert.notEqual((await request()).status, 429);
    const limited = await request();
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("retry-after"), "60");
    assert.equal((await readJson(limited, OAuthError)).error, "temporarily_unavailable");
  } finally {
    await w.dispose();
  }
});
