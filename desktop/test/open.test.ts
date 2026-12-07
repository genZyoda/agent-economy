import { describe, it } from "node:test";
import { expect } from "./expect.ts";
import { threadOpenLink, threadPromptLink } from "../src/shared/conversation.ts";
import { externalTarget, openFailedMessage, openLink } from "../src/shared/open.ts";

// Synthetic ids, shaped like T3 Code's: an environment uuid and a thread id with colons.
const ENV = "00000000-0000-4000-8000-000000000001";
const THREAD = "mcp:launch:abc123";
const THREAD_URL = `t3-thread://v2/${ENV}/${THREAD}`;

describe("T3 Code thread links become T3 Code's own deep link", () => {
  it("turns t3-thread://v2/<env>/<thread> into t3code://threads/<env>/<thread>", () => {
    const link = threadOpenLink(THREAD_URL);
    // Each id is encoded once, as T3 Code's own links do; T3 Code decodes it back to the id.
    expect(link).toBe(`t3code://threads/${ENV}/${encodeURIComponent(THREAD)}`);
    const u = new URL(link ?? "");
    expect(u.protocol).toBe("t3code:");
    expect(u.host).toBe("threads");
    expect(u.pathname).toBe(`/${ENV}/${encodeURIComponent(THREAD)}`);
    expect(decodeURIComponent(u.pathname.split("/")[2] ?? "")).toBe(THREAD);
    expect(u.search).toBe("");
  });

  it("keeps an id that holds an encoded part exactly, encoded once more in the link", () => {
    const kept = "thread:project:mcp%3A00000000-0000-4000-8000-000000000002";
    const u = new URL(threadOpenLink(`t3-thread://v2/${ENV}/${kept}`) ?? "");
    expect(decodeURIComponent(u.pathname.split("/")[2] ?? "")).toBe(kept);
  });

  it("keeps the prompt link on the same path", () => {
    const u = new URL(threadPromptLink(THREAD_URL, "hello") ?? "");
    expect(`${u.protocol}//${u.host}${u.pathname}`).toBe(threadOpenLink(THREAD_URL));
    expect(u.searchParams.get("prompt")).toBe("hello");
  });

  it("refuses anything that isn't a well-formed thread link", () => {
    for (const bad of [
      "https://example.com/x",
      "t3-thread://v1/env/thread",
      "t3-thread://v2/env",
      "t3-thread://v2/env/thread/extra",
      "t3-thread://v2/env/../x",
      "t3-thread://v2/env/thread?prompt=x",
      "nonsense",
    ])
      expect(threadOpenLink(bad)).toBe(undefined);
  });
});

describe("what the window opens", () => {
  it("opens web addresses in the browser as they are", () => {
    expect(externalTarget("https://example.com/pr/1")).toEqual({ link: "https://example.com/pr/1", app: "browser" });
  });

  it("opens thread links in T3 Code, never as t3-thread://", () => {
    expect(externalTarget(THREAD_URL)).toEqual({ link: threadOpenLink(THREAD_URL), app: "t3code" });
  });

  it("opens nothing else", () => {
    for (const bad of ["file:///etc/passwd", "javascript:alert(1)", "t3code://new?prompt=x", "t3-thread://v1/a/b", "mailto:a@example.com"])
      expect(externalTarget(bad)).toBe(undefined);
  });
});

describe("a link that doesn't open is never a silent failure", () => {
  const io = (opens: boolean) => {
    const calls: { opened: string[]; copied: string[] } = { opened: [], copied: [] };
    return {
      calls,
      io: {
        open: async (link: string) => {
          calls.opened.push(link);
          if (!opens) throw new Error("No application knows how to open the URL");
        },
        copy: (text: string) => void calls.copied.push(text),
      },
    };
  };

  it("hands the system T3 Code's deep link for a thread, and copies nothing when it opens", async () => {
    const { calls, io: x } = io(true);
    expect(await openLink(THREAD_URL, x)).toEqual({ ok: true });
    expect(calls.opened).toEqual([threadOpenLink(THREAD_URL)]);
    expect(calls.copied).toEqual([]);
  });

  it("copies the thread link and says so when T3 Code doesn't open", async () => {
    const { calls, io: x } = io(false);
    const r = await openLink(THREAD_URL, x);
    expect(r.ok).toBe(false);
    expect(r.message).toBe("T3 Code didn't open the thread, so the link is on your clipboard.");
    expect(calls.copied).toEqual([THREAD_URL]);
  });

  it("copies a web link and says so when the browser doesn't open", async () => {
    const { calls, io: x } = io(false);
    const r = await openLink("https://example.com/a", x);
    expect(r.message).toBe(openFailedMessage("browser", true));
    expect(calls.copied).toEqual(["https://example.com/a"]);
  });

  it("refuses a link it won't open with a message, without opening or copying it", async () => {
    const { calls, io: x } = io(true);
    const r = await openLink("file:///Applications/Some.app", x);
    expect(r.ok).toBe(false);
    expect(r.message).toBe("That link can't be opened from here.");
    expect(calls.opened).toEqual([]);
    expect(calls.copied).toEqual([]);
  });
});
