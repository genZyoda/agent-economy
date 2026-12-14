// The change feed on the app's side: which reads a push reloads, and how the
// one socket follows the back office (versions on open, catch-up after a drop,
// and giving up on an older back office or a refused sign-in). Synthetic only.
import test from "node:test";
import assert from "node:assert/strict";
import {
  BACK_OFFICE_PARTS,
  DUE_EVERY_MS,
  DUE_PLAN,
  FULL_PLAN,
  OUTSIDE_PLAN,
  catchUp,
  dueReadNeeded,
  tickAction,
  isFullPlan,
  mergePlans,
  planFor,
  reconnectDelay,
} from "../src/shared/changes.ts";
import { ChangeFeedClient, feedUrl, type FeedDeps, type FeedState, type SocketHandlers } from "../src/main/changes.ts";
import type { ChangeTopic } from "../src/shared/changes.ts";

test("a push reloads only the reads its topics feed; a write the app doesn't show reloads nothing", () => {
  assert.equal(planFor(["memory", "spend", "connections"]), null);
  const inbox = planFor(["inbox"]);
  assert.deepEqual([...(inbox?.backOffice ?? [])], ["inbox"]);
  assert.equal(inbox?.github, false);
  assert.equal(inbox?.planner, false);
  // Agents report a run when they open or merge a pull request: runs bring GitHub and the planner along.
  const runs = planFor(["runs"]);
  assert.deepEqual([...(runs?.backOffice ?? [])].sort(), ["decisions", "done", "due", "recent"]);
  assert.equal(runs?.github, true);
  assert.deepEqual([...(planFor(["agents"])?.backOffice ?? [])], ["due"]);
  const both = mergePlans(planFor(["briefs"]), planFor(["integrations"]));
  assert.deepEqual([...(both?.backOffice ?? [])].sort(), ["briefs", "integrations"]);
  assert.equal(isFullPlan(FULL_PLAN), true);
  assert.equal(isFullPlan({ ...FULL_PLAN, backOffice: new Set(BACK_OFFICE_PARTS.slice(1)) }), false);
});

test("after a reconnect the moved topics are reloaded; the first look sets the baseline", () => {
  assert.deepEqual(catchUp(undefined, { runs: 4 }), []);
  assert.deepEqual(catchUp({ runs: 4, inbox: 1 }, { runs: 6, inbox: 1 }), ["runs"]);
  assert.equal(reconnectDelay(0), 1000);
  assert.equal(reconnectDelay(3), 8000);
  assert.equal(reconnectDelay(40), 300_000);
});

test("the feed's address is the back office's REST resource plus /changes, as a socket", () => {
  assert.equal(feedUrl("https://office.example.com/v1"), "wss://office.example.com/v1/changes");
  assert.equal(feedUrl("http://127.0.0.1:8787/v1/"), "ws://127.0.0.1:8787/v1/changes");
});

/** A back office stand-in: each connect gets a socket the test drives. */
function fakeOffice(probeStatus = 200) {
  const sockets: { on: SocketHandlers; sent: string[]; closed: boolean; token: string }[] = [];
  const probes: string[] = [];
  const deps: FeedDeps = {
    connect: (url, token, on) => {
      const sent: string[] = [];
      const s = { on, sent, closed: false, token };
      sockets.push(s);
      return {
        send: (text) => void s.sent.push(text),
        close: () => {
          s.closed = true;
        },
      };
    },
    probe: async (url) => {
      probes.push(url);
      return probeStatus;
    },
  };
  return { deps, sockets, probes };
}

const grant = (accessToken = "aek_synthetic") => ({ accessToken, expiresAt: null, scopes: [], resource: "https://office.example.com/v1" });
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("the client goes live on the versions, reloads what moved, and catches up after a drop", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const office = fakeOffice();
  const changes: { topics: ChangeTopic[]; reconnected: boolean }[] = [];
  const states: FeedState[] = [];
  const client = new ChangeFeedClient(
    { changed: (topics, reconnected) => changes.push({ topics, reconnected }), state: (s) => states.push(s) },
    office.deps,
  );
  client.follow(grant());
  assert.equal(office.sockets.length, 1);
  assert.equal(office.sockets[0]?.token, "aek_synthetic");
  const first = client.firstVersions();
  office.sockets[0]?.on.open();
  office.sockets[0]?.on.message(JSON.stringify({ versions: { runs: 2 } }));
  await first;
  assert.equal(client.state, "live");
  assert.deepEqual(changes, [], "the first versions are only the baseline");

  office.sockets[0]?.on.message(JSON.stringify({ versions: { runs: 3, inbox: 1 } }));
  assert.deepEqual(changes, [{ topics: ["runs", "inbox"], reconnected: false }]);
  // Following the same sign-in again changes nothing.
  client.follow(grant());
  assert.equal(office.sockets.length, 1);

  // The keepalive: a ping, and a socket that never answers is closed and reopened.
  t.mock.timers.tick(45_000);
  assert.deepEqual(office.sockets[0]?.sent, ["ping"]);
  t.mock.timers.tick(15_000);
  assert.equal(office.sockets[0]?.closed, true);
  office.sockets[0]?.on.close();
  assert.equal(client.state, "connecting");
  t.mock.timers.tick(1000);
  assert.equal(office.sockets.length, 2);
  office.sockets[1]?.on.open();
  office.sockets[1]?.on.message(JSON.stringify({ versions: { runs: 5, inbox: 1 } }));
  assert.deepEqual(changes.at(-1), { topics: ["runs"], reconnected: true });

  // Back from sleep with nothing moved: still told, so the sources that can't push are looked at.
  client.restart();
  office.sockets[2]?.on.message(JSON.stringify({ versions: { runs: 5, inbox: 1 } }));
  assert.deepEqual(changes.at(-1), { topics: [], reconnected: true });
  assert.ok(states.includes("live"));
  client.stop();
});

