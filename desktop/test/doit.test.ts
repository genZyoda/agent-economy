import { describe, it } from "node:test";
import { expect } from "./expect.ts";
import { doItPrompt, doItTask, handedMessage, PROMPT_MAX, t3PromptLink } from "../src/shared/doit.ts";
import type { QueueItem } from "../src/shared/model.ts";

const item = (extra: Partial<QueueItem> = {}): QueueItem => ({
  id: "planner:it-1",
  source: "planner",
  group: "needs-you",
  tier: 2,
  title: "Read the paper on sleep and memory",
  why: "Due today",
  detail: "Skim the method section first.",
  url: "https://example.com/paper",
  actionLabel: "Open link",
  since: "2026-01-05T08:00:00.000Z",
  planner: { id: "it-1", version: 3 },
  ...extra,
});

describe("Do it", () => {
  it("hands off only planner items", () => {
    expect(doItTask(item())?.planner).toEqual({ id: "it-1", version: 3 });
    expect(doItTask(item({ planner: undefined }))).toBe(undefined);
  });

  it("asks for the task, a summary to read for research, and the item ticked off at its version", () => {
    const task = doItTask(item());
    if (!task) throw new Error("no task");
    const p = doItPrompt(task);
    expect(p).toMatch(/- Task: Read the paper on sleep and memory\n/);
    expect(p).toMatch(/- Notes: Skim the method section first\./);
    expect(p).toMatch(/- Link: https:\/\/example\.com\/paper/);
    expect(p).toMatch(/"Read: Read the paper on sleep and memory"/);
    expect(p).toMatch(/mark planner item it-1 done/);
    expect(p).toMatch(/changed since version 3/);
    expect(p).toMatch(/don't mark it done/);
  });

  it("leaves out notes and links the item doesn't have", () => {
    const task = doItTask(item({ detail: "", url: undefined }));
    if (!task) throw new Error("no task");
    const p = doItPrompt(task);
    expect(p.includes("- Notes:")).toBe(false);
    expect(p.includes("- Link:")).toBe(false);
  });

  it("keeps a huge item under T3 Code's prompt limit", () => {
    const task = doItTask(item({ title: "x".repeat(5000), detail: "y".repeat(20000) }));
    if (!task) throw new Error("no task");
    const p = doItPrompt(task);
    expect(p.length <= PROMPT_MAX).toBe(true);
    const link = new URL(t3PromptLink(p));
    expect(link.protocol).toBe("t3code:");
    expect(link.host).toBe("new");
    expect(link.searchParams.get("prompt")).toBe(p);
  });

  it("says where the request went", () => {
    expect(handedMessage("t3code")).toMatch(/^Opened a new T3 Code thread/);
    expect(handedMessage("copy")).toMatch(/^Copied the request/);
  });
});
