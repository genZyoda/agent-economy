import { describe, it } from "node:test";
import { expect } from "./expect.ts";
import { emptyCatchUp } from "../src/shared/catchup.ts";
import type { LocalState, QueueItem, Snapshot } from "../src/shared/model.ts";
import { buildView, compareItems, isHidden, pruneLocal, rank } from "../src/shared/rank.ts";

const item = (over: Partial<QueueItem> & Pick<QueueItem, "id">): QueueItem => ({
  source: "planner",
  group: "needs-you",
  tier: 6,
  title: over.id,
  why: "",
  detail: "",
  actionLabel: "Open",
  since: "2026-01-10T00:00:00.000Z",
  ...over,
});

const empty: LocalState = { done: {}, later: {} };

describe("ranking rule", () => {
  it("orders by Product's six tiers: stopped on you > deadline > blocks > agent decision > fading > housekeeping", () => {
    const items = [
      item({ id: "housekeeping", tier: 6 }),
      item({ id: "fading", tier: 5 }),
      item({ id: "decision", tier: 4 }),
      item({ id: "blocks", tier: 3 }),
      item({ id: "deadline", tier: 2 }),
      item({ id: "stopped", tier: 1 }),
    ];
    expect(rank(items).map((i) => i.id)).toEqual(["stopped", "deadline", "blocks", "decision", "fading", "housekeeping"]);
  });

  it("puts the one waiting longest first within a tier", () => {
    const items = [
      item({ id: "new", tier: 2, since: "2026-01-12T00:00:00Z" }),
      item({ id: "old", tier: 2, since: "2026-01-01T00:00:00Z" }),
    ];
    expect(rank(items).map((i) => i.id)).toEqual(["old", "new"]);
  });

  it("breaks equal waits by effort, quickest first, then by title", () => {
    const items = [item({ id: "b", effort: "long" }), item({ id: "c", effort: "quick" }), item({ id: "a" })];
    expect(rank(items).map((i) => i.id)).toEqual(["c", "a", "b"]);
  });

  it("never lets FYI outrank something that needs you, whatever its tier", () => {
    const fyi = item({ id: "fyi", group: "fyi", tier: 1 });
    const chore = item({ id: "chore", tier: 6 });
    expect(compareItems(chore, fyi)).toBeLessThan(0);
  });

  it("does not let a new source jump the queue just for being new", () => {
    const items = [
      item({ id: "mail", source: "mail", tier: 5, since: "2026-01-12T00:00:00Z" }),
      item({ id: "agent", source: "agents", tier: 4 }),
    ];
    expect(rank(items)[0]?.id).toBe("agent");
  });
});

describe("zero and local state", () => {
  const now = new Date("2026-01-12T17:00:00Z");
  const snapshot: Snapshot = {
    day: "2026-01-12",
    asOf: now.toISOString(),
    items: [item({ id: "a", tier: 1, source: "agents" }), item({ id: "b", tier: 2 }), item({ id: "c", group: "fyi", source: "mail" })],
    events: [],
    tallies: { jobsDone: 0, toRead: 0, fyi: [] },
    status: { backOffice: { state: "ok" }, queueBrief: { state: "ok" }, connectors: {} },
    sources: ["agents", "planner", "mail"],
    catchUp: emptyCatchUp(),
    digests: [],
  };

  it("counts only items that need you", () => {
    const view = buildView(snapshot, empty, now);
    expect(view.count).toBe(2);
    expect(view.countBySource.agents).toBe(1);
    expect(view.countBySource.mail).toBe(0);
  });

  it("reaches zero when everything counted is done, leaving FYI visible", () => {
    const view = buildView(snapshot, { done: { a: "2026-01-12", b: "2026-01-12" }, later: {} }, now);
    expect(view.count).toBe(0);
    expect(view.clearedToday).toBe(2);
    expect(view.ranked.map((i) => i.id)).toEqual(["c"]);
  });

  it("brings a done item back the next day if it is still open, and hides a later item until its time", () => {
    const local: LocalState = { done: { a: "2026-01-11" }, later: { b: "2026-01-13T08:00:00Z" } };
    const [a, b] = snapshot.items;
    if (!a || !b) throw new Error("fixture");
    expect(isHidden(a, local, "2026-01-12", now)).toBe(false);
    expect(isHidden(b, local, "2026-01-12", now)).toBe(true);
    expect(isHidden(b, local, "2026-01-13", new Date("2026-01-13T09:00:00Z"))).toBe(false);
  });

  it("prunes marks for items that are gone and days that are over", () => {
    const local: LocalState = { done: { a: "2026-01-12", gone: "2026-01-12", old: "2026-01-01" }, later: { b: "2026-01-01T00:00:00Z" } };
    expect(pruneLocal(local, new Set(["a", "b", "old"]), "2026-01-12", now)).toEqual({ done: { a: "2026-01-12" }, later: {} });
  });
});
