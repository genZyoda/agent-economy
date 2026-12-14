// The change feed at GET /v1/changes: a reader's token or the owner's session
// opens a socket that sends the topic versions at once and again after every
// write, so clients reload only what changed instead of polling. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { addDepartments, base, fetchFromWorker, origin, startWorker, type TestWorker } from "../support/worker-harness.ts";
import { ChangeMessageSchema, type ChangeVersions } from "../../worker/src/models/changes.ts";

const json = (token: string) => ({ authorization: `Bearer ${token}`, "content-type": "application/json" });

/** Opens the feed's socket and collects what it sends. */
async function listen(w: TestWorker, headers: Record<string, string>) {
  const response = await w.request("/v1/changes", { headers: { ...headers, upgrade: "websocket" } });
  assert.equal(response.status, 101);
  const socket = response.webSocket;
  assert.ok(socket, "the answer carries the socket");
  const received: ChangeVersions[] = [];
  const waiters: (() => void)[] = [];
  socket.addEventListener("message", (event) => {
    received.push(ChangeMessageSchema.parse(JSON.parse(String(event.data))).versions);
    for (const wake of waiters.splice(0)) wake();
  });
  socket.accept();
  /** The next message's versions, once it has arrived. */
  const next = async (count: number) => {
    while (received.length < count) await new Promise<void>((resolve) => waiters.push(resolve));
    return received[count - 1];
  };
  return { socket, received, next };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

test("a reader's socket gets the versions at once, then each write's topics, and nothing for a turn uploaded", async (t) => {
  const w = await startWorker();
  t.after(() => w.dispose());
  const token = (await w.kitToken()).accessToken;
  await addDepartments(w.db, "research");
  const feed = await listen(w, json(token));
  // Minting the token was itself a write (connections).
  const first = await feed.next(1);
  assert.deepEqual(first, { connections: 1 });

  const filed = await w.request("/v1/mirror/runs", {
    method: "POST",
    headers: json(token),
    body: JSON.stringify({ agent: "research", status: "running", job: "sources", summary: "Synthetic." }),
  });
  assert.equal(filed.status, 200);
  assert.deepEqual(await feed.next(2), { ...first, runs: 1 });

  // A turn uploaded on every prompt shows nowhere a client looks, so it wakes no one.
  const events = await w.request("/v1/mirror/events", { method: "POST", headers: json(token), body: JSON.stringify({ events: [] }) });
  assert.ok(events.status < 500);
  await settle();
  assert.equal(feed.received.length, 2);

  // The same versions answer a plain GET, for a client catching up on launch or wake.
  const plain = await w.request("/v1/changes", { headers: json(token) });
  assert.equal(plain.status, 200);
  assert.deepEqual(ChangeMessageSchema.parse(await plain.json()).versions, { ...first, runs: 1 });
  feed.socket.close();
});

test("a write through MCP moves the feed too", async (t) => {
  const w = await startWorker();
  t.after(() => w.dispose());
  const token = (await w.kitToken()).accessToken;
  const feed = await listen(w, json(token));
  await feed.next(1);
  const transport = new StreamableHTTPClientTransport(new URL(base + "/mcp"), {
    fetch: (url, init) =>
      fetchFromWorker(w)(url, {
        ...init,
        headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: `Bearer ${token}` },
      }),
  });
  const client = new Client({ name: "change-feed-test", version: "1.0.0" });
  await client.connect(transport);
  t.after(() => client.close());
  const result = await client.callTool({ name: "remember", arguments: { namespace: "global", type: "fact", body: "A synthetic fact." } });
  assert.notEqual(result.isError, true, JSON.stringify(result));
  const versions = await feed.next(2);
  assert.equal(versions.memory, 1);
  feed.socket.close();
});

test("the owner page's session may listen; no credentials, the owner key or a foreign page may not", async (t) => {
  const w = await startWorker();
  t.after(() => w.dispose());
  const cookie = await w.ownerCookie();
  const session = await w.request("/v1/changes", { headers: { cookie, origin, upgrade: "websocket" } });
  assert.equal(session.status, 101);
  session.webSocket?.accept();
  session.webSocket?.close();

  assert.equal((await w.request("/v1/changes")).status, 401);
  assert.equal((await w.request("/v1/changes", { headers: { upgrade: "websocket" } })).status, 401);
  const ownerKey = await w.request("/v1/changes", { headers: { authorization: `Owner ${w.ownerKey}` } });
  assert.equal(ownerKey.status, 403);
  const foreign = await w.request("/v1/changes", { headers: { cookie, origin: "https://elsewhere.example", upgrade: "websocket" } });
  assert.equal(foreign.status, 403);
});

test("the keepalive is answered without a message of its own", async (t) => {
  const w = await startWorker();
  t.after(() => w.dispose());
  const token = (await w.kitToken()).accessToken;
  const response = await w.request("/v1/changes", { headers: { ...json(token), upgrade: "websocket" } });
  const socket = response.webSocket;
  assert.ok(socket);
  const texts: string[] = [];
  const pong = new Promise<void>((resolve) =>
    socket.addEventListener("message", (event) => {
      texts.push(String(event.data));
      if (event.data === "pong") resolve();
    }),
  );
  socket.accept();
  socket.send("ping");
  await pong;
  assert.equal(texts.length, 2, "the versions, then the pong");
  socket.close();
});
