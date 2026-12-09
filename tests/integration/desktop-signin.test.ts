// The desktop app's browser sign-in against the real Worker: it discovers the
// authorization server from the REST resource's metadata, registers itself,
// sends the owner to the consent page with PKCE, catches the redirect on a
// one-time loopback port and exchanges the code. The token it keeps reads the
// queue and, with write access, hides or restores an integration in one call;
// it never decides or answers. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { signIn } from "../../desktop/src/main/oauth.ts";
import { base, fetchFromWorker, origin, setCookies, startWorker } from "../support/worker-harness.ts";
import { required } from "../support/json.ts";

test("desktop sign-in: a read-only token from the owner's consent, which can read the queue and never decide", async (t) => {
  const w = await startWorker();
  t.after(() => w.dispose());
  const cookie = await w.ownerCookie();
  const workerFetch = fetchFromWorker(w);
  let consentShown = "";

  // Stands in for the owner's browser: open the consent page, approve, follow the redirect to the app.
  const browser = async (url: string) => {
    const page = await w.request(url, { headers: { cookie } });
    const html = await page.text();
    consentShown = html;
    const handle = required(/name="handle" value="([^"]+)"/.exec(html))[1];
    const body = new URLSearchParams({ handle, decision: "approve", scope: "mirror:read" });
    const approved = await w.request("/authorize", {
      method: "POST",
      headers: { cookie: [cookie, ...setCookies(page)].join("; "), origin, "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    const back = required(approved.headers.get("location"));
    assert.match(back, /^http:\/\/127\.0\.0\.1:\d+\/callback\?/);
    const landing = await fetch(back);
    assert.match(await landing.text(), /Connected/);
  };

  const grant = await signIn({
    resource: `${base}/v1`,
    scopes: ["mirror:read"],
    clientName: "Life Journey (test)",
    openBrowser: browser,
    fetchImpl: workerFetch,
  });
  assert.match(consentShown, /Life Journey \(test\)/);
  assert.equal(grant.resource, `${base}/v1`);
  assert.deepEqual(grant.scopes, ["mirror:read"]);
  assert.ok(grant.expiresAt && grant.expiresAt > Date.now());

  const auth = { authorization: `Bearer ${grant.accessToken}`, "content-type": "application/json" };
  for (const path of [
    "/v1/mirror/runs?openDecisions=true",
    "/v1/mirror/inbox?status=pending",
    "/v1/mirror/due",
    "/v1/mirror/briefs?kind=queue",
    "/v1/mirror/standup?days=7&tz=America/Los_Angeles",
  ])
    assert.equal((await w.request(path, { headers: auth })).status, 200, path);

  const write = await w.request("/v1/mirror/runs", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ agent: "cto", status: "running", job: "x" }),
  });
  assert.equal(write.status, 403, "a read-only token can't file runs");
  const decide = await w.request("/v1/mirror/inbox/any/decision", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ decision: "approve" }),
  });
  assert.ok([401, 403].includes(decide.status), `deciding is session-only (got ${decide.status})`);
});

test("desktop sign-in: the app's read and write token hides and restores an integration, and still never decides or answers", async (t) => {
  const w = await startWorker();
  t.after(() => w.dispose());
  const cookie = await w.ownerCookie();
  const browser = async (url: string) => {
    const page = await w.request(url, { headers: { cookie } });
    const handle = required(/name="handle" value="([^"]+)"/.exec(await page.text()))[1];
    const body = new URLSearchParams([
      ["handle", handle],
      ["decision", "approve"],
      ["scope", "mirror:read"],
      ["scope", "mirror:write"],
    ]);
    const approved = await w.request("/authorize", {
      method: "POST",
      headers: { cookie: [cookie, ...setCookies(page)].join("; "), origin, "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    await fetch(required(approved.headers.get("location")));
  };
  const grant = await signIn({
    resource: `${base}/v1`,
    scopes: ["mirror:read", "mirror:write"],
    clientName: "Life Journey (test)",
    openBrowser: browser,
    fetchImpl: fetchFromWorker(w),
  });
  assert.deepEqual([...grant.scopes].sort(), ["mirror:read", "mirror:write"]);
  const auth = { authorization: `Bearer ${grant.accessToken}`, "content-type": "application/json" };
  const hide = (hidden: boolean) =>
    w.request("/v1/mirror/integrations/example-notes/hidden", { method: "POST", headers: auth, body: JSON.stringify({ hidden }) });
  assert.equal((await hide(true)).status, 200, "one call hides it, no approval-page sign-in");
  assert.equal((await hide(false)).status, 200, "and one call restores it");

  const decide = await w.request("/v1/mirror/inbox/any/decision", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ decision: "approve" }),
  });
  assert.ok([401, 403].includes(decide.status), `deciding stays session-only (got ${decide.status})`);
  const answer = await w.request("/v1/mirror/runs/any/decision", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ answer: "yes", updatedAt: new Date().toISOString() }),
  });
  assert.ok([401, 403].includes(answer.status), `answering stays session-only (got ${answer.status})`);
});

test("desktop sign-in: declining on the consent page ends the sign-in with a plain message", async (t) => {
  const w = await startWorker();
  t.after(() => w.dispose());
  const cookie = await w.ownerCookie();
  const browser = async (url: string) => {
    const page = await w.request(url, { headers: { cookie } });
    const handle = required(/name="handle" value="([^"]+)"/.exec(await page.text()))[1];
    const denied = await w.request("/authorize", {
      method: "POST",
      headers: { cookie: [cookie, ...setCookies(page)].join("; "), origin, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ handle, decision: "deny" }),
    });
    await fetch(required(denied.headers.get("location")));
  };
  await assert.rejects(
    signIn({
      resource: `${base}/v1`,
      scopes: ["mirror:read"],
      clientName: "Life Journey (test)",
      openBrowser: browser,
      fetchImpl: fetchFromWorker(w),
    }),
    /declined/,
  );
});
