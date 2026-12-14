// The owner key and session rules that don't need a running Worker: the
// header format, constant-time comparison, cookie flags on HTTPS, where a
// sign-in may return to, and the operation registry's credential rules.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { z } from "zod";
import { constantTimeEqual, matchesOwnerKey, ownerKeyFrom } from "../worker/src/auth/owner-key.ts";
import { bearerToken } from "../worker/src/auth/credentials.ts";
import { cookieName, setCookie } from "../worker/src/auth/session.ts";
import { safeReturnTo } from "../worker/src/controllers/pages.ts";
import { createRegistry, operationKit, ownerOnly, RegistryError } from "../worker/src/ops/core.ts";
import { KIT_TOKEN_PATTERN } from "../worker/src/oauth/verify.ts";
import { newKitToken } from "../worker/src/models/tokens.ts";

const env = (origin = "https://agents.example.com") => ({ ORIGIN: origin });

const withAuth = (value: string) => new Request("https://agents.example.com/v1/owner/seed", { headers: { authorization: value } });

test("the owner key header is parsed strictly and separately from bearer tokens", () => {
  const key = "A".repeat(43);
  assert.equal(ownerKeyFrom(withAuth(`Owner ${key}`)), key);
  assert.equal(ownerKeyFrom(withAuth(`owner   ${key}  `)), key);
  assert.equal(ownerKeyFrom(withAuth("Owner short")), null);
  assert.equal(ownerKeyFrom(withAuth(`Owner ${key} extra`)), null);
  assert.equal(ownerKeyFrom(withAuth(`Bearer ${key}`)), undefined);
  assert.equal(bearerToken(withAuth(`Owner ${key}`)), undefined);
  assert.equal(bearerToken(withAuth("Bearer aek_x y")), null);
  assert.equal(ownerKeyFrom(new Request("https://agents.example.com/")), undefined);
});

test("keys are compared in constant time against the stored hash", async () => {
  assert.equal(constantTimeEqual("abc", "abc"), true);
  assert.equal(constantTimeEqual("abc", "abd"), false);
  assert.equal(constantTimeEqual("abc", "abcd"), false);
  const key = "k".repeat(43);
  const hash = createHash("sha256").update(key).digest("hex");
  assert.equal(await matchesOwnerKey({ OWNER_KEY_HASH: hash }, key), true);
  assert.equal(await matchesOwnerKey({ OWNER_KEY_HASH: hash.toUpperCase() }, key), true);
  assert.equal(await matchesOwnerKey({ OWNER_KEY_HASH: hash }, "w".repeat(43)), false);
  assert.equal(await matchesOwnerKey({ OWNER_KEY_HASH: hash }, "short"), false);
  await assert.rejects(matchesOwnerKey({ OWNER_KEY_HASH: "" }, key), /not set up/);
  await assert.rejects(matchesOwnerKey({}, key), /not set up/);
  await assert.rejects(matchesOwnerKey({ OWNER_KEY_HASH: "not-hex" }, key), /not set up/);
});

