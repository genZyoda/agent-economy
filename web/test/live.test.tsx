// The owner page's live updates (web/src/live.ts): the back office's change
// feed says a topic moved and the page reads itself again; hidden, it only
// marks itself out of date until shown; after a drop it reads again once
// back; refused again and again, it stops trying and the page reads on focus
// as before. Synthetic sockets only.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { followRun } from "../src/cards.tsx";
import { keepSettled, markSettled } from "../src/settled.ts";
import { followChanges, liveUrl, readAgain, type FeedSocketHandlers, type PageReader } from "../src/live.ts";

function fakeSockets() {
  const sockets: { on: FeedSocketHandlers; sent: string[]; closed: boolean }[] = [];
  const connect = (_url: string, on: FeedSocketHandlers) => {
    const sent: string[] = [];
    const s = { on, sent, closed: false };
    sockets.push(s);
    return {
      send: (text: string) => void s.sent.push(text),
      close: () => {
        s.closed = true;
      },
    };
  };
  return { sockets, connect };
}

function fakePage() {
  const calls: string[] = [];
  let visible = true;
  const page: PageReader = {
    readNow: () => void calls.push("read"),
    markStale: () => void calls.push("stale"),
    visible: () => visible,
  };
  return { page, calls, setVisible: (v: boolean) => (visible = v) };
}

test("the feed's address is this origin's /v1/changes, as a socket", () => {
  assert.equal(liveUrl("https://office.example.com"), "wss://office.example.com/v1/changes");
  assert.equal(liveUrl("http://localhost:8787"), "ws://localhost:8787/v1/changes");
});

test("a push reads the page again, a burst once; the first versions read once too (a write during the page's load)", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { sockets, connect } = fakeSockets();
  const { page, calls } = fakePage();
  const { feed } = followChanges("wss://office.example.com/v1/changes", page, connect);
  sockets[0]?.on.open();
  sockets[0]?.on.message(JSON.stringify({ versions: { runs: 1 } }));
  assert.equal(feed.live, true);
  t.mock.timers.tick(1000);
  assert.deepEqual(calls, ["read"], "the first versions: one read, in case a write landed while the page loaded");
  sockets[0]?.on.message(JSON.stringify({ versions: { runs: 1 } }));
  t.mock.timers.tick(1000);
  assert.deepEqual(calls, ["read"], "nothing moved: no read");
  sockets[0]?.on.message(JSON.stringify({ versions: { runs: 2 } }));
  sockets[0]?.on.message(JSON.stringify({ versions: { runs: 2, inbox: 1 } }));
  t.mock.timers.tick(500);
  assert.deepEqual(calls, ["read", "read"]);
  sockets[0]?.on.message("not json");
  sockets[0]?.on.message(JSON.stringify({ versions: { nope: 1 } }));
  t.mock.timers.tick(1000);
  assert.deepEqual(calls, ["read", "read"], "a message that isn't the feed's changes nothing");
  feed.stop();
});

test("hidden, a push only marks the page out of date; shown again, it reads", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { sockets, connect } = fakeSockets();
  const { page, calls, setVisible } = fakePage();
  const { feed, shown } = followChanges("wss://office.example.com/v1/changes", page, connect);
  sockets[0]?.on.open();
  sockets[0]?.on.message(JSON.stringify({ versions: {} }));
  t.mock.timers.tick(1000);
  calls.length = 0;
  setVisible(false);
  sockets[0]?.on.message(JSON.stringify({ versions: { briefs: 1 } }));
  t.mock.timers.tick(1000);
  assert.deepEqual(calls, ["stale"]);
  setVisible(true);
  shown();
  assert.deepEqual(calls, ["stale", "read"]);
  shown();
  assert.deepEqual(calls, ["stale", "read"], "nothing missed: no read");
  feed.stop();
});

test("a drop reconnects and reads again; a silent socket is closed after its ping goes unanswered", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { sockets, connect } = fakeSockets();
  const { page, calls } = fakePage();
  const { feed } = followChanges("wss://office.example.com/v1/changes", page, connect);
  sockets[0]?.on.open();
  sockets[0]?.on.message(JSON.stringify({ versions: { runs: 1 } }));
  t.mock.timers.tick(1000);
  calls.length = 0;
  t.mock.timers.tick(44_000);
  assert.deepEqual(sockets[0]?.sent, ["ping"]);
  t.mock.timers.tick(15_000);
  assert.equal(sockets[0]?.closed, true);
  assert.equal(feed.live, false);
  t.mock.timers.tick(1000);
  assert.equal(sockets.length, 2);
  sockets[1]?.on.open();
  sockets[1]?.on.message(JSON.stringify({ versions: { runs: 1 } }));
  t.mock.timers.tick(500);
  assert.deepEqual(calls, ["read"], "back after a drop: read, since anything may have moved");
  feed.stop();
});

