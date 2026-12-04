import { describe, it } from "node:test";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "./expect.ts";
import { insideHome, producedBy } from "../src/main/api.ts";
import {
  catchUpView,
  emptyCatchUp,
  linkLabel,
  mentionedTargets,
  oneLine,
  openableLink,
  windowStart,
  type CatchUpData,
} from "../src/shared/catchup.ts";
import { demoCatchUp } from "../src/shared/demo.ts";
import { missedRuns, RunSchema } from "../src/shared/sources.ts";

const now = new Date("2026-01-15T20:00:00Z");
const h = (hoursAgo: number) => new Date(now.getTime() - hoursAgo * 3_600_000).toISOString();
const midnight = "2026-01-15T08:00:00.000Z";

describe("the window", () => {
  it("starts at the last look, or four hours back the first time", () => {
    expect(windowStart("last", h(2), now, midnight)).toBe(h(2));
    expect(windowStart("last", null, now, midnight)).toBe(h(4));
  });
  it("offers the last hour, the last four hours and today", () => {
    expect(windowStart("1h", h(30), now, midnight)).toBe(h(1));
    expect(windowStart("4h", h(30), now, midnight)).toBe(h(4));
    expect(windowStart("today", h(30), now, midnight)).toBe(midnight);
  });
});

describe("what you missed", () => {
  const data = demoCatchUp(now);
  const v = catchUpView(data, h(4));

  it("lists every question still waiting on the owner, newest asked first, and leaves answered ones out", () => {
    expect(v.decisions.map((d) => d.job)).toEqual(["auto-deploy", "onboarding-options"]);
    expect(v.decisions.map((d) => d.fresh)).toEqual([false, false]);
    expect(catchUpView(data, h(6)).decisions[0]).toMatchObject({ job: "auto-deploy", fresh: true });
  });

  it("puts pull requests ready to merge first and leaves drafts out", () => {
    expect(v.pulls.map((p) => `${p.number}:${p.ready}`)).toEqual(["41:true", "22:true", "21:false"]);
  });

  it("shows runs that started, finished or failed in the window, newest first", () => {
    expect(v.runs.map((r) => `${r.job}:${r.event}`)).toEqual([
      "pricing-page:started",
      "site-keyboard-nav:finished",
      "header-images:finished",
      "launch-list:failed",
      "weekly-posts:finished",
      "weekly-draft:finished",
    ]);
    expect(catchUpView(data, h(1)).runs.map((r) => r.job)).toEqual(["pricing-page", "site-keyboard-nav", "header-images"]);
  });

  it("shows merges and deployments in the window and counts them as news", () => {
    expect(v.merges).toHaveLength(1);
    expect(v.deploys).toHaveLength(1);
    expect(v.newCount).toBe(v.runs.length + 2);
    expect(catchUpView(data, h(0.5)).merges).toHaveLength(0);
  });

  it("keeps each produced file or link once, and drops links that are already listed as pull requests", () => {
    const withDupes: CatchUpData = {
      ...emptyCatchUp(),
      pulls: [
        {
          repo: "a/b",
          number: 1,
          title: "t",
          url: "https://code.example/a/b/pull/1",
          draft: false,
          checks: "none",
          conflicts: false,
          createdAt: h(2),
          updatedAt: h(2),
        },
      ],
      produced: [
        { kind: "link", label: "x", target: "https://code.example/a/b/pull/1", at: h(1), job: "j" },
        { kind: "folder", label: "imgs", target: "/Users/you/imgs", at: h(1), job: "j" },
        { kind: "folder", label: "imgs", target: "/Users/you/imgs", at: h(2), job: "k" },
      ],
    };
    expect(catchUpView(withDupes, h(4)).produced.map((p) => `${p.target}:${p.job}`)).toEqual(["/Users/you/imgs:j"]);
  });
});

describe("runs from the back office", () => {
  it("keep one line, the exact question while it waits, and only thread links that can open", () => {
    const [r] = missedRuns([
      RunSchema.parse({
        id: "1",
        agent: "cto",
        status: "needs_decision",
        summary: "Built it. Then tested it.",
        needsDecision: "Merge #14?",
        job: "app",
        startedAt: h(3),
        updatedAt: h(1),
        threadUrl: "t3-thread://v2/abc/def",
      }),
    ]);
    expect(r).toMatchObject({ line: "Built it.", question: "Merge #14?", waiting: true, threadUrl: "t3-thread://v2/abc/def" });
    const [bad] = missedRuns([
      RunSchema.parse({ id: "2", agent: "a", status: "done", startedAt: h(3), updatedAt: h(1), threadUrl: "file:///etc/passwd" }),
    ]);
    expect(bad?.threadUrl).toBe(undefined);
    expect(bad?.waiting).toBe(false);
  });
});

describe("links and paths a run mentions", () => {
  it("finds web links and home-folder paths, without trailing punctuation", () => {
    const t = mentionedTargets(
      "Saved to ~/Pictures/headers/. See https://example.com/a/b, and /Users/someone/Documents/notes.md. Not /etc/hosts.",
    );
    expect(t.urls).toEqual(["https://example.com/a/b"]);
    expect(t.paths).toEqual(["~/Pictures/headers/", "/Users/someone/Documents/notes.md"]);
  });

  it("labels a link by host and last part", () => {
    expect(linkLabel("https://example.com/artifact/AbC")).toBe("example.com · AbC");
    expect(linkLabel("https://example.com/")).toBe("example.com");
  });

  it("only opens web and T3 Code thread links", () => {
    expect(openableLink("https://example.com/x")).toBe("https://example.com/x");
    expect(openableLink("t3-thread://v2/a/b")).toBe("t3-thread://v2/a/b");
    expect(openableLink("file:///Applications/Calculator.app")).toBe(undefined);
    expect(openableLink("javascript:alert(1)")).toBe(undefined);
    expect(openableLink("not a link")).toBe(undefined);
  });

  it("keeps the first sentence of a summary", () => {
    expect(oneLine("Shipped the fix. Then more.")).toBe("Shipped the fix.");
    expect(oneLine("x".repeat(300), 10)).toBe(`${"x".repeat(9)}…`);
  });

  it("lists only paths inside the home folder that exist now", () => {
    const home = mkdtempSync(join(tmpdir(), "la-home-"));
    mkdirSync(join(home, "Pictures", "headers"), { recursive: true });
    writeFileSync(join(home, "notes.md"), "x");
    const found = producedBy(
      [{ job: "j", at: h(1), text: `~/Pictures/headers/ and ~/notes.md and ~/gone.txt and ~/../outside https://example.com/a` }],
      home,
    );
    expect(found.map((f) => `${f.kind}:${f.label}`)).toEqual(["folder:headers", "file:notes.md", "link:example.com · a"]);
  });
});

describe("paths a run mentions, safely", () => {
  it("lists an app bundle as a file to reveal, and drops a symlink that leads out of the home folder", () => {
    const home = mkdtempSync(join(tmpdir(), "la-home-"));
    mkdirSync(join(home, "Downloads", "Evil.app", "Contents"), { recursive: true });
    const outside = mkdtempSync(join(tmpdir(), "la-outside-"));
    symlinkSync(outside, join(home, "calc"));
    const found = producedBy([{ job: "j", at: h(1), text: "~/Downloads/Evil.app and ~/calc" }], home);
    expect(found.map((f) => `${f.kind}:${f.label}`)).toEqual(["file:Evil.app"]);
    expect(insideHome(join(home, "calc"), home)).toBe(undefined);
    expect(insideHome("~/Downloads/Evil.app", home)).toBe(join(realpathSync(home), "Downloads", "Evil.app"));
  });
});
