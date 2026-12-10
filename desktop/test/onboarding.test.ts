import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { expect } from "./expect.ts";
import {
  aboutProposals,
  AboutSchema,
  appRows,
  claudeSignedIn,
  codexSignedIn,
  DEMO_PERSON,
  demoEngines,
  demoTourBackOffice,
  demoTourSession,
  ENGINE_INFO,
  engineOfProvider,
  FIRST_BRIEF_MESSAGE,
  freshTour,
  markStep,
  nextStep,
  preferredEngine,
  newlyInstalled,
  stepOneWaitsOnInstall,
  PROOF_MESSAGE,
  replayTour,
  resumeStep,
  showAroundButton,
  taughtProposal,
  teachOutcome,
  recordTeachDecision,
  holdMissedBrief,
  tourOnScreen,
  sinceWithSlack,
  teachMessage,
  TeachInput,
  tilde,
  tourFinished,
  TourSchema,
} from "../src/shared/onboarding.ts";
import { mapBackOffice } from "../src/shared/sources.ts";
import { sessionTitle } from "../src/shared/sessions.ts";

describe("the tour's state", () => {
  it("starts at the welcome with every step to do", () => {
    const t = freshTour();
    expect(t.welcomed).toBe(false);
    expect(nextStep(t)).toBe("ai");
    expect(tourFinished(t)).toBe(false);
    expect(showAroundButton(t)).toBe(false);
  });

  it("moves through the steps in order, skipped or done", () => {
    let t = { ...freshTour(), welcomed: true };
    t = markStep(t, "ai", "done");
    t = markStep(t, "apps", "skipped");
    expect(nextStep(t)).toBe("about");
    for (const s of ["about", "proof", "brief"] as const) t = markStep(t, s, "done");
    expect(tourFinished(t)).toBe(true);
    // A skipped step stays reachable from "Show me around".
    expect(showAroundButton(t)).toBe(true);
    expect(resumeStep(t)).toBe("apps");
    t = markStep(t, "apps", "done");
    expect(showAroundButton(t)).toBe(false);
  });

  it("keeps the button while the tour is put away unfinished", () => {
    const t = { ...freshTour(), welcomed: true, away: true };
    expect(showAroundButton(t)).toBe(true);
    expect(resumeStep(t)).toBe("ai");
  });

  it("replays from the welcome", () => {
    const done = TourSchema.parse({ welcomed: true, steps: { ai: "done", apps: "done", about: "done", proof: "done", brief: "done" } });
    expect(tourFinished(done)).toBe(true);
    const again = replayTour();
    expect(again.welcomed).toBe(false);
    expect(nextStep(again)).toBe("ai");
  });

  it("reads an older or broken saved state as a fresh one, field by field", () => {
    expect(TourSchema.parse({}).steps.ai).toBe("todo");
    expect(TourSchema.safeParse({ proofThread: "--evil" }).success).toBe(false);
  });
});

describe("step 1: which AI", () => {
  it("starts the fresh-install demo signed in to neither engine, and the plain demo with Claude signed in", () => {
    expect(demoEngines(true)).toEqual({ claude: "signed-out", codex: "signed-out" });
    expect(demoEngines(false)).toEqual({ claude: "signed-in", codex: "signed-out" });
  });

  it("reads claude auth status --json", () => {
    expect(claudeSignedIn(JSON.stringify({ loggedIn: true, authMethod: "claude.ai" }))).toBe(true);
    expect(claudeSignedIn(JSON.stringify({ loggedIn: false }))).toBe(false);
    expect(claudeSignedIn("not json")).toBe(false);
    // What the real `claude auth status --json` prints: indented over several lines.
    expect(claudeSignedIn(`${JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "sam@example.com" }, null, 2)}\n`)).toBe(
      true,
    );
    expect(claudeSignedIn(JSON.stringify({ loggedIn: false, authMethod: "none" }, null, 2))).toBe(false);
    expect(claudeSignedIn(JSON.stringify({ loggedIn: "yes" }))).toBe(false);
  });

  it("reads codex login status", () => {
    expect(codexSignedIn(0, "Logged in using ChatGPT")).toBe(true);
    expect(codexSignedIn(1, "Not logged in")).toBe(false);
    expect(codexSignedIn(0, "Not logged in")).toBe(false);
  });

  it("maps each choice to T3 Code's provider and model, and back", () => {
    expect(ENGINE_INFO.claude.provider).toBe("claudeAgent");
    expect(ENGINE_INFO.codex.provider).toBe("codex");
    expect(engineOfProvider("codex")).toBe("codex");
    expect(engineOfProvider("grok")).toBe(undefined);
  });

  it("selects the engine in use, else the first signed in", () => {
    const both = [
      { engine: "claude" as const, state: "signed-in" as const },
      { engine: "codex" as const, state: "signed-in" as const },
    ];
    expect(preferredEngine(both, "codex")).toBe("codex");
    expect(preferredEngine(both, "")).toBe("claude");
    expect(preferredEngine([{ engine: "claude", state: "signed-out" }], "")).toBe(undefined);
  });

  it("keeps looking while step 1 waits on T3 Code or an engine to be installed, and stops once all are there", () => {
    const claude = { engine: "claude" as const, state: "signed-in" as const };
    const codex = { engine: "codex" as const, state: "signed-out" as const };
    expect(stepOneWaitsOnInstall(true, [claude, codex])).toBe(false);
    expect(stepOneWaitsOnInstall(false, [claude, codex])).toBe(true);
    expect(stepOneWaitsOnInstall(true, [claude, { engine: "codex", state: "missing" }])).toBe(true);
    expect(stepOneWaitsOnInstall(true, [{ engine: "claude", state: "signing-in" }, codex])).toBe(false);
  });

  it("names the engines that read as missing but are installed now, and only those", () => {
    const seen = [
      { engine: "claude" as const, state: "missing" as const },
      { engine: "codex" as const, state: "missing" as const },
    ];
    expect(newlyInstalled(seen, () => false)).toEqual([]);
    expect(newlyInstalled(seen, (e) => e === "codex")).toEqual(["codex"]);
    // Already known to be installed: nothing new, whatever the look says.
    expect(newlyInstalled([{ engine: "claude", state: "signed-out" }], () => true)).toEqual([]);
  });

  it("shows the home folder as ~", () => {
    expect(tilde("/Users/sam/ledgerline", "/Users/sam")).toBe("~/ledgerline");
    expect(tilde("/Users/samantha/x", "/Users/sam")).toBe("/Users/samantha/x");
  });
});

