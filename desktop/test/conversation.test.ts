import { describe, it } from "node:test";
import { expect } from "./expect.ts";
import { answerMessage, conversationLink, openingMessage, threadPromptLink } from "../src/shared/conversation.ts";
import type { Reply } from "../src/shared/replies.ts";

const plan: Reply = {
  kind: "plan",
  briefTitle: "Morning brief",
  slot: "morning",
  day: "2026-01-05",
  question: "What do you want to get done today?",
  text: "Ship the export and call the studio.",
};
const brief = { title: "Morning brief", runId: "run-1" };

describe("answers go to a conversation about the brief", () => {
  it("puts the owner's words first and says what to keep them as", () => {
    expect(answerMessage(plan)).toMatch(
      /^Ship the export and call the studio\.\n\n\(My answer to "What do you want to get done today\?"\. Keep it as my plan for 2026-01-05/,
    );
    expect(answerMessage({ ...plan, kind: "journal", slot: "night" })).toMatch(/check-in\.\)$/);
    expect(
      answerMessage({
        kind: "reading",
        briefTitle: "b",
        slot: "morning",
        day: "2026-01-05",
        n: 2,
        title: "A long read",
        lean: "less",
        text: "",
      }),
    ).toBe('Less like reading 2, "A long read".');
  });

  it("drops the answer into the brief's own thread when it has one", () => {
    const r = conversationLink({ ...brief, threadUrl: "t3-thread://v2/env-1/thread-9" }, plan);
    expect(r.into).toBe("thread");
    const u = new URL(r.link);
    expect(`${u.protocol}//${u.host}${u.pathname}`).toBe("t3code://threads/env-1/thread-9");
    expect(u.searchParams.get("prompt")).toBe(answerMessage(plan));
  });

  it("starts a conversation as Employee 0 when the brief has no thread, asking it to link itself", () => {
    const r = conversationLink(brief, plan);
    expect(r.into).toBe("new");
    const u = new URL(r.link);
    expect(u.host).toBe("new");
    const p = u.searchParams.get("prompt") ?? "";
    expect(p).toBe(openingMessage(brief, plan));
    expect(p).toMatch(/as Employee 0/);
    expect(p).toMatch(/link this thread to run run-1/);
  });

  it("accepts only a real T3 Code thread link", () => {
    expect(threadPromptLink("https://example.com/x", "hi")).toBe(undefined);
    expect(threadPromptLink("t3-thread://v2/env/../x", "hi")).toBe(undefined);
    expect(threadPromptLink("t3-thread://v1/env/thread", "hi")).toBe(undefined);
    expect(threadPromptLink("t3-thread://v2/env", "hi")).toBe(undefined);
    expect(conversationLink({ ...brief, threadUrl: "nonsense" }, plan).into).toBe("new");
  });
});
