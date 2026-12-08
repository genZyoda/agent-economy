// The owner-key page an agent-run setup opens in the person's browser: served
// on 127.0.0.1 at an unguessable path, it shows a new key until the person says
// they saved it, or takes their key when joining. Driven here over real HTTP.
import test from "node:test";
import assert from "node:assert/strict";
import { KeyPageStopped, browserKeyPage } from "../../scripts/setup/key-page.ts";

const KEY = "synthetic-owner-key-000000000000000000000000";

/** A stand-in browser: remembers the address it was asked to open. */
function browser() {
  const opened: string[] = [];
  return { opened, open: async (url: string) => (opened.push(url), true) };
}

async function waitFor(opened: readonly string[]) {
  for (let i = 0; i < 100 && !opened.length; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  const [url] = opened;
  assert.ok(url, "the page was opened");
  return new URL(url);
}

test("show: the key is on the page only at its secret path, a cross-site post is refused, and 'I saved it' finishes", async () => {
  const b = browser();
  const shown = browserKeyPage({ open: b.open, timeoutMs: 10_000 }).show(KEY);
  const url = await waitFor(b.opened);
  assert.equal(url.hostname, "127.0.0.1");
  assert.ok(url.pathname.length > 30, "an unguessable path");

  const page = await fetch(url);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy") ?? "", /default-src 'none'/);
  assert.equal(page.headers.get("cache-control"), "no-store");
  assert.match(await page.text(), new RegExp(KEY));

  const guessed = await fetch(new URL("/guess", url));
  assert.equal(guessed.status, 404);
  assert.doesNotMatch(await guessed.text(), new RegExp(KEY));

  const crossSite = await fetch(`${url}/saved`, { method: "POST", headers: { origin: "https://evil.example" }, body: "" });
  assert.equal(crossSite.status, 403);

  const saved = await fetch(`${url}/saved`, { method: "POST", headers: { origin: url.origin }, body: "" });
  assert.equal(saved.status, 200);
  await shown;
  await assert.rejects(fetch(url), "the page is gone once the person finished");
});

test("ask: the key the person enters comes back to setup; an empty one asks again", async () => {
  const b = browser();
  const asked = browserKeyPage({ open: b.open, timeoutMs: 10_000 }).ask();
  const url = await waitFor(b.opened);
  const post = (body: string) =>
    fetch(`${url}/key`, { method: "POST", headers: { origin: url.origin, "content-type": "application/x-www-form-urlencoded" }, body });
  const empty = await post("key=");
  assert.match(await empty.text(), /Enter your owner key/);
  const done = await post(`key=${encodeURIComponent(` ${KEY} `)}`);
  assert.equal(done.status, 200);
  assert.doesNotMatch(await done.text(), new RegExp(KEY), "the key isn't echoed back");
  assert.equal(await asked, KEY);
});

test("no browser, or no answer in time, stops with a reason setup can class", async () => {
  await assert.rejects(
    browserKeyPage({ open: async () => false, timeoutMs: 10_000 }).show(KEY),
    (error) => error instanceof KeyPageStopped && error.reason === "no-browser",
  );
  await assert.rejects(
    browserKeyPage({ open: async () => true, timeoutMs: 30 }).ask(),
    (error) => error instanceof KeyPageStopped && error.reason === "timeout",
  );
});
