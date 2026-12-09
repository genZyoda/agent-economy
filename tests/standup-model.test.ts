// The standup's pure rules: status lights, lanes, counts and the last few
// days, on the owner's own calendar days. Synthetic runs only.
import test from "node:test";
import assert from "node:assert/strict";
import {
  dayReader,
  jobWords,
  knownTimeZone,
  localDay,
  oneLine,
  shiftDay,
  STANDUP_LIMITS,
  standupView,
  type StandupRun,
} from "../worker/src/models/standup.ts";

const run = (over: Partial<StandupRun> & Pick<StandupRun, "id" | "agent">): StandupRun => ({
  job: "",
  status: "done",
  summary: "",
  needsDecision: "",
  decidedAt: null,
  threadUrl: "",
  reviewUrl: "",
  askedAt: null,
  startedAt: "2026-03-10T16:00:00.000Z",
  finishedAt: null,
  updatedAt: "2026-03-10T16:00:00.000Z",
  ...over,
});

// 2026-03-11 10:00 in Los Angeles (UTC-7 after the March change).
const now = new Date("2026-03-11T17:00:00.000Z");
const tz = "America/Los_Angeles";

test("standup: local days, not UTC days", () => {
  assert.equal(localDay("2026-03-11T05:00:00.000Z", tz), "2026-03-10");
  assert.equal(localDay("2026-03-11T05:00:00.000Z", "UTC"), "2026-03-11");
  assert.equal(shiftDay("2026-03-01", -1), "2026-02-28");
  assert.ok(knownTimeZone(tz));
  assert.equal(knownTimeZone("Not/AZone"), false);
  assert.equal(knownTimeZone("UTC; drop"), false);
});

test("standup: a department's light is need, then run, then done since yesterday, else idle", () => {
  const view = standupView({
    runs: [
      run({ id: "a", agent: "cto", status: "needs_decision", needsDecision: "Pick **one** of two plans. More detail here." }),
      run({ id: "b", agent: "cto", status: "running" }),
      run({ id: "c", agent: "product", status: "running", summary: "Sketching the board" }),
      run({ id: "d", agent: "gtm", status: "done", finishedAt: "2026-03-10T20:00:00.000Z", summary: "Rollout plan published." }),
      run({ id: "e", agent: "sales", status: "done", finishedAt: "2026-03-08T20:00:00.000Z" }),
      // Answered: no longer waiting, so no red light.
      run({ id: "f", agent: "writing", status: "needs_decision", needsDecision: "Which title?", decidedAt: "2026-03-10T18:00:00.000Z" }),
      run({ id: "g", agent: "employee-0", status: "running", job: "morning-brief" }),
    ],
    departments: ["employee-0", "cto", "product", "gtm", "sales", "writing", "cto"],
    inboxPending: 2,
    now,
    timeZone: tz,
    days: 7,
  });
  assert.deepEqual(
    view.stations.map((s) => [s.name, s.light]),
    [
      ["cto", "need"],
      ["product", "run"],
      ["gtm", "done"],
      ["sales", "idle"],
      ["writing", "idle"],
    ],
  );
  assert.equal(view.center.name, "employee-0");
  assert.equal(view.center.light, "run");
  assert.equal(view.stations[0]?.line, "1 question for you · 1 running");
  assert.equal(view.stations[3]?.line, "Nothing in flight");
  assert.equal(view.lanes.blocked.items[1]?.title, "Pick one of two plans");
  assert.equal(view.lanes.running.total, 3);
  assert.equal(view.lanes.running.items.find((i) => i.id === "g")?.title, "Morning brief");
  assert.deepEqual(
    view.lanes.done.items.map((i) => i.title),
    ["Rollout plan published"],
  );
  assert.equal(view.counts.inboxPending, 2);
  assert.equal(view.counts.waiting, 1);
  assert.deepEqual(
    view.lanes.blocked.items.map((i) => [i.kind, i.title]),
    [
      ["inbox", "2 proposals to approve"],
      ["run", "Pick one of two plans"],
    ],
    "the proposals an agent waits on are one item, first",
  );
});

test("standup: a Blocked lane full of questions still shows the proposals to approve", () => {
  const runs = Array.from({ length: 12 }, (_, i) =>
    run({
      id: `q${i}`,
      agent: "cto",
      status: "needs_decision",
      needsDecision: `Question ${i}?`,
      updatedAt: `2026-03-11T0${i % 10}:00:00.000Z`,
    }),
  );
  const view = standupView({ runs, departments: ["cto"], inboxPending: 3, now, timeZone: tz, days: 7 });
  const blocked = view.lanes.blocked;
  assert.equal(blocked.items[0]?.title, "3 proposals to approve");
  assert.equal(blocked.items.length, STANDUP_LIMITS.laneItems);
  assert.equal(blocked.total, 13, "every question and the proposals count");
});

