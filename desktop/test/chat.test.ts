import { describe, it } from "node:test";
import { expect } from "./expect.ts";
import { chatEntries, chatState, PENDING_MS, pendingFor, stillPending } from "../src/shared/chat.ts";
import type { SessionView } from "../src/shared/sessions.ts";

const view = (messages: SessionView["messages"], state: SessionView["state"] = "done"): SessionView => ({
  threadId: "th_1",
  title: "Brief · Morning brief",
  link: "",
  from: { kind: "brief", briefId: "b1", briefTitle: "Morning brief" },
  state,
  latest: "",
  messages,
  unread: false,
  updatedAt: "2026-12-06T10:00:00.000Z",
});
const NOW = 1_000_000;

describe("the chat between a send and T3 Code showing it", () => {
  it("keeps a sent message on screen until T3 Code shows it, then shows it once", () => {
    const sent = [{ text: "Synthetic follow-up", at: NOW, prior: 0 }];
    const before = view([{ role: "agent", text: "Hi." }]);
    expect(stillPending(before, sent, NOW + 500)).toHaveLength(1);
    expect(chatEntries(before, sent).map((e) => [e.role, e.text, !!e.pending])).toEqual([
      ["agent", "Hi.", false],
      ["you", "Synthetic follow-up", true],
    ]);
    const after = view(
      [
        { role: "agent", text: "Hi." },
        { role: "you", text: "Synthetic follow-up" },
      ],
      "working",
    );
    const left = stillPending(after, sent, NOW + 3000);
    expect(left).toHaveLength(0);
    expect(chatEntries(after, left).filter((e) => e.role === "you")).toHaveLength(1);
  });

  it("matches the same words sent twice by count", () => {
    const sent = [
      { text: "ok", at: NOW, prior: 0 },
      { text: "ok", at: NOW + 10, prior: 0 },
    ];
    expect(stillPending(view([{ role: "you", text: "ok" }]), sent, NOW + 20)).toEqual([{ text: "ok", at: NOW + 10, prior: 0 }]);
  });

  it("keeps a repeat of an earlier message until the new copy shows", () => {
    const before = view([
      { role: "you", text: "yes" },
      { role: "agent", text: "Shall I continue?" },
    ]);
    const sent = [pendingFor(before, "yes", NOW)];
    expect(sent[0]?.prior).toBe(1);
    expect(stillPending(before, sent, NOW + 100)).toHaveLength(1);
    expect(chatState(before, sent)).toBe("working");
    const after = view([...before.messages, { role: "you", text: "yes" }], "working");
    expect(stillPending(after, sent, NOW + 3000)).toHaveLength(0);
  });

  it("matches an answer T3 Code shows wrapped in the app's instructions", () => {
    const wrapped = 'A library under water.\n\n(My answer to "What did you dream?". Keep it with this brief\'s journal.)';
    expect(stillPending(view([{ role: "you", text: wrapped }]), [{ text: wrapped, at: NOW, prior: 0 }], NOW)).toHaveLength(0);
  });

  it("stops holding a message T3 Code never showed after a while", () => {
    expect(stillPending(view([]), [{ text: "lost", at: NOW, prior: 0 }], NOW + PENDING_MS + 1)).toHaveLength(0);
  });

  it("reads as working while a message waits, or the owner spoke last", () => {
    expect(chatState(view([{ role: "agent", text: "Done." }]), [{ text: "x", at: NOW, prior: 0 }])).toBe("working");
    expect(chatState(view([{ role: "you", text: "x" }]), [])).toBe("working");
    expect(chatState(view([{ role: "agent", text: "Done." }]), [])).toBe("done");
  });
});

describe("chat entries", () => {
  it("joins consecutive agent messages into one reply and marks it streaming while T3 Code is busy", () => {
    const e = chatEntries(
      view(
        [
          { role: "you", text: "Go" },
          { role: "agent", text: "**Got it.**" },
          { role: "agent", text: "- one\n- tw" },
        ],
        "working",
      ),
      [],
    );
    expect(e).toEqual([
      { role: "you", text: "Go" },
      { role: "agent", text: "**Got it.**\n\n- one\n- tw", streaming: true },
    ]);
  });

  it("shows the owner's words with what they answered, not the app's wrapping", () => {
    const [first] = chatEntries(
      view([
        { role: "you", text: 'Ship it.\n\n(My answer to "What do you want to plan for tomorrow?". Keep it as my plan for tomorrow.)' },
      ]),
      [],
    );
    expect(first).toEqual({ role: "you", text: "Ship it.", note: "Answer to “What do you want to plan for tomorrow?”" });
  });
});
