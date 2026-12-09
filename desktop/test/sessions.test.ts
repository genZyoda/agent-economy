import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { expect } from "./expect.ts";
import {
  briefThreads,
  companionPick,
  rankSessions,
  shownSessions,
  stateOf,
  threadGone,
  threadIdOf,
  ThreadShowSchema,
  ThreadStartSchema,
  oneBriefSession,
  viewOf,
  withSession,
  type Session,
  type SessionView,
} from "../src/shared/sessions.ts";
import { sendToThread, showThread, startThread, T3Error, type T3Runner } from "../src/main/t3.ts";
import { demoSessions } from "../src/shared/demo.ts";
import { entryHtml } from "../src/renderer/sessions.ts";

const session = (extra: Partial<Session> = {}): Session => ({
  threadId: "th_1",
  link: "",
  title: "Brief · Morning brief",
  from: { kind: "brief", briefId: "b1", briefTitle: "Morning brief" },
  createdAt: "2026-01-05T08:00:00.000Z",
  seenAt: null,
  hidden: false,
  ...extra,
});
const shown = (status: string, messages: { role: string; text: string }[], extra: Record<string, unknown> = {}) =>
  ThreadShowSchema.parse({
    thread: { threadId: "th_1", status, link: "t3-thread://v2/e/th_1", updatedAt: "2026-01-05T09:00:00.000Z", ...extra },
    messages,
  });

