import assert from "node:assert/strict";
import test from "node:test";
import { webEndpoint } from "../src/main/oauth.ts";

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
