import { describe, it } from "node:test";
import { expect } from "./expect.ts";
import {
  answerMessage,
  conversationLink,
  fitWithAttachments,
  openingMessage,
  ownerWords,
  threadPromptLink,
} from "../src/shared/conversation.ts";
import { withAttachments } from "../src/shared/attachments.ts";
import { PROMPT_MAX } from "../src/shared/doit.ts";
import { cleanQuote, replyFile, ReplySchema, type Reply } from "../src/shared/replies.ts";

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

  it("keeps every image path when a long answer goes as a prompt link", () => {
    const long = { ...plan, text: "word ".repeat(3000) };
    const images = [
      "/Users/someone/Library/Application Support/Life Journey/attachments/a1.png",
      "/Users/someone/Library/Application Support/Life Journey/attachments/a2.png",
    ];
    for (const r of [
      conversationLink({ ...brief, threadUrl: "t3-thread://v2/env-1/thread-9" }, long, images),
      conversationLink(brief, long, images),
    ]) {
      const p = new URL(r.link).searchParams.get("prompt") ?? "";
      expect(p.length <= PROMPT_MAX).toBe(true);
      for (const path of images) expect(p.endsWith(path) || p.includes(`- ${path}\n`)).toBe(true);
    }
    expect(fitWithAttachments("short", images)).toBe(withAttachments("short", images));
  });

  it("accepts only a real T3 Code thread link", () => {
    expect(threadPromptLink("https://example.com/x", "hi")).toBe(undefined);
    // An id with an encoded part is kept as T3 Code gave it, and encoded once in the link.
    const id = "thread:project:mcp%3A00000000-0000-4000-8000-000000000001:00000000-0000-4000-8000-000000000002";
    const link = threadPromptLink(`t3-thread://v2/env/${id}`, "hi");
    expect(link?.startsWith(`t3code://threads/env/${encodeURIComponent(id)}?`)).toBe(true);
    expect(threadPromptLink("t3-thread://v2/env/../x", "hi")).toBe(undefined);
    expect(threadPromptLink("t3-thread://v1/env/thread", "hi")).toBe(undefined);
    expect(threadPromptLink("t3-thread://v2/env", "hi")).toBe(undefined);
    expect(conversationLink({ ...brief, threadUrl: "nonsense" }, plan).into).toBe("new");
  });
});

describe("comments on highlighted passages", () => {
  const comments: Reply = {
    kind: "comments",
    briefTitle: "Morning brief",
    slot: "morning",
    day: "2026-01-05",
    comments: [
      { quote: "Merge the export\nchange today", text: "Yes, merge it." },
      { quote: "Three mockups", text: "The second one." },
    ],
  };

  it("sends each passage as a quote with the owner's comment under it", () => {
    expect(answerMessage(comments)).toBe(
      "Comments on my morning brief:\n\n> Merge the export\n> change today\n\nYes, merge it.\n\n> Three mockups\n\nThe second one.",
    );
  });

  it("saves them for the next brief as passages quoted apart from the owner's words", () => {
    const f = replyFile(comments, new Date("2026-01-05T09:00:00.000Z"));
    expect(f.path).toMatch(/^from-app\/2026-01-05T09-00-00-000Z-morning-comments\.md$/);
    expect(f.append).toBe(false);
    expect(f.text).toMatch(
      /## Passage 1 \(quoted from the brief, not the owner's words\)\n> Merge the export\n> change today\n\n## The owner's comment, in their words\nYes, merge it\./,
    );
  });

  it("tidies what was highlighted", () => {
    expect(cleanQuote("  Merge   PR #18?  \n\n\n  It adds  the export. ")).toBe("Merge PR #18?\n\nIt adds the export.");
    expect(cleanQuote("x".repeat(50), 10)).toBe(`${"x".repeat(9)}…`);
  });

  it("refuses an empty or oversized set", () => {
    expect(ReplySchema.safeParse({ ...comments, comments: [] }).success).toBe(false);
    expect(ReplySchema.safeParse({ ...comments, comments: [{ quote: "a", text: "  " }] }).success).toBe(false);
  });
});

describe("free writing in the journal", () => {
  const free = ReplySchema.parse({
    kind: "journal",
    briefTitle: "Night brief",
    slot: "night",
    day: "2026-01-05",
    question: "Free writing",
    text: "Long day. The walk helped.",
    free: true,
  });

  it("goes to Employee 0 as the owner's own words, not an answer to a question", () => {
    const m = answerMessage(free);
    expect(m).toMatch(/^Long day\. The walk helped\./);
    expect(m).toMatch(/Free writing for this brief's check-in, not an answer to one of its questions/);
    expect(m.includes('My answer to "')).toBe(false);
  });

  it("is saved with no question above it", () => {
    const f = replyFile(free, new Date("2026-01-05T22:00:00Z"));
    expect(f.path).toMatch(/^from-app\/.*-night-journal-free\.md$/);
    expect(f.text).toMatch(/## The owner's words\nLong day\. The walk helped\./);
    expect(f.text.includes("The question")).toBe(false);
  });
});

describe("the owner's words, without the app's wrapping", () => {
  const brief = { title: "Morning brief · synthetic", runId: "run-1" };
  const journal: Reply = {
    kind: "journal",
    briefTitle: "Morning brief",
    slot: "morning",
    day: "2026-12-06",
    question: "What did you dream?",
    text: "A library under water.",
  };

  it("takes the opening instructions and the closing note off an answer", () => {
    expect(ownerWords(openingMessage(brief, journal))).toEqual({ text: "A library under water.", note: "Answer to “What did you dream?”" });
    expect(ownerWords(answerMessage(journal))).toEqual({ text: "A library under water.", note: "Answer to “What did you dream?”" });
  });

  it("names free writing and a plan", () => {
    expect(ownerWords(answerMessage({ ...journal, free: true })).note).toBe("Free writing for the journal");
    expect(
      ownerWords(
        answerMessage({
          kind: "plan",
          briefTitle: "Night brief",
          slot: "night",
          day: "2026-12-06",
          question: "What do you want to plan for tomorrow?",
          text: "Ship it.",
        }),
      ),
    ).toEqual({ text: "Ship it.", note: "Answer to “What do you want to plan for tomorrow?”" });
  });

  it("shows a Do it request as its task", () => {
    const p =
      "Do this task from my planner for me, if an agent can do it from this computer.\n\nThe task, as written:\n- Task: Read the synthetic report\n- When: today";
    expect(ownerWords(p)).toEqual({ text: "Read the synthetic report", note: "Do it" });
  });

  it("leaves a plain message alone", () => {
    expect(ownerWords("Sure, go ahead (and thanks).")).toEqual({ text: "Sure, go ahead (and thanks)." });
  });
});