test("standup: a review link puts a run under Needs review until it's cleared or a week old, and a question still comes first", () => {
  const view = standupView({
    runs: [
      run({
        id: "pr",
        agent: "cto",
        status: "done",
        finishedAt: "2026-03-11T15:00:00.000Z",
        updatedAt: "2026-03-11T15:00:00.000Z",
        reviewUrl: "https://example.com/pull/7",
        summary: "PR 7 ready to merge.",
      }),
      run({
        id: "preview",
        agent: "gtm",
        status: "running",
        updatedAt: "2026-03-10T15:00:00.000Z",
        reviewUrl: "https://example.com/preview",
      }),
      run({
        id: "stale",
        agent: "gtm",
        status: "done",
        finishedAt: "2026-03-01T15:00:00.000Z",
        updatedAt: "2026-03-01T15:00:00.000Z",
        reviewUrl: "https://example.com/old",
      }),
      run({ id: "failed", agent: "gtm", status: "failed", updatedAt: "2026-03-11T15:00:00.000Z", reviewUrl: "https://example.com/broken" }),
      run({ id: "ask", agent: "product", status: "needs_decision", needsDecision: "Which one?", reviewUrl: "https://example.com/design" }),
    ],
    departments: ["cto", "gtm", "product"],
    inboxPending: 0,
    now,
    timeZone: tz,
    days: 7,
  });
  assert.deepEqual(
    view.lanes.review.items.map((i) => i.id),
    ["pr", "preview"],
  );
  assert.equal(view.lanes.review.items[0]?.reviewUrl, "https://example.com/pull/7");
  assert.equal(view.lanes.review.items[0]?.title, "PR 7 ready to merge");
  assert.deepEqual(
    view.lanes.blocked.items.map((i) => i.id),
    ["ask"],
  );
  assert.equal(view.lanes.done.total, 0, "work under review isn't also listed as done");
  assert.equal(view.lanes.running.total, 0);
  assert.deepEqual(
    view.stations.map((s) => [s.name, s.light, s.line]),
    [
      ["cto", "review", "1 to review"],
      ["gtm", "review", "1 to review"],
      ["product", "need", "1 question for you"],
    ],
  );
  assert.equal(view.counts.review, 2);
});

test("standup: counts and the last days are bucketed on the owner's calendar", () => {
  const view = standupView({
    runs: [
      // 21:00 on the 10th in Los Angeles, already the 11th in UTC: yesterday here.
      run({ id: "y1", agent: "cto", finishedAt: "2026-03-11T04:00:00.000Z" }),
      run({ id: "t1", agent: "cto", finishedAt: "2026-03-11T16:00:00.000Z" }),
      run({ id: "t2", agent: "cto", finishedAt: "2026-03-11T16:30:00.000Z" }),
      run({ id: "old", agent: "cto", finishedAt: "2026-03-01T16:00:00.000Z" }),
      run({ id: "fail", agent: "cto", status: "failed", finishedAt: "2026-03-11T16:00:00.000Z" }),
      run({
        id: "q1",
        agent: "cto",
        status: "needs_decision",
        needsDecision: "Ship it?",
        startedAt: "2026-03-09T18:00:00.000Z",
        askedAt: "2026-03-09T19:00:00.000Z",
        updatedAt: "2026-03-09T19:00:00.000Z",
      }),
      run({
        id: "q2",
        agent: "cto",
        status: "needs_decision",
        needsDecision: "And this?",
        startedAt: "2026-03-11T16:00:00.000Z",
        updatedAt: "2026-03-11T16:05:00.000Z",
      }),
    ],
    departments: ["cto"],
    inboxPending: 0,
    now,
    timeZone: tz,
    days: 3,
  });
  assert.equal(view.today, "2026-03-11");
  assert.equal(view.counts.doneToday, 2);
  assert.equal(view.counts.doneYesterday, 1);
  assert.equal(view.counts.oldestWaitSince, "2026-03-09T19:00:00.000Z");
  assert.deepEqual(view.days, [
    { day: "2026-03-09", done: 0, asked: 1 },
    { day: "2026-03-10", done: 1, asked: 0 },
    { day: "2026-03-11", done: 2, asked: 1 },
  ]);
  assert.deepEqual(
    view.lanes.blocked.items.map((i) => i.id),
    ["q1", "q2"],
    "the oldest wait first",
  );
});

