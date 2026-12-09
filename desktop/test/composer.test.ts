import { describe, it } from "node:test";
import { expect } from "./expect.ts";
import { atBottom, canSend, enterAction, hasMarkdown, type EnterKey } from "../src/shared/composer.ts";
import { previewHtml, sendable } from "../src/renderer/composer.ts";

const key = (over: Partial<EnterKey> = {}): EnterKey => ({
  key: "Enter",
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ctrlKey: false,
  isComposing: false,
  ...over,
});

describe("Enter in a message box", () => {
  it("sends on Enter and on ⌘/Ctrl+Enter", () => {
    expect(enterAction(key())).toBe("send");
    expect(enterAction(key({ metaKey: true }))).toBe("send");
    expect(enterAction(key({ ctrlKey: true }))).toBe("send");
  });

  it("is a new line with Shift or Option", () => {
    expect(enterAction(key({ shiftKey: true }))).toBe("newline");
    expect(enterAction(key({ altKey: true }))).toBe("newline");
  });

  it("never sends while an input method is picking a word", () => {
    expect(enterAction(key({ isComposing: true }))).toBe("none");
    expect(enterAction(key({ keyCode: 229 }))).toBe("none");
    expect(enterAction(key({ isComposing: true, metaKey: true }))).toBe("none");
  });

  it("keeps Enter as a new line in free writing, where only ⌘↩ sends", () => {
    expect(enterAction(key(), true)).toBe("newline");
    expect(enterAction(key({ metaKey: true }), true)).toBe("send");
  });

  it("leaves other keys alone", () => {
    expect(enterAction(key({ key: "a" }))).toBe("none");
  });
});

describe("whether Send can be pressed", () => {
  it("needs words, or an image where images go alone", () => {
    expect(canSend("")).toBe(false);
    expect(canSend("   \n\t ")).toBe(false);
    expect(canSend("hi")).toBe(true);
    expect(canSend("", 1)).toBe(true);
    expect(canSend("", 1, false)).toBe(false);
  });

  it("says the same for each kind of box", () => {
    expect(sendable("chat", " ", 0)).toBe(false);
    expect(sendable("chat", "", 2)).toBe(true);
    expect(sendable("words", "", 2)).toBe(false);
    expect(sendable("words", "ok")).toBe(true);
    // An empty Ask asks for a rundown.
    expect(sendable("any", "")).toBe(true);
  });
});

describe("the live preview", () => {
  it("shows only when what's typed has Markdown in it", () => {
    expect(hasMarkdown("just words, and a question?")).toBe(false);
    expect(hasMarkdown("some **bold**")).toBe(true);
    expect(hasMarkdown("a `code` span")).toBe(true);
    expect(hasMarkdown("- a list")).toBe(true);
    expect(hasMarkdown("1. first")).toBe(true);
    expect(hasMarkdown("> a quote")).toBe(true);
    expect(hasMarkdown("[label](https://example.com)")).toBe(true);
    expect(previewHtml("plain")).toBe("");
  });

  it("draws through the one reader, escaped, and closes what's still being typed", () => {
    expect(previewHtml("some **bold** and <b>tags</b>")).toMatch(/<strong>bold<\/strong>/);
    expect(previewHtml("some **bold** and <b>tags</b>")).toMatch(/&#60;b&#62;/);
    // Half typed: the bold isn't closed yet, and no raw ** shows.
    expect(previewHtml("half **typ")).toMatch(/<strong>typ<\/strong>/);
  });
});

describe("following a conversation", () => {
  it("counts the end, or within a line of it, as reading the newest", () => {
    expect(atBottom({ scrollTop: 600, clientHeight: 400, scrollHeight: 1000 })).toBe(true);
    expect(atBottom({ scrollTop: 570, clientHeight: 400, scrollHeight: 1000 })).toBe(true);
    expect(atBottom({ scrollTop: 300, clientHeight: 400, scrollHeight: 1000 })).toBe(false);
    expect(atBottom({ scrollTop: 590, clientHeight: 400, scrollHeight: 1000 }, 2)).toBe(false);
  });
});