test("refused again and again (signed out, or a copy without the feed), it stops trying", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { sockets, connect } = fakeSockets();
  const { page } = fakePage();
  const { feed, shown } = followChanges("wss://office.example.com/v1/changes", page, connect);
  for (let i = 0; i < 10; i++) {
    sockets.at(-1)?.on.close();
    t.mock.timers.tick(600_000);
  }
  assert.equal(sockets.length, 6);
  assert.equal(feed.live, false);
  // Coming back to the tab tries once more.
  shown();
  assert.equal(sockets.length, 7);
  feed.stop();
});

test("a tab coming back pings a socket that looks open, so a half-open one is found within seconds", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { sockets, connect } = fakeSockets();
  const { page, calls } = fakePage();
  const { feed, shown } = followChanges("wss://office.example.com/v1/changes", page, connect);
  sockets[0]?.on.open();
  sockets[0]?.on.message(JSON.stringify({ versions: { runs: 1 } }));
  t.mock.timers.tick(1000);
  calls.length = 0;
  shown();
  assert.deepEqual(sockets[0]?.sent, ["ping"]);
  // No answer: the socket was dead. It is closed, reopened, and the page reads once the feed is back.
  t.mock.timers.tick(15_000);
  assert.equal(sockets[0]?.closed, true);
  t.mock.timers.tick(1000);
  sockets[1]?.on.open();
  sockets[1]?.on.message(JSON.stringify({ versions: { runs: 2 } }));
  t.mock.timers.tick(500);
  assert.deepEqual(calls, ["read"]);
  // An answered ping changes nothing.
  shown();
  sockets[1]?.on.message("pong");
  t.mock.timers.tick(20_000);
  assert.equal(sockets.length, 2);
  feed.stop();
});

test("a socket that opens and closes without bringing versions counts as refused, so it can't spin", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { sockets, connect } = fakeSockets();
  const { page } = fakePage();
  const { feed } = followChanges("wss://office.example.com/v1/changes", page, connect);
  for (let i = 0; i < 10; i++) {
    sockets.at(-1)?.on.open();
    sockets.at(-1)?.on.close();
    t.mock.timers.tick(600_000);
  }
  assert.equal(sockets.length, 6);
  feed.stop();
});

test("a read asked for during the page's first load reads again after it, not folded into that load", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let fetches = 0;
  const observer = new QueryObserver(client, {
    queryKey: ["page", "front"],
    queryFn: async ({ signal }) => {
      fetches++;
      const n = fetches;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 60);
        signal.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new Error("aborted"));
        });
      });
      return n;
    },
  });
  const seen: unknown[] = [];
  const unsubscribe = observer.subscribe((r) => {
    if (r.status === "success") seen.push(r.data);
  });
  await new Promise((r) => setTimeout(r, 10));
  await readAgain(client, ["page"]);
  await new Promise((r) => setTimeout(r, 150));
  unsubscribe();
  client.clear();
  assert.equal(fetches, 2, "the first load was started over");
  assert.deepEqual(seen, [2], "what shows is the read made after the change");
});

test("an open question card follows a newer read of its run without losing what the owner is typing", () => {
  const seen = { updatedAt: "2026-01-01T10:00:00.000Z", question: "Ship it?" };
  const at = (typing: boolean, sent = false, refused = false) => ({ typing, sent, refused });
  assert.equal(followRun(seen, seen, at(true)), "keep");
  const linkAdded = { updatedAt: "2026-01-01T10:01:00.000Z", question: "Ship it?" };
  assert.deepEqual(followRun(seen, linkAdded, at(true)), { base: linkAdded, startOver: false }, "same question: taken quietly");
  const reasked = { updatedAt: "2026-01-01T10:02:00.000Z", question: "Ship it today?" };
  assert.equal(followRun(seen, reasked, at(true)), "keep", "typing: the words stay, sent against what the owner saw");
  assert.deepEqual(followRun(seen, reasked, at(false)), { base: reasked, startOver: true }, "not typing: the card starts over");
  assert.deepEqual(
    followRun(seen, reasked, at(true, false, true)),
    { base: reasked, startOver: false },
    "refused and shown: the run as it is now, the words kept, so the next send goes through",
  );
  assert.deepEqual(
    followRun(seen, linkAdded, at(false, true)),
    { base: linkAdded, startOver: true },
    "answered, then asked again in the same words: a fresh card",
  );
  // A refusal is used up once the card took that version: a different question after it, while typing, keeps what
  // they saw, so the next send is refused again rather than answering a question they never read.
  const after = { updatedAt: "2026-01-01T10:03:00.000Z", question: "Ship it tomorrow?" };
  assert.equal(followRun(reasked, after, at(true)), "keep");
});

test("an answered question asked anew is let go, so it leaves the page with the data", () => {
  const none: ReadonlySet<string> = new Set();
  const kept = markSettled(none, "r-1", true);
  assert.deepEqual([...kept], ["r-1"]);
  assert.equal(markSettled(kept, "r-1", true), kept, "unchanged: the same set");
  assert.deepEqual([...markSettled(kept, "r-1", false)], []);
  assert.equal(markSettled(none, "r-1", false), none);
  const first = { id: "r-1" };
  assert.deepEqual(keepSettled([first], [], markSettled(kept, "r-1", false)), [], "no longer kept once let go");
});