test("HTTPS sessions use a __Host- cookie that is Secure, HttpOnly and SameSite", () => {
  const secure = setCookie(env(), "t", 60);
  assert.equal(cookieName(env()), "__Host-ae_session");
  for (const flag of [/^__Host-ae_session=t;/, /Path=\//, /HttpOnly/, /SameSite=Lax/, /Secure/]) assert.match(secure, flag);
  const local = setCookie(env("http://127.0.0.1:8787"), "t", 60);
  assert.match(local, /^ae_session=t;/);
  assert.doesNotMatch(local, /Secure/);
});

test("sign-in returns only to the approval page or an authorization in progress", () => {
  const e = env();
  assert.equal(safeReturnTo(e, "/authorize?client_id=x&state=y"), "/authorize?client_id=x&state=y");
  for (const bad of [
    null,
    "",
    "https://evil.example/authorize?x",
    "//evil.example/authorize?x",
    "/authorize/../x",
    "/elsewhere",
    "/authorize",
  ])
    assert.equal(safeReturnTo(e, bad), "/", String(bad));
  assert.equal(safeReturnTo(e, `/authorize?${"x".repeat(5000)}`), "/");
});

test("kit tokens have a recognisable shape", () => {
  for (let i = 0; i < 20; i++) assert.match(newKitToken(), KIT_TOKEN_PATTERN);
  assert.doesNotMatch("owner:grant:secret", KIT_TOKEN_PATTERN);
});

test("the registry keeps the owner key to owner endpoints, and owner permissions away from assistants", () => {
  const kit = operationKit<null>();
  const base = { description: "d", input: z.object({}), output: z.object({}), changes: [], execute: async () => ({}) };
  const define = (id: string, auth: Parameters<typeof ownerOnly>[0], http = true) =>
    kit.define({
      ...base,
      id,
      auth: ownerOnly(auth),
      ...(http ? { http: { method: "POST" as const, path: `/v1/${id.replace(".", "/")}` } } : {}),
    });
  const fails = (op: ReturnType<typeof define>) => assert.throws(() => createRegistry(kit, [op]), RegistryError, op.id);
  fails(define("t.keyAndSession", { permissions: ["owner:manage"], http: ["owner_key", "session"] }));
  fails(define("t.keyWithoutManage", { permissions: ["mirror:write"], http: ["owner_key"] }));
  fails(define("t.manageWithoutKey", { permissions: ["owner:manage"], http: ["session"] }));
  fails(define("t.manageForOauth", { permissions: ["owner:manage"], http: ["owner_key", "oauth"] }));
  fails(define("t.connectionsForOauth", { permissions: ["connections:read"], http: ["oauth"] }));
  // The desktop app's pass: only the listed operations, never an owner-only permission.
  fails(define("t.passElsewhere", { permissions: ["mirror:write"], http: ["session", "app_pass"] }));
  fails(define("mirror.decideInbox", { permissions: ["connections:read"], http: ["app_pass"] }));
  createRegistry(kit, [define("mirror.decideInbox", { permissions: ["mirror:write"], http: ["session", "app_pass"] })]);
  createRegistry(kit, [define("t.ok", { permissions: ["owner:manage"], http: ["owner_key"] })]);
  // An operation from another kit is refused, so nothing can be run without its own registry.
  const other = operationKit<null>().define({
    ...base,
    id: "t.foreign",
    auth: ownerOnly({ permissions: ["mirror:read"], http: ["session"] }),
    http: { method: "GET", path: "/v1/foreign" },
  });
  assert.throws(() => createRegistry(kit, [other]), RegistryError);
});

test("every write says which topics it changes, so clients reload on it; reads change none", () => {
  const kit = operationKit<null>();
  const base = { description: "d", input: z.object({}), output: z.object({}), execute: async () => ({}) };
  const http = (id: string) => ({ method: "POST" as const, path: `/v1/${id.replace(".", "/")}` });
  const write = ownerOnly({ permissions: ["mirror:write"], http: ["session"] });
  const fails = (op: ReturnType<typeof kit.define>) => assert.throws(() => createRegistry(kit, [op]), RegistryError, op.id);
  fails(kit.define({ ...base, id: "t.silentWrite", auth: write, http: http("t.silentWrite") }));
  fails(kit.define({ ...base, id: "t.twice", auth: write, http: http("t.twice"), changes: ["runs", "runs"] }));
  fails(
    kit.define({
      ...base,
      id: "t.readChanges",
      auth: ownerOnly({ permissions: ["mirror:read"], http: ["session"] }),
      http: { method: "GET", path: "/v1/t/readChanges" },
      changes: ["runs"],
    }),
  );
  createRegistry(kit, [kit.define({ ...base, id: "t.runs", auth: write, http: http("t.runs"), changes: ["runs", "inbox"] })]);
  createRegistry(kit, [kit.define({ ...base, id: "t.quiet", auth: write, http: http("t.quiet"), changes: [] })]);
});
