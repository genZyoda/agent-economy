// The Agents board and the brief's scene: wording, buttons and where they go,
// GitHub's shipped counts, the station ring and how much of the scene plays.
// Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { departmentLabel, GENERIC_PORTRAIT, portraitOf } from "../src/shared/characters.ts";
import { actionFor, boardModel, departmentPage, introMode, ringPositions, shippedByDay, type StandupData } from "../src/shared/standup.ts";
import { demoStandup } from "../src/shared/demo.ts";

const now = new Date("2026-03-11T10:00:00");

test("characters: art by department name, the generic one for any other, never a path from the name", () => {
  assert.equal(portraitOf("cto"), "characters/cto.webp");
  assert.equal(portraitOf("employee-0"), "characters/employee-0.webp");
  assert.equal(portraitOf("legal"), GENERIC_PORTRAIT);
  assert.equal(portraitOf("../../etc/passwd"), GENERIC_PORTRAIT);
  assert.equal(departmentLabel("cto"), "CTO");
  assert.equal(departmentLabel("x"), "X");
  assert.equal(departmentLabel("fund-manager"), "Fund manager");
  assert.equal(departmentLabel("employee-0"), "Employee 0");
});

test("standup: buttons answer and approve in the queue, review at the link, open the thread or the department", () => {
  const base = { kind: "run" as const, id: "r1", agent: "cto", title: "t", threadUrl: "", reviewUrl: "", at: "" };
  assert.deepEqual(actionFor(base, "blocked"), { label: "Answer", focus: "agents:run:r1" });
  assert.deepEqual(actionFor({ ...base, kind: "inbox", id: "inbox" }, "blocked"), { label: "Approve", focus: "agents:inbox" });
  assert.deepEqual(actionFor({ ...base, reviewUrl: "https://example.com/pull/1" }, "review"), {
    label: "Review",
    url: "https://example.com/pull/1",
  });
  assert.equal(actionFor({ ...base, reviewUrl: "javascript:alert(1)" }, "review"), null, "only http(s) and thread links open");
  assert.deepEqual(actionFor({ ...base, threadUrl: "t3-thread://v2/x/y" }, "running"), { label: "Open", url: "t3-thread://v2/x/y" });
  assert.deepEqual(actionFor(base, "done", "https://office.example/"), { label: "Open", url: "https://office.example/departments/cto" });
  assert.equal(actionFor(base, "done"), null);
  assert.equal(departmentPage("https://office.example", "../x"), undefined);
});

test("standup: GitHub's merges count on this Mac's days", () => {
  const days = ["2026-03-09", "2026-03-10", "2026-03-11"];
  assert.deepEqual(
    shippedByDay(
      [
        { mergedAt: new Date("2026-03-10T09:00:00").toISOString() },
        { mergedAt: new Date("2026-03-10T23:30:00").toISOString() },
        { mergedAt: new Date("2026-03-11T08:00:00").toISOString() },
        { mergedAt: new Date("2026-03-01T08:00:00").toISOString() },
        { mergedAt: "not a date" },
      ],
      days,
    ),
    [0, 2, 1],
  );
});

test("standup: the board's headline, stats and four lanes, from the back office's view", () => {
  const data = demoStandup(now, "America/Los_Angeles");
  const m = boardModel(data, "morning", now);
  assert.equal(m.headline, "Morning. 5 need you.", "three questions and two proposals");
  assert.match(m.sub, /^Wed Mar 11 · 18 shipped yesterday$/);
  assert.deepEqual(
    m.lanes.map((l) => l.title),
    ["Blocked by you", "Needs review", "In progress", "Done"],
  );
  const blocked = m.lanes[0];
  assert.equal(blocked?.total, 4);
  assert.equal(blocked?.items.length, 4);
  assert.equal(blocked?.items[0]?.action?.label, "Approve", "the proposals lead the lane");
  assert.equal(blocked?.items[1]?.action?.label, "Answer");
  assert.equal(m.lanes[1]?.items[0]?.action?.label, "Review");
  assert.ok((m.lanes[2]?.more ?? 0) >= 1, "a long lane ends with +N more");
  assert.deepEqual(
    m.stats.map((s) => s.key),
    ["shipped", "done", "running", "review", "waiting", "oldest"],
  );
  assert.equal(m.stats.find((s) => s.key === "waiting")?.tone, "red");
  assert.equal(m.chart.length, 7);
  assert.equal(m.chart.at(-1)?.today, true);
  assert.equal(m.stations.length, 10);
  assert.equal(m.stations.find((s) => s.name === "cto")?.light, "need");
  assert.equal(m.stations.find((s) => s.name === "sales")?.light, "idle");
  assert.equal(m.center.who, "Employee 0");
});

test("standup: without GitHub there's no shipped number, and nothing made up in its place", () => {
  const data: StandupData = { ...demoStandup(now, "America/Los_Angeles"), shipped: null };
  const m = boardModel(data, "night", now);
  assert.ok(!m.stats.some((s) => s.key === "shipped"));
  assert.match(m.sub, /runs? done today$/);
  assert.ok(m.chart.every((d) => d.shipped === null));
  assert.match(m.headline, /^Night\./);
});

test("standup: nobody waiting reads as nothing needs you, with no oldest wait", () => {
  const d = demoStandup(now, "America/Los_Angeles");
  const view = { ...d.view, counts: { ...d.view.counts, waiting: 0, inboxPending: 0, oldestWaitSince: null } };
  const m = boardModel({ ...d, view }, "now", now);
  assert.equal(m.headline, "Morning. Nothing needs you.");
  assert.ok(!m.stats.some((s) => s.key === "oldest"));
});

test("standup: stations ring the centre clockwise from the top", () => {
  const ring = ringPositions(4);
  assert.deepEqual(ring[0], { x: 50, y: 14 });
  assert.deepEqual(ring[1], { x: 88, y: 50 });
  assert.equal(ringPositions(0).length, 0);
});

test("standup: the full show the first time a brief opens today, the quick one after, none with reduced motion", () => {
  assert.equal(introMode(false, false), "full");
  assert.equal(introMode(false, true), "quick");
  assert.equal(introMode(true, false), "none");
});
