import { describe, it } from "node:test";
import { expect } from "./expect.ts";
import type { MissedRun } from "../src/shared/catchup.ts";
import {
  DEFAULT_WAKE_BRIEFS,
  logWakeBrief,
  nothingStarted,
  ranToday,
  startingLine,
  WAKE_RETRY_MS,
  WAKE_TRIES_PER_DAY,
  WakeBriefSchema,
  wakeBriefOpening,
  wakeBriefsDue,
  WakeLogSchema,
  windowOpen,
} from "../src/shared/wake-brief.ts";

// The tests run with TZ=America/Los_Angeles (package.json), so local times below are Pacific.
const at = (local: string) => new Date(`2026-12-08T${local}:00-08:00`);
const [MORNING, NIGHT] = DEFAULT_WAKE_BRIEFS;
const run = (job: string, status: MissedRun["status"], startedAt: Date): MissedRun => ({
  id: `${job}-${startedAt.getTime()}`,
  agent: "routine",
  job,
  status,
  line: "",
  waiting: status === "needs_decision",
  question: "",
  startedAt: startedAt.toISOString(),
  updatedAt: startedAt.toISOString(),
});
const jobs = (briefs: { job: string }[]) => briefs.map((b) => b.job);

describe("missed brief on wake", () => {
  it("opens the morning window after its time and a grace, until early afternoon; the night one after 19:30", () => {
    if (!MORNING || !NIGHT) throw new Error("defaults missing");
    expect(windowOpen(MORNING, at("07:30"))).toBe(false);
    expect(windowOpen(MORNING, at("08:05"))).toBe(false);
    expect(windowOpen(MORNING, at("08:10"))).toBe(true);
    expect(windowOpen(MORNING, at("13:59"))).toBe(true);
    expect(windowOpen(MORNING, at("14:00"))).toBe(false);
    expect(windowOpen(NIGHT, at("19:35"))).toBe(false);
    expect(windowOpen(NIGHT, at("21:00"))).toBe(true);
    expect(windowOpen(NIGHT, at("23:58"))).toBe(true);
    expect(jobs(wakeBriefsDue(DEFAULT_WAKE_BRIEFS, [], {}, at("16:00")))).toEqual([]);
    expect(jobs(wakeBriefsDue(DEFAULT_WAKE_BRIEFS, [], {}, at("09:12")))).toEqual(["morning-brief"]);
    expect(jobs(wakeBriefsDue(DEFAULT_WAKE_BRIEFS, [], {}, at("22:00")))).toEqual(["night-brief"]);
  });

  it("fires only when today's run is missing: running, done or waiting on the owner count; failed and yesterday's don't", () => {
    const now = at("09:30");
    for (const status of ["running", "done", "needs_decision"] as const) {
      expect(wakeBriefsDue(DEFAULT_WAKE_BRIEFS, [run("morning-brief", status, at("09:00"))], {}, now)).toEqual([]);
    }
    expect(jobs(wakeBriefsDue(DEFAULT_WAKE_BRIEFS, [run("morning-brief", "failed", at("08:00"))], {}, now))).toEqual(["morning-brief"]);
    const yesterday = new Date(at("08:00").getTime() - 86_400_000);
    expect(ranToday("morning-brief", [run("morning-brief", "done", yesterday)], now)).toBe(false);
    expect(ranToday("morning-brief", [run("night-brief", "done", at("08:00"))], now)).toBe(false);
    // Just after midnight UTC is still this evening in Pacific time.
    expect(ranToday("night-brief", [run("night-brief", "running", at("19:31"))], at("22:00"))).toBe(true);
  });

  it("starts each brief at most once a day, across wakes and restarts, and retries a failed start a few times", () => {
    const first = at("09:00");
    const started = logWakeBrief({}, "morning-brief", true, first);
    expect(wakeBriefsDue(DEFAULT_WAKE_BRIEFS, [], started, at("09:01"))).toEqual([]);
    expect(wakeBriefsDue(DEFAULT_WAKE_BRIEFS, [], started, at("13:00"))).toEqual([]);
    // The log is what survives a restart: read back from disk it says the same.
    const reread = WakeLogSchema.parse(JSON.parse(JSON.stringify(started)));
    expect(wakeBriefsDue(DEFAULT_WAKE_BRIEFS, [], reread, at("11:00"))).toEqual([]);
    // The next morning it fires again.
    const tomorrow = new Date(at("09:00").getTime() + 86_400_000);
    expect(jobs(wakeBriefsDue(DEFAULT_WAKE_BRIEFS, [], started, tomorrow))).toEqual(["morning-brief"]);
    // A failed start waits, then tries again, up to the daily limit.
    let log = logWakeBrief({}, "morning-brief", false, first);
    expect(wakeBriefsDue(DEFAULT_WAKE_BRIEFS, [], log, new Date(first.getTime() + 60_000))).toEqual([]);
    let t = first.getTime();
    for (let i = 1; i < WAKE_TRIES_PER_DAY; i++) {
      t += WAKE_RETRY_MS;
      expect(jobs(wakeBriefsDue(DEFAULT_WAKE_BRIEFS, [], log, new Date(t)))).toEqual(["morning-brief"]);
      log = logWakeBrief(log, "morning-brief", false, new Date(t));
    }
    expect(log["morning-brief"]?.tries).toBe(WAKE_TRIES_PER_DAY);
    expect(wakeBriefsDue(DEFAULT_WAKE_BRIEFS, [], log, new Date(t + 2 * WAKE_RETRY_MS))).toEqual([]);
    // The night brief keeps its own count.
    expect(jobs(wakeBriefsDue(DEFAULT_WAKE_BRIEFS, [], log, at("20:00")))).toEqual(["night-brief"]);
  });

  it("retries only a start that certainly started nothing", () => {
    expect(nothingStarted("T3 Code isn't running. Open it and try again.")).toBe(true);
    expect(nothingStarted("T3 Code's t3 command isn't installed on this Mac.")).toBe(true);
    expect(nothingStarted("T3 Code didn't answer.")).toBe(false);
    expect(nothingStarted("T3 Code started something without a thread id.")).toBe(false);
  });

  it("counts a start under the day it was judged due", () => {
    const due = new Date("2026-12-08T23:59:30-08:00");
    expect(logWakeBrief({}, "night-brief", true, due)["night-brief"]?.day).toBe("2026-12-08");
  });

  it("reads the owner's own schedule strictly", () => {
    expect(WakeBriefSchema.safeParse({ job: "morning-brief", title: "Morning brief", at: "07:00", until: "11:00" }).success).toBe(true);
    expect(WakeBriefSchema.safeParse({ job: "morning-brief", title: "Morning brief", at: "11:00", until: "07:00" }).success).toBe(false);
    expect(WakeBriefSchema.safeParse({ job: "morning-brief", title: "Morning brief", at: "8:00", until: "11:00" }).success).toBe(false);
    expect(WakeBriefSchema.safeParse({ job: "Morning Brief", title: "x", at: "08:00", until: "11:00" }).success).toBe(false);
    expect(WakeBriefSchema.safeParse({ job: "morning-brief", title: 'say "hi"', at: "08:00", until: "11:00" }).success).toBe(false);
  });

  it("says what it is starting, and asks the agent to start the scheduled task itself, once", () => {
    if (!MORNING) throw new Error("defaults missing");
    expect(startingLine(MORNING)).toBe("Starting your morning brief…");
    const text = wakeBriefOpening(MORNING, at("09:05"));
    expect(text.includes('"Morning brief"')).toBe(true);
    expect(text.includes("2026-12-08")).toBe(true);
    expect(text.includes("09:05")).toBe(true);
    expect(text.includes("job morning-brief")).toBe(true);
    expect(text.includes("don't start it again")).toBe(true);
    expect(text.includes("Don't write the brief yourself")).toBe(true);
  });
});
