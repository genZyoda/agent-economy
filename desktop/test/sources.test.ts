import { describe, it } from "node:test";
import { expect } from "./expect.ts";
import { demoBackOffice, demoPlanner } from "../src/shared/demo.ts";
import { rank } from "../src/shared/rank.ts";
import {
  BUNDLE_OVER,
  IntegrationSchema,
  hiddenIntegrations,
  mapIntegrations,
  mapBackOffice,
  routineStartPrompt,
  routinesItem,
  mapPlanner,
  parseList,
  parsePlannerItems,
  QueueBriefItemSchema,
  RunSchema,
} from "../src/shared/sources.ts";

// 09:12 Pacific on a Thursday.
const now = new Date("2026-01-15T17:12:00Z");
const day = "2026-01-15";
const PLANNER = "https://planner.example/planner";
const APPROVALS = "https://backoffice.example/";

describe("planner mapping", () => {
  const { items, events } = mapPlanner(demoPlanner(day, now), day, PLANNER);
  const byId = new Map(items.map((i) => [i.id, i]));

  it("puts today's timed items on the day strip in time order, events included", () => {
    expect(events.map((e) => [e.time, e.title])).toEqual([
      ["10:00", "Team standup"],
      ["13:00", "Deep work: draft the launch plan"],
      ["16:30", "Dentist"],
    ]);
  });

  it("keeps events, done items, weekly intentions and far-off tasks out of the queue", () => {
    for (const id of ["p1", "p3", "p6", "p9", "p10"]) expect(byId.has(`planner:${id}`)).toBe(false);
  });

  it("ranks tasks due within 48 hours as deadlines, carried ones first with their age", () => {
    const passport = byId.get("planner:p4");
    expect(passport?.tier).toBe(2);
    expect(passport?.why).toMatch(/^Overdue since Mon 12 Jan/);
    expect(byId.get("planner:p5")?.why).toBe("Due tomorrow");
    expect(byId.get("planner:p2")?.why).toBe("Due today · 13:00");
    const deadlines = rank(items.filter((i) => i.tier === 2)).map((i) => i.id);
    expect(deadlines[0]).toBe("planner:p4");
  });

  it("turns long-carried tasks and the planner inbox into housekeeping", () => {
    expect(byId.get("planner:p8")?.tier).toBe(6);
    expect(byId.get("planner:p8")?.why).toMatch(/^Carried since/);
    expect(byId.get("planner:p7")?.tier).toBe(6);
  });

  it("bundles housekeeping once there are more than a few", () => {
    const many = Array.from({ length: BUNDLE_OVER + 1 }, (_, n) => ({
      ...demoPlanner(day, now)[6],
      id: `inbox${n}`,
      title: `Inbox ${n}`,
      kind: "task" as const,
      date: null,
      createdAt: now.toISOString(),
      version: 1,
      done: false,
    }));
    const bundled = mapPlanner(parsePlannerItems(many), day, PLANNER).items;
    expect(bundled).toHaveLength(1);
    expect(bundled[0]?.title).toBe(`Sort ${BUNDLE_OVER + 1} items in your planner inbox`);
  });

  it("only links to http(s) addresses", () => {
    const [first] = demoPlanner(day, now);
    if (!first) throw new Error("fixture");
    const evil = { ...first, id: "e", kind: "task" as const, time: "", url: "javascript:alert(1)" };
    expect(mapPlanner([evil], day, PLANNER).items[0]?.url).toBe(PLANNER);
  });

  it("drops planner rows that don't match the schema instead of guessing", () => {
    expect(parsePlannerItems([{ id: 1 }, null, "x"])).toEqual([]);
  });
});