test("standup: one line of an agent's words, and a job's name as words", () => {
  assert.equal(oneLine("# Done\n\nMerged [three PRs](https://example.com/x) today. Then more."), "Done Merged three PRs today");
  assert.equal(oneLine("x".repeat(200)).length, 90);
  assert.equal(jobWords("brief-mission-control"), "Brief mission control");
  assert.equal(jobWords(""), "");
});

test("standup: the day reader agrees with the calendar in every zone, across clock changes", () => {
  // Three weeks around the March 2026 change in the US (Mar 8) and Europe (Mar 29), and zones with odd offsets.
  for (const zone of ["America/Los_Angeles", "Europe/London", "Asia/Kolkata", "Australia/Lord_Howe", "Pacific/Chatham", "UTC"]) {
    for (const today of ["2026-03-11", "2026-03-30", "2026-11-02"]) {
      const dayOf = dayReader(zone, today, STANDUP_LIMITS.maxDays + 1);
      const end = Date.parse(`${shiftDay(today, 1)}T12:00:00.000Z`);
      for (let t = end - 14 * 86_400_000; t <= end; t += 37 * 60_000) {
        const iso = new Date(t).toISOString();
        assert.equal(dayOf(iso), localDay(iso, zone), `${zone} ${iso}`);
      }
    }
  }
  const dayOf = dayReader(tz, "2026-03-11", 2);
  assert.equal(dayOf("2026-03-01T00:00:00.000Z"), "", "before the window reads as before it");
  assert.equal(dayOf(null), "");
  assert.equal(dayOf("not a date"), "");
  assert.equal(dayOf("2026-03-11T17:00:00Z"), "2026-03-11", "an ISO time without milliseconds still reads");
});

test("standup: thousands of runs cost a few dozen date formats, not one per run", (t) => {
  const runs = Array.from({ length: 5000 }, (_, i) => {
    const at = new Date(now.getTime() - i * 240_000).toISOString();
    return run({
      id: `r${i}`,
      agent: i % 2 ? "cto" : "product",
      status: i % 7 === 0 ? "running" : i % 11 === 0 ? "needs_decision" : "done",
      needsDecision: i % 11 === 0 ? "Which one?" : "",
      summary: `**Did** thing ${i}.`,
      reviewUrl: i % 13 === 0 ? "https://example.com/pull/1" : "",
      startedAt: at,
      updatedAt: at,
      finishedAt: at,
    });
  });
  let formats = 0;
  const original = Intl.DateTimeFormat.prototype.formatToParts;
  t.mock.method(Intl.DateTimeFormat.prototype, "formatToParts", function (this: Intl.DateTimeFormat, date?: Date | number) {
    formats++;
    return original.call(this, date);
  });
  const view = standupView({ runs, departments: ["cto", "product"], inboxPending: 0, now, timeZone: tz, days: 7 });
  assert.ok(formats < 60, `${formats} date formats`);
  assert.ok(view.lanes.done.items.length <= STANDUP_LIMITS.laneItems);
  assert.ok(view.lanes.done.total > STANDUP_LIMITS.laneItems, "the total still counts every run in the lane");
});

test("standup: a question waits from when it was asked, not from its last report", () => {
  const runs = [
    // Asked first, then reported again later (a link, a summary): still the longest wait.
    run({
      id: "early",
      agent: "cto",
      status: "needs_decision",
      needsDecision: "Early question?",
      startedAt: "2026-03-09T16:00:00.000Z",
      askedAt: "2026-03-10T16:00:00.000Z",
      updatedAt: "2026-03-11T16:30:00.000Z",
    }),
    run({
      id: "late",
      agent: "cto",
      status: "needs_decision",
      needsDecision: "Late question?",
      startedAt: "2026-03-11T15:00:00.000Z",
      askedAt: "2026-03-11T15:00:00.000Z",
      updatedAt: "2026-03-11T15:00:00.000Z",
    }),
  ];
  const view = standupView({ runs, departments: ["cto"], inboxPending: 0, now, timeZone: tz, days: 3 });
  assert.deepEqual(
    view.lanes.blocked.items.map((i) => i.id),
    ["early", "late"],
  );
  assert.equal(view.counts.oldestWaitSince, "2026-03-10T16:00:00.000Z");
  assert.equal(view.lanes.blocked.items[0]?.at, "2026-03-10T16:00:00.000Z");
  // The dot goes on the day it was asked (the 10th), not the day the run started (the 9th).
  assert.deepEqual(
    view.days.map((d) => [d.day, d.asked]),
    [
      ["2026-03-09", 0],
      ["2026-03-10", 1],
      ["2026-03-11", 1],
    ],
  );
});