test("an older back office without the feed is noticed, and the client stops trying", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const office = fakeOffice(404);
  const client = new ChangeFeedClient({ changed: () => {}, state: () => {} }, office.deps);
  client.follow(grant());
  office.sockets[0]?.on.close();
  t.mock.timers.tick(1000);
  office.sockets[1]?.on.close();
  await tick();
  assert.equal(client.state, "unsupported");
  assert.equal(office.probes[0], "https://office.example.com/v1/changes");
  t.mock.timers.tick(600_000);
  assert.equal(office.sockets.length, 2);
});

test("a refused sign-in stops the feed until the owner signs in again", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const office = fakeOffice(401);
  const client = new ChangeFeedClient({ changed: () => {}, state: () => {} }, office.deps);
  client.follow(grant());
  office.sockets[0]?.on.close();
  t.mock.timers.tick(1000);
  office.sockets[1]?.on.close();
  await tick();
  assert.equal(client.state, "signed-out");
  // A new sign-in starts over.
  client.follow(grant("aek_new"));
  assert.equal(office.sockets.at(-1)?.token, "aek_new");
  assert.equal(client.state, "connecting");
  client.stop();
});

test("what time alone moves: routines come due without a write, so focus, wake and a half-hourly tick read them", () => {
  assert.deepEqual([...OUTSIDE_PLAN.backOffice], ["due"]);
  assert.deepEqual([...DUE_PLAN.backOffice], ["due"]);
  assert.equal(DUE_PLAN.planner || DUE_PLAN.github, false, "the half-hourly read is one small back-office read");
  assert.equal(dueReadNeeded(DUE_EVERY_MS, 0, true), true);
  assert.equal(dueReadNeeded(DUE_EVERY_MS - 1, 0, true), false);
  assert.equal(dueReadNeeded(DUE_EVERY_MS, 0, false), false, "not live: the old timer already reads everything");
});

test("a probe answering after a restart changes nothing: no second socket", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const sockets: SocketHandlers[] = [];
  let answer: (status: number) => void = () => {};
  const deps: FeedDeps = {
    connect: (_url, _token, on) => {
      sockets.push(on);
      return { send: () => {}, close: () => {} };
    },
    probe: () =>
      new Promise<number>((resolve) => {
        answer = resolve;
      }),
  };
  const client = new ChangeFeedClient({ changed: () => {}, state: () => {} }, deps);
  client.follow(grant());
  sockets[0]?.close();
  t.mock.timers.tick(1000);
  sockets[1]?.close();
  // The probe is out; the Mac wakes and the client reconnects before it answers.
  client.restart();
  assert.equal(sockets.length, 3);
  answer(200);
  await tick();
  t.mock.timers.tick(600_000);
  assert.equal(sockets.length, 3, "the late answer didn't open another socket");
  client.stop();
});

test("the minute's tick: due reads only while the back office answers, one reconnect when it refuses, nothing when failing", () => {
  const due = DUE_EVERY_MS;
  assert.equal(tickAction(due, 0, true, "ok"), "due");
  assert.equal(tickAction(due - 1, 0, true, "ok"), "none");
  assert.equal(tickAction(due, 0, true, "signed-out"), "reconnect", "a revoked token behind a live socket: reconnect");
  assert.equal(tickAction(due, 0, true, "error"), "none", "the old timer retries a failed read");
  assert.equal(tickAction(due, 0, false, "ok"), "none", "not live: the old timer reads everything");
  assert.equal(tickAction(due, 0, false, "signed-out"), "none");
});

test("a refusal behind an open socket: recheck follows the sign-in held now, never the expiring one", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const office = fakeOffice();
  const client = new ChangeFeedClient({ changed: () => {}, state: () => {} }, office.deps);
  client.follow(grant("aek_old"));
  office.sockets[0]?.on.open();
  office.sockets[0]?.on.message(JSON.stringify({ versions: {} }));
  assert.equal(client.state, "live");
  // Expired: the app holds no sign-in now. The feed stops as signed out, and opens nothing with the old token.
  client.recheck(undefined);
  assert.equal(client.state, "signed-out");
  assert.equal(office.sockets.length, 1);
  // Signed in again with another token: the feed starts over with it.
  client.recheck(grant("aek_new"));
  assert.equal(office.sockets.at(-1)?.token, "aek_new");
  // The same token: a reconnect.
  const before = office.sockets.length;
  client.recheck(grant("aek_new"));
  assert.equal(office.sockets.length, before + 1);
  client.stop();
});
