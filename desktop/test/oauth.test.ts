import assert from "node:assert/strict";
import test from "node:test";
import { signIn, webEndpoint } from "../src/main/oauth.ts";

test("sign-in only follows web addresses from server metadata", () => {
  assert.equal(webEndpoint("https://auth.example/authorize").host, "auth.example");
  assert.equal(webEndpoint("http://localhost:8787/authorize").port, "8787");
  assert.equal(webEndpoint("http://127.0.0.1:9000/token").hostname, "127.0.0.1");
  for (const bad of [
    "http://auth.example/authorize",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "someapp://open",
    "ftp://auth.example/x",
  ])
    assert.throws(() => webEndpoint(bad), /web address/, bad);
});

test("a browser that won't open stops sign-in at once with its message, instead of waiting for the timeout", async () => {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/.well-known/oauth-protected-resource/v1"))
      return json({ resource: "https://bo.example/v1", authorization_servers: ["https://bo.example"] });
    if (url.endsWith("/.well-known/oauth-authorization-server"))
      return json({
        authorization_endpoint: "https://bo.example/authorize",
        token_endpoint: "https://bo.example/oauth/token",
        registration_endpoint: "https://bo.example/oauth/register",
      });
    if (url.endsWith("/oauth/register")) return json({ client_id: "c1" }, 201);
    return json({}, 404);
  };
  const started = Date.now();
  await assert.rejects(
    signIn({
      resource: "https://bo.example/v1",
      scopes: ["mirror:read"],
      clientName: "test",
      fetchImpl,
      timeoutMs: 60_000,
      openBrowser: async () => {
        throw new Error("Couldn't open your browser for sign-in. Try again.");
      },
    }),
    /Couldn't open your browser/,
  );
  assert.ok(Date.now() - started < 5_000);
});