describe("sessions", () => {
  it("reads T3 Code's statuses in the owner's terms", () => {
    expect(stateOf("running")).toBe("working");
    expect(stateOf("completed")).toBe("done");
    expect(stateOf("failed")).toBe("trouble");
    expect(stateOf("interrupted")).toBe("trouble");
    expect(stateOf("waiting_for_input")).toBe("waiting");
  });

  it("is waiting on the owner when the agent asks for approval or ends on a question", () => {
    expect(viewOf(session(), shown("running", [], { pendingRequestCount: 1 })).state).toBe("waiting");
    const asked = viewOf(
      session(),
      shown("completed", [
        { role: "user", text: "Which one?" },
        { role: "assistant", text: "B. Tell GTM?" },
      ]),
    );
    expect(asked.state).toBe("waiting");
    const told = viewOf(
      session(),
      shown("completed", [
        { role: "user", text: "Go" },
        { role: "assistant", text: "Done." },
      ]),
    );
    expect(told.state).toBe("done");
    expect(told.messages).toEqual([
      { role: "you", text: "Go" },
      { role: "agent", text: "Done." },
    ]);
  });

  it("marks a reply unread until the owner has looked after it", () => {
    const msgs = [{ role: "assistant", text: "Done." }];
    expect(viewOf(session(), shown("completed", msgs)).unread).toBe(true);
    expect(viewOf(session({ seenAt: "2026-01-05T10:00:00.000Z" }), shown("completed", msgs)).unread).toBe(false);
  });

  it("ranks waiting on you, then stopped, then working, then done with unread first", () => {
    const ranked = rankSessions(demoSessions(new Date("2026-01-05T12:00:00Z")));
    expect(ranked.map((s) => s.state)).toEqual(["waiting", "working", "done"]);
  });

  it("takes the id T3 Code prints for a new thread, and nothing that isn't one", () => {
    expect(ThreadStartSchema.parse({ threadId: "th_9", projectId: "p", runId: "r" })).toEqual({ threadId: "th_9" });
    expect(ThreadStartSchema.safeParse({ threadId: "--model x" }).success).toBe(false);
    expect(ThreadStartSchema.parse({ thread: { threadId: "th_10", title: "t" } })).toEqual({ threadId: "th_10" });
    expect(ThreadStartSchema.safeParse({ thread: { threadId: "-x" } }).success).toBe(false);
    expect(ThreadStartSchema.safeParse({}).success).toBe(false);
  });

  it("reads the owner's own words as Markdown, like the agent's, and escapes everything", () => {
    const html = entryHtml({ role: "you", text: "> It adds the <b>export</b>.\n\nIs **last week** in?" });
    expect(html).toMatch(/<blockquote>/);
    expect(html).toMatch(/&#60;b&#62;export&#60;\/b&#62;/);
    expect(html).toMatch(/<strong>last week<\/strong>/);
    expect(/<b>/.test(html)).toBe(false);
  });
});

function fakeT3(out: string): { t3: T3Runner; calls: { args: string[]; stdin?: string }[] } {
  const calls: { args: string[]; stdin?: string }[] = [];
  return {
    calls,
    t3: async (args, stdin) => {
      calls.push({ args: [...args], stdin });
      return out;
    },
  };
}

describe("one conversation per latest brief", () => {
  const brief = (id: string, at: string) =>
    session({ threadId: `th_${id}`, from: { kind: "brief", briefId: id, briefTitle: `Brief ${id}` }, createdAt: at });
  const task = session({ threadId: "th_task", from: { kind: "task", itemId: "i1" }, createdAt: "2026-01-04T08:00:00.000Z" });
  /** What the app does to find a brief's thread: every stored session, hidden ones too. */
  const threadFor = (list: readonly Session[], briefId: string) =>
    list.find((s) => s.from.kind === "brief" && s.from.briefId === briefId)?.threadId;

  it("answering the same brief again reuses its thread and keeps one session", () => {
    const first = withSession([], brief("b1", "2026-01-05T08:00:00.000Z"));
    const again = withSession(first, brief("b1", "2026-01-05T09:00:00.000Z"));
    expect(again).toEqual(first);
  });

  it("a new brief replaces the last brief's session in the list and leaves task sessions alone", () => {
    const after = withSession([brief("b1", "2026-01-05T08:00:00.000Z"), task], brief("b2", "2026-01-06T08:00:00.000Z"));
    expect(shownSessions(after).map((s) => s.threadId)).toEqual(["th_b2", "th_task"]);
  });

  it("going back to an older brief finds its thread again and shows only that one", () => {
    let list = withSession([], brief("b1", "2026-01-05T08:00:00.000Z"));
    list = withSession(list, brief("b2", "2026-01-06T08:00:00.000Z"));
    expect(threadFor(list, "b1")).toBe("th_b1");
    list = withSession(list, brief("b1", "2026-01-07T08:00:00.000Z"));
    expect(shownSessions(list).map((s) => s.threadId)).toEqual(["th_b1"]);
    expect(list.map((s) => s.threadId)).toEqual(["th_b1", "th_b2"]);
    expect(list[0]?.createdAt).toBe("2026-01-05T08:00:00.000Z");
  });

  it("keeps only the newest replaced briefs", () => {
    let list: Session[] = [];
    for (let i = 0; i < 30; i++) list = withSession(list, brief(`b${i}`, `2026-01-05T08:${String(i).padStart(2, "0")}:00.000Z`));
    expect(shownSessions(list).map((s) => s.threadId)).toEqual(["th_b29"]);
    expect(list.length).toBe(21);
  });

  it("tidies a list saved before the rule: the newest brief listed, the rest hidden", () => {
    const saved = [
      brief("b2", "2026-01-06T08:00:00.000Z"),
      task,
      brief("b3", "2026-01-07T08:00:00.000Z"),
      brief("b1", "2026-01-05T08:00:00.000Z"),
    ];
    const tidy = oneBriefSession(saved);
    expect(shownSessions(tidy).map((s) => s.threadId)).toEqual(["th_task", "th_b3"]);
    expect(tidy.length).toBe(4);
    expect(oneBriefSession([task])).toEqual([task]);
  });
});

describe("talking to T3 Code", () => {
  it("starts a thread with the message on stdin, never as an argument", async () => {
    const { t3, calls } = fakeT3(JSON.stringify({ threadId: "th_2", projectId: "p", runId: "r" }));
    const r = await startThread(
      t3,
      { project: "/home/me/project", provider: "claudeAgent", model: "m-1" },
      "--Brief",
      "--rm -rf, the owner's words",
    );
    expect(r).toEqual({ threadId: "th_2" });
    expect(calls[0]?.args).toEqual([
      "thread",
      "start",
      "--json",
      "--title",
      "Brief",
      "--provider",
      "claudeAgent",
      "--model",
      "m-1",
      "/home/me/project",
      "-",
    ]);
    expect(calls[0]?.stdin).toBe("--rm -rf, the owner's words");
  });

  it("sends and reads only real thread ids", async () => {
    const { t3, calls } = fakeT3(JSON.stringify({ thread: { threadId: "th_1", status: "completed" }, messages: [] }));
    await sendToThread(t3, "th_1", "hello");
    expect(calls[0]?.args).toEqual(["thread", "send", "--json", "th_1", "-"]);
    expect((await showThread(t3, "th_1", 5)).thread.status).toBe("completed");
    await assert.rejects(sendToThread(t3, "--help", "x"), T3Error);
    await assert.rejects(showThread(t3, "a b", 5), T3Error);
    expect(calls).toHaveLength(2);
  });
});

describe("the floating companion", () => {
  const view = (extra: Partial<SessionView>): SessionView => ({
    threadId: "th_1",
    title: "Brief · Morning brief",
    link: "",
    from: { kind: "brief", briefId: "b1", briefTitle: "Morning brief" },
    state: "done",
    latest: "Done.",
    messages: [{ role: "agent", text: "Done." }],
    unread: true,
    updatedAt: "2026-01-05T09:00:00.000Z",
    ...extra,
  });

  it("shows a new reply once, and the one waiting on the owner first", () => {
    const ranked = rankSessions([view({ threadId: "a" }), view({ threadId: "b", state: "waiting", latest: "Which one?" })]);
    expect(companionPick(ranked, {})?.threadId).toBe("b");
    expect(companionPick(ranked, { b: "2026-01-05T09:00:00.000Z" })?.threadId).toBe("a");
    expect(companionPick(ranked, { a: "2026-01-05T09:00:00.000Z", b: "2026-01-05T09:00:00.000Z" })).toBe(undefined);
    expect(
      companionPick([view({ threadId: "a", updatedAt: "2026-01-05T10:00:00.000Z" })], { a: "2026-01-05T09:00:00.000Z" })?.threadId,
    ).toBe("a");
  });

  it("never pops up for a turn still working, a reply already read, or no words", () => {
    expect(companionPick([view({ state: "working" })], {})).toBe(undefined);
    expect(companionPick([view({ unread: false })], {})).toBe(undefined);
    expect(companionPick([view({ latest: "" })], {})).toBe(undefined);
  });
});

describe("T3 Code's thread ids", () => {
  it("takes ids with a colon, the way T3 Code makes them, and still nothing that reads as a flag", async () => {
    expect(ThreadStartSchema.safeParse({ threadId: "mcp:00000000-0000-4000-8000-000000000171" }).success).toBe(true);
    expect(ThreadStartSchema.safeParse({ threadId: ":x" }).success).toBe(false);
    expect(ThreadStartSchema.safeParse({ threadId: "-x" }).success).toBe(false);
    const { t3, calls } = fakeT3(JSON.stringify({ thread: { threadId: "mcp:1", status: "completed" }, messages: [] }));
    await sendToThread(t3, "mcp:1", "hi");
    expect(calls[0]?.args).toEqual(["thread", "send", "--json", "mcp:1", "-"]);
  });
});

// A scheduled task's thread keeps its project id encoded inside its own id
// (`mcp%3A…`); synthetic ids in the same shape.
const ENCODED = "thread:project:mcp%3A00000000-0000-4000-8000-000000000001:00000000-0000-4000-8000-000000000002";

describe("thread ids from links", () => {
  it("takes the id in a t3-thread link exactly as T3 Code gives it, never decoded", () => {
    expect(threadIdOf(`t3-thread://v2/env-1/${ENCODED}`)).toBe(ENCODED);
    expect(threadIdOf("t3-thread://v2/env-1/mcp:launch:abc123")).toBe("mcp:launch:abc123");
  });

  it("decodes the web app's link once, which carries the id URL-encoded", () => {
    expect(threadIdOf(`https://app.t3.codes/threads/env-1/${encodeURIComponent(ENCODED)}`)).toBe(ENCODED);
  });

  it("refuses anything that isn't a thread link or a thread id", () => {
    expect(threadIdOf(undefined)).toBe(undefined);
    expect(threadIdOf("https://example.com/threads/env/x")).toBe(undefined);
    expect(threadIdOf("t3-thread://v2/env/-flag")).toBe(undefined);
    expect(threadIdOf("t3-thread://v2/env/a/b")).toBe(undefined);
    expect(threadIdOf("https://app.t3.codes/threads/env/%E0%A4%A")).toBe(undefined);
  });

  it("keeps an encoded id through the session schema and on to the command line unchanged", async () => {
    const calls: (readonly string[])[] = [];
    const t3: T3Runner = async (args) => {
      calls.push(args);
      return "{}";
    };
    await sendToThread(t3, ENCODED, "hello");
    expect(calls[0]?.at(-2)).toBe(ENCODED);
    expect(ThreadStartSchema.parse({ threadId: ENCODED }).threadId).toBe(ENCODED);
  });
});

describe("where a brief answer goes", () => {
  it("tries the brief's conversation, then the brief's own thread, each once", () => {
    expect(briefThreads("th_1", `t3-thread://v2/env/${ENCODED}`)).toEqual(["th_1", ENCODED]);
    expect(briefThreads(ENCODED, `t3-thread://v2/env/${ENCODED}`)).toEqual([ENCODED]);
    expect(briefThreads(undefined, `t3-thread://v2/env/${ENCODED}`)).toEqual([ENCODED]);
    expect(briefThreads(undefined, undefined)).toEqual([]);
  });

  it("knows T3 Code's words for a thread that isn't there", () => {
    expect(threadGone(`Thread ${ENCODED} was not found.`)).toBe(true);
    expect(threadGone(`Thread ${ENCODED} is no longer available.`)).toBe(true);
    expect(threadGone("T3 Code isn't running. Open it and try again.")).toBe(false);
  });
});