describe("step 2: apps", () => {
  it("lists what was found first, then suggestions not found", () => {
    const rows = appRows([
      { id: "gmail", name: "Gmail" },
      { id: "googlecalendar", name: "Google Calendar" },
      { id: "example-notes", name: "Example Notes" },
    ]);
    expect(rows.slice(0, 3).map((r) => [r.app, r.found])).toEqual([
      ["gmail", true],
      ["googlecalendar", true],
      ["example-notes", true],
    ]);
    const rest = rows.slice(3).map((r) => r.app);
    expect(rest).toEqual(["github", "x", "notion", "slack"]);
    expect(rows.find((r) => r.app === "x")?.via).toBe("grok");
  });
});

describe("step 3: a little about you", () => {
  it("turns each answered question into one proposal, in the owner's words", () => {
    const about = AboutSchema.parse({
      intro: "  Sam. Building Ledgerline,\n budgeting for freelancers. ",
      answers: ["Short", "Give me options"],
      never: ["Push to main", "Send as me"],
      brief: ["Pull requests", "Calendar", "Replies waiting"],
    });
    const out = aboutProposals(about);
    expect(out.map((p) => [p.key, p.namespace, p.type])).toEqual([
      ["intro", "self", "fact"],
      ["answers", "self", "preference"],
      ["never", "global", "rule"],
      ["brief", "self", "preference"],
    ]);
    expect(out[0]?.body).toBe("What to call me and what I'm building: Sam. Building Ledgerline, budgeting for freelancers.");
    expect(out[1]?.body).toBe("How I like answers: short and give me options.");
    expect(out[2]?.body).toBe("Never push to main and send as me without asking me first.");
    expect(out[3]?.body).toBe("In my morning brief, I want: pull requests, calendar and replies waiting.");
  });

  it("files nothing for questions left blank", () => {
    expect(aboutProposals(AboutSchema.parse({}))).toEqual([]);
  });

  it("refuses answers the step doesn't offer", () => {
    expect(AboutSchema.safeParse({ never: ["Format my disk"] }).success).toBe(false);
    expect(AboutSchema.safeParse({ intro: "x".repeat(301) }).success).toBe(false);
  });
});