describe("back office mapping", () => {
  const { items, tallies, queueBriefFound } = mapBackOffice(demoBackOffice(day, now), day, now, APPROVALS);
  const byId = new Map(items.map((i) => [i.id, i]));

  it("makes each open agent question a tier-1 item that only opens the approval page", () => {
    const run = byId.get("agents:run:r1");
    expect(run?.tier).toBe(1);
    expect(run?.title).toBe("Which onboarding flow should we build first?");
    expect(run?.approvalOnly).toBe(true);
    expect(run?.url).toBe(`${APPROVALS}#run-r1`);
    expect(run?.brief?.answerUrl).toBe(`${APPROVALS}#run-r1`);
    expect(run?.by).toBe("product");
  });

  it("skips questions the owner already answered", () => {
    expect(byId.has("agents:run:r3")).toBe(false);
  });

  it("bundles pending approvals into one agent decision and overdue routines into housekeeping", () => {
    expect(byId.get("agents:inbox")).toMatchObject({ tier: 4, title: "2 approvals in your inbox", approvalOnly: true });
    expect(byId.get("agents:due")).toMatchObject({ tier: 6, title: "2 scheduled agent jobs didn't run" });
  });

  it("says what an overdue routine is and what the button does, in plain words", () => {
    const due = byId.get("agents:due");
    expect(due?.detail).toMatch(/^A routine is a job a department runs on a schedule/);
    expect(due?.detail).toMatch(/• X: weekly posts \(every 7 days\)\. Has never run\./);
    expect(due?.detail).toMatch(/Copy start prompt/);
    expect(due?.routines).toEqual([
      { agent: "routine", routine: "weekly-review", label: "Routine: weekly review" },
      { agent: "x", routine: "weekly-posts", label: "X: weekly posts" },
    ]);
    expect(routineStartPrompt("writing", "weekly-draft")).toMatch(/^Run the writing department's weekly-draft routine now/);
  });

  it("never dates a routine that has never run to 1970", () => {
    const never = {
      agent: "writing",
      routine: "weekly-draft",
      cadenceHours: 168,
      lastRunAt: null,
      lastDoneAt: null,
      inFlight: false,
      due: true,
    };
    const item = routinesItem([never], now);
    expect(item.title).toBe("Writing's weekly draft didn't run on schedule");
    expect(item.since).toBe(now.toISOString());
    expect(item.detail).toMatch(/Writing: weekly draft \(every 7 days\)\. Has never run\./);
    // With a finished one, waiting counts from when it fell due: last finish plus its cadence.
    const done = { ...never, routine: "weekly-review", lastRunAt: "2026-01-01T09:00:00.000Z", lastDoneAt: "2026-01-01T09:00:00.000Z" };
    expect(routinesItem([never, done], now).since).toBe("2026-01-08T09:00:00.000Z");
  });

  it("puts queue-brief event lines on the day strip, not in the queue", () => {
    const { events } = mapBackOffice(demoBackOffice(day, now), day, now, APPROVALS);
    expect(events).toEqual([
      { id: "calendar:b1:e1", time: "11:30", minutes: 45, title: "Design review", source: "calendar", url: "https://calendar.google.com/" },
    ]);
  });

  it("accepts any app slug, so a new connector needs no app change", () => {
    const input = demoBackOffice(day, now);
    const brief = input.briefs[0];
    if (!brief) throw new Error("fixture");
    const custom = {
      ...input,
      briefs: [{ ...brief, items: [{ key: "h1", title: "Deal follow-up due today", app: "hubspot", tier: "deadline" }] }],
    };
    expect(mapBackOffice(custom, day, now, APPROVALS).items.find((i) => i.source === "hubspot")).toMatchObject({
      tier: 2,
      actionLabel: "Open in HubSpot",
    });
  });

  it("maps the queue brief to app folders by tier, and keeps FYI as a count only", () => {
    expect(queueBriefFound).toBe(true);
    expect(byId.get("gmail:b1:m2")).toMatchObject({ source: "gmail", tier: 1, actionLabel: "Open in Gmail" });
    expect(byId.get("gmail:b1:m1")).toMatchObject({ tier: 2 });
    expect(byId.get("calendar:b1:c1")).toMatchObject({ source: "calendar", tier: 2 });
    expect(byId.get("x:b1:x1")).toMatchObject({ source: "x", tier: 5 });
    expect([...byId.keys()].some((id) => id.endsWith(":f1"))).toBe(false);
    expect(tallies.fyi).toEqual([{ source: "gmail", title: "Emails filed", count: 21 }]);
  });

  it("counts today's finished jobs and reading, never as items", () => {
    expect(tallies.jobsDone).toBe(2);
    expect(tallies.toRead).toBe(3);
  });

  it("ignores a queue brief older than a day and a half", () => {
    const input = demoBackOffice(day, now);
    const stale = { ...input, briefs: input.briefs.map((b) => ({ ...b, createdAt: "2026-01-10T00:00:00Z" })) };
    expect(mapBackOffice(stale, day, now, APPROVALS).queueBriefFound).toBe(false);
  });

  it("rejects queue lines with a malformed app or an unknown tier, and runs without an id", () => {
    expect(parseList(QueueBriefItemSchema, [{ key: "a", title: "t", app: "Not A Slug", tier: "waiting" }])).toEqual([]);
    expect(parseList(QueueBriefItemSchema, [{ key: "a", title: "t", app: "mail", tier: "urgent" }])).toEqual([]);
    expect(parseList(RunSchema, [{ agent: "cto", status: "done" }])).toEqual([]);
  });
});

describe("the whole morning", () => {
  it("ranks agents stopped on you and people waiting above deadlines, and housekeeping last", () => {
    const planner = mapPlanner(demoPlanner(day, now), day, PLANNER).items;
    const office = mapBackOffice(demoBackOffice(day, now), day, now, APPROVALS).items;
    const ranked = rank([...planner, ...office]);
    expect(ranked.slice(0, 4).map((i) => i.id)).toEqual(["gmail:b1:m2", "gmail:b1:m3", "agents:run:r1", "agents:run:r2"]);
    expect(ranked.at(-1)?.tier).toBe(6);
  });
});

describe("integrations", () => {
  it("become folder states by slug, and reserved folders can't be taken over", () => {
    const list = parseList(IntegrationSchema, [
      { app: "gmail", name: "Gmail", kind: "mcp", status: "ok" },
      { app: "x", name: "X", kind: "custom", status: "ok" },
      { app: "example-crm", name: "Example CRM", kind: "mcp", status: "needs-auth" },
      { app: "broken", name: "Broken", kind: "mcp", status: "failed" },
      { app: "agents", name: "Agents", kind: "mcp", status: "ok" },
      { app: "Not A Slug", name: "Bad", kind: "mcp", status: "ok" },
    ]);
    const mapped = mapIntegrations(list);
    expect(Object.keys(mapped).sort()).toEqual(["broken", "example-crm", "gmail", "x"]);
    expect(mapped.gmail).toEqual({ state: "ok", name: "Gmail", kind: "mcp" });
    expect(mapped["example-crm"]?.state).toBe("signed-out");
    expect(mapped.broken?.state).toBe("error");
  });

  it("leave out the ones the owner removed, which go to the Hidden list instead", () => {
    const list = parseList(IntegrationSchema, [
      { app: "gmail", name: "Gmail", kind: "mcp", status: "ok" },
      { app: "example-notes", name: "Example Notes", kind: "mcp", status: "ok", hidden: true },
    ]);
    expect(Object.keys(mapIntegrations(list))).toEqual(["gmail"]);
    expect(hiddenIntegrations(list)).toEqual([{ id: "example-notes", name: "Example Notes" }]);
  });
});
