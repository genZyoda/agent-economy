// The tour's state machine in main, driven through its dependencies with synthetic fakes: the failure paths
// (a status check that throws, a replay while a demo step is pending, a decision on another proposal) must never
// leave a flag stuck.
import { describe, it, mock } from "node:test";
import { expect } from "./expect.ts";
import { createTour, type TourDeps } from "../src/main/tour.ts";
import { freshTour, type EngineStatus, type Tour } from "../src/shared/onboarding.ts";

function deps(over: Partial<TourDeps> = {}): { d: TourDeps; saved: () => Tour } {
  let tour = freshTour();
  const d: TourDeps = {
    demo: false,
    home: "/Users/sam",
    getTour: () => tour,
    setTour: (t) => {
      tour = t;
    },
    agent: () => ({ project: "/Users/sam/project", provider: "", model: "", clone: "" }),
    setAgent: () => {},
    t3Installed: () => true,
    demoFresh: () => false,
    addProject: async () => {},
    insideHome: (p) => p,
    engineBin: () => "/usr/local/bin/claude",
    engineStatus: async (engine): Promise<EngineStatus> => ({ engine, state: "signed-out" }),
    startLogin: async () => {},
    startSession: async () => "thread-1",
    startQuiet: async () => {},
    propose: async () => "pending",
    integrations: () => ({}),
    open: async () => ({ ok: true }),
    pickFolder: async () => undefined,
    refresh: () => {},
    broadcast: () => {},
    ...over,
  };
  return { d, saved: () => tour };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe("the tour's state in main", () => {
  it("never leaves an engine stuck on signing in, even when its status check throws", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-12-08T09:00:00.000Z") });
    try {
      let calls = 0;
      const { d } = deps({
        engineStatus: async (engine) => {
          calls++;
          // Fine for the first look, then the command breaks for good.
          if (calls > 2) throw new Error("claude crashed");
          return { engine, state: "signed-out" };
        },
      });
      const tour = createTour(d);
      expect((await tour.signIn("claude")).ok).toBe(true);
      expect(tour.view().engines.find((e) => e.engine === "claude")?.state).toBe("signing-in");
      // Well past the watch's few minutes, with every check after the first throwing.
      for (let i = 0; i < 120; i++) {
        mock.timers.tick(2000);
        await flush();
      }
      // The deadline has passed: a fresh look no longer says signing in, whatever the watch did.
      const { d: d2 } = deps({ engineStatus: async (engine) => ({ engine, state: "signed-out" }) });
      Object.assign(d, { engineStatus: d2.engineStatus });
      await tour.checkEngines();
      expect(tour.view().engines.find((e) => e.engine === "claude")?.state).toBe("signed-out");
    } finally {
      mock.timers.reset();
    }
  });

  it("keeps watching a real sign-in through a replay", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-12-08T09:00:00.000Z") });
    try {
      let signedIn = false;
      const { d } = deps({ engineStatus: async (engine) => ({ engine, state: signedIn ? "signed-in" : "signed-out" }) });
      const tour = createTour(d);
      expect((await tour.signIn("claude")).ok).toBe(true);
      // "Show onboarding again" while the browser sign-in is still open, then the owner finishes it.
      tour.replay();
      mock.timers.tick(2000);
      await flush();
      signedIn = true;
      mock.timers.tick(2000);
      await flush();
      // The watch kept going and saw it: no need to wait out the deadline or press anything.
      expect(tour.view().engines.find((e) => e.engine === "claude")?.state).toBe("signed-in");
    } finally {
      mock.timers.reset();
    }
  });

  it("keeps the apps check's refreshes through a replay", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-12-08T09:00:00.000Z") });
    try {
      let refreshed = 0;
      const { d } = deps({ refresh: () => refreshed++ });
      const tour = createTour(d);
      expect((await tour.checkApps()).ok).toBe(true);
      tour.replay();
      const before = refreshed;
      mock.timers.tick(46_000);
      await flush();
      expect(refreshed - before).toBe(3);
    } finally {
      mock.timers.reset();
    }
  });

  it("never lets a slow engine check overwrite a newer one", async () => {
    let release: (() => void) | undefined;
    let first = true;
    const { d } = deps({
      engineStatus: async (engine) => {
        if (first && engine === "claude") {
          first = false;
          // The first look hangs, then reports signed out after the second look already saw signed in.
          await new Promise<void>((r) => (release = r));
          return { engine, state: "signed-out" };
        }
        return { engine, state: "signed-in" };
      },
    });
    const tour = createTour(d);
    const slow = tour.checkEngines();
    await flush();
    await tour.checkEngines();
    release?.();
    await slow;
    expect(tour.view().engines.find((e) => e.engine === "claude")?.state).toBe("signed-in");
  });

  it("starts demo onboarding signed out of both engines, and each Sign in plays the simulated sign-in", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-12-08T09:00:00.000Z") });
    try {
      const { d } = deps({ demo: true, demoFresh: () => true });
      const tour = createTour(d);
      const state = () => Object.fromEntries(tour.view().engines.map((e) => [e.engine, e.state]));
      expect(state()).toEqual({ claude: "signed-out", codex: "signed-out" });
      await tour.signIn("claude");
      expect(state()).toEqual({ claude: "signing-in", codex: "signed-out" });
      mock.timers.tick(2000);
      await flush();
      expect(state()).toEqual({ claude: "signed-in", codex: "signed-out" });
    } finally {
      mock.timers.reset();
    }
  });

  it("keeps Claude signed in for the plain demo, and replays it as a fresh install", () => {
    const { d } = deps({ demo: true });
    const tour = createTour(d);
    const claude = () => tour.view().engines.find((e) => e.engine === "claude")?.state;
    expect(claude()).toBe("signed-in");
    tour.replay();
    expect(claude()).toBe("signed-out");
  });

  it("drops a demo step still pending when the tour is replayed", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-12-08T09:00:00.000Z") });
    try {
      let refreshed = 0;
      const { d } = deps({ demo: true, refresh: () => refreshed++ });
      const tour = createTour(d);
      await tour.teach("Run the tests before you say it's done.");
      tour.replay();
      const afterReplay = refreshed;
      mock.timers.tick(5000);
      await flush();
      // The teach step's "proposal arrives" never lands after the replay cleared it.
      expect(refreshed).toBe(afterReplay);
      expect(tour.demo.backOffice(new Date()).inbox.some((i) => i.id === "tour-rule")).toBe(false);
    } finally {
      mock.timers.reset();
    }
  });

  it("keeps a decision only for the taught rule's proposal, in the saved tour", async () => {
    const { d, saved } = deps();
    const tour = createTour(d);
    await tour.teach("Run the tests before you say it's done.");
    const at = saved().teach?.at ?? "";
    const later = new Date(Date.parse(at) + 5000).toISOString();
    const pending = [
      { id: "other", text: "x", reason: "Something else.", agent: "cto", namespace: "cto", at: later },
      { id: "taught", text: "Run the tests", reason: "I asked for it here.", agent: "employee-0", namespace: "global", at: later },
    ];
    tour.recordDecision(pending, "other", "rejected");
    expect(saved().teach?.decision).toBe(undefined);
    tour.recordDecision(pending, "taught", "rejected");
    expect(saved().teach?.decision).toBe("rejected");
    // Teaching another rule starts fresh, with no decision.
    await tour.teach("Keep answers short.");
    expect(saved().teach?.decision).toBe(undefined);
  });
});