describe("step 4: the proof", () => {
  it("quotes the owner's rule and asks for a pinned global rule that waits for them", () => {
    const m = teachMessage("Run the tests\nbefore you say it's done.");
    expect(m).toMatch(/> Run the tests\n> before you say it's done\./);
    expect(m).toMatch(/propose_change/);
    expect(m).toMatch(/namespace "global"/);
    expect(m).toMatch(/I'll approve it in Life Journey/);
  });

  it("asks the new session nothing about the rule", () => {
    expect(/test/i.test(PROOF_MESSAGE)).toBe(false);
    expect(PROOF_MESSAGE).toMatch(/greet me by name/);
  });

  it("takes the newest rule for every session filed after the rule was taught", () => {
    const at = "2026-12-08T13:48:00.000Z";
    const rule = (id: string, t: string) => ({ id, at: t, namespace: "global", reason: "I asked for it in Life Journey." });
    const props = [rule("old", "2026-12-08T13:40:00.000Z"), rule("a", "2026-12-08T13:48:05.000Z"), rule("b", "2026-12-08T13:48:09.000Z")];
    expect(taughtProposal(props, at)?.id).toBe("b");
    expect(taughtProposal(props.slice(0, 1), at)).toBe(undefined);
    // A back office whose clock trails this Mac's by a minute still counts.
    expect(taughtProposal([rule("late-clock", "2026-12-08T13:47:00.000Z")], at)?.id).toBe("late-clock");
  });

  it("never takes the tour's own step-3 answers, or another layer's proposal, for the taught rule", () => {
    const at = "2026-12-08T13:48:00.000Z";
    // Step 3 filed moments earlier, inside the clock slack; the agent hasn't filed the rule yet.
    const about = aboutProposals({ intro: "Sam, building a widget", answers: [], never: ["Spend money"], brief: ["Calendar"] }).map(
      (p, i) => ({ id: `about-${p.key}`, at: `2026-12-08T13:47:5${i}.000Z`, namespace: p.namespace, reason: p.reason }),
    );
    const other = { id: "dept", at: "2026-12-08T13:48:03.000Z", namespace: "cto", reason: "Something else." };
    expect(taughtProposal([...about, other], at)).toBe(undefined);
    // Once the agent files the rule, that is the one.
    const taught = { id: "taught", at: "2026-12-08T13:48:30.000Z", namespace: "global", reason: "I asked for it here." };
    expect(taughtProposal([...about, other, taught], at)?.id).toBe("taught");
  });

  it("keeps the owner's decision on the taught rule in the saved tour, and only for that proposal", () => {
    const at = "2026-12-08T13:48:00.000Z";
    const t = { ...freshTour(), teach: { at, rule: "Run the tests first." } };
    const pending = [
      {
        id: "about-never",
        at: "2026-12-08T13:47:50.000Z",
        namespace: "global",
        reason: aboutProposals({ intro: "", answers: [], never: ["Spend money"], brief: [] })[0]?.reason ?? "",
      },
      { id: "taught", at: "2026-12-08T13:48:20.000Z", namespace: "global", reason: "I asked for it here." },
    ];
    // Another proposal decided: nothing about the teach step changes.
    expect(recordTeachDecision(t, pending, "about-never", "approved")).toBe(t);
    // The taught rule denied: saved, so it survives the refresh that drops it and a restart (it's in the settings).
    const denied = recordTeachDecision(t, pending, "taught", "rejected");
    expect(TourSchema.parse(JSON.parse(JSON.stringify(denied))).teach?.decision).toBe("rejected");
    expect(teachOutcome(denied.teach ?? {}, undefined)).toBe("teach");
    // No teach yet: nothing to record.
    expect(recordTeachDecision(freshTour(), pending, "taught", "approved").teach).toBe(undefined);
  });

  it("reads the teach step from the saved decision first, else the one the window just saw", () => {
    expect(teachOutcome({}, undefined)).toBe(undefined);
    expect(teachOutcome({}, "approved")).toBe("ask");
    expect(teachOutcome({}, "rejected")).toBe("teach");
    expect(teachOutcome({ decision: "rejected" }, undefined)).toBe("teach");
    expect(teachOutcome({ decision: "approved" }, undefined)).toBe("ask");
    // A new rule is a new teach, with no decision: waiting again.
    expect(teachOutcome({ decision: undefined }, undefined)).toBe(undefined);
  });

  it("holds a missed brief only while the tour shows in a window, and never for good", () => {
    const now = Date.parse("2026-12-08T09:00:00.000Z");
    const t = freshTour();
    const shown = { exists: true, visible: true, minimized: false, comingUntil: 0 };
    const none = { exists: false, visible: false, minimized: false, comingUntil: 0 };
    expect(holdMissedBrief(t, shown, now, false)).toBe(true);
    // Closed, hidden or minimised: the brief starts.
    expect(holdMissedBrief(t, none, now, false)).toBe(false);
    expect(holdMissedBrief(t, { ...shown, visible: false }, now, false)).toBe(false);
    expect(holdMissedBrief(t, { ...shown, minimized: true }, now, false)).toBe(false);
    // A launch about to show the window holds it from its first refresh...
    expect(holdMissedBrief(t, { ...none, comingUntil: now + 30_000 }, now, false)).toBe(true);
    // However long the launch refresh takes (held without a limit during it)...
    expect(holdMissedBrief(t, { ...none, comingUntil: Number.POSITIVE_INFINITY }, now + 10 * 60_000, false)).toBe(true);
    // ...and if that launch fails (the refresh throws, the window never reveals), the hold runs out by itself.
    expect(holdMissedBrief(t, { ...none, comingUntil: now + 30_000 }, now + 30_000, false)).toBe(false);
    // Tour put away or finished: nothing held even with the window up.
    expect(holdMissedBrief({ ...t, welcomed: true, away: true }, shown, now, false)).toBe(false);
    const done = { ...t, welcomed: true, steps: { ai: "done", apps: "done", about: "done", proof: "done", brief: "done" } } as const;
    expect(holdMissedBrief(done, shown, now, false)).toBe(false);
    // Agent test mode: its hidden window stands in for one on screen, but a missing window is still missing.
    expect(holdMissedBrief(t, { ...shown, visible: false }, now, true)).toBe(true);
    expect(holdMissedBrief(t, none, now, true)).toBe(false);
  });

  it("holds back what the app starts by itself only while the tour is on screen", () => {
    const fresh = freshTour();
    expect(tourOnScreen(fresh)).toBe(true);
    expect(tourOnScreen({ ...fresh, welcomed: true })).toBe(true);
    expect(tourOnScreen({ ...fresh, welcomed: true, away: true })).toBe(false);
    const done = { ...fresh, welcomed: true, steps: { ai: "done", apps: "skipped", about: "done", proof: "done", brief: "done" } } as const;
    expect(tourOnScreen(done)).toBe(false);
  });

  it("allows for clocks a little apart, and leaves an unreadable time alone", () => {
    expect(sinceWithSlack("2026-12-08T13:48:00.000Z")).toBe("2026-12-08T13:46:00.000Z");
    expect(sinceWithSlack("not a time")).toBe("not a time");
  });

  it("limits what can be taught", () => {
    expect(TeachInput.safeParse("ok").success).toBe(false);
    expect(TeachInput.safeParse("x".repeat(401)).success).toBe(false);
    expect(TeachInput.parse("  Run the tests first. ")).toBe("Run the tests first.");
  });
});

describe("step 5: the first brief", () => {
  it("asks Employee 0 to run it now as a department job, and to propose it daily", () => {
    expect(FIRST_BRIEF_MESSAGE).toMatch(/morning-brief/);
    expect(FIRST_BRIEF_MESSAGE).toMatch(/File the run first/);
    expect(FIRST_BRIEF_MESSAGE).toMatch(/propose_change/);
  });
});

describe("the demo: Sam, building Ledgerline", () => {
  const now = new Date("2026-12-08T13:48:00.000Z");

  it("starts empty, shows the taught rule as a proposal, then the first brief", () => {
    const empty = mapBackOffice(demoTourBackOffice(now, {}), "2026-12-08", now);
    expect(empty.items).toHaveLength(0);
    const taught = mapBackOffice(
      demoTourBackOffice(now, { taught: { rule: DEMO_PERSON.rule, at: now.toISOString(), decided: false } }),
      "2026-12-08",
      now,
    );
    const inbox = taught.items.find((i) => i.brief?.proposals?.length);
    expect(inbox?.brief?.proposals?.[0]?.id).toBe("tour-rule");
    const decided = mapBackOffice(
      demoTourBackOffice(now, { taught: { rule: DEMO_PERSON.rule, at: now.toISOString(), decided: true } }),
      "2026-12-08",
      now,
    );
    expect(decided.items).toHaveLength(0);
    const brief = mapBackOffice(demoTourBackOffice(now, { brief: { at: now.toISOString() } }), "2026-12-08", now);
    assert.ok(brief.items.length >= 3, `the first brief fills the queue (${brief.items.length})`);
  });

  it("answers the proof from what was taught and told, after a moment", () => {
    const ctx = { name: "Sam", project: "Ledgerline", rule: DEMO_PERSON.rule, style: ["Short", "Give me options"] };
    const working = demoTourSession("proof", "demo-proof", now.getTime(), now.getTime() + 500, PROOF_MESSAGE, ctx);
    expect(working.state).toBe("working");
    const answered = demoTourSession("proof", "demo-proof", now.getTime(), now.getTime() + 5000, PROOF_MESSAGE, ctx);
    expect(answered.messages.at(-1)?.text ?? "").toMatch(
      /Ready, \*\*Sam\*\*\. For \*\*Ledgerline\*\* I'll keep it short and give you two options/,
    );
    expect(answered.messages.at(-1)?.text ?? "").toMatch(/as you taught me: \*\*Run the tests before you say it's done\.\*\*/);
    expect(answered.from).toEqual({ kind: "tour", step: "proof" });
  });

  it("titles tour sessions plainly", () => {
    expect(sessionTitle({ kind: "tour", step: "teach" }, "Teach · a standing rule")).toBe("Teach · a standing rule");
  });
});
