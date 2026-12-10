import { describe, it } from "node:test";
import { expect } from "./expect.ts";
import { ownerPageNavigation, ownerPageUrl, sessionFromLanding } from "../src/shared/owner-page.ts";

const ORIGIN = "https://backoffice.example";

describe("the owner page window", () => {
  it("opens the back office's own front page", () => {
    expect(ownerPageUrl(ORIGIN)).toBe("https://backoffice.example/");
    expect(ownerPageUrl("https://backoffice.example/")).toBe("https://backoffice.example/");
    expect(ownerPageUrl("http://127.0.0.1:8787")).toBe("http://127.0.0.1:8787/");
  });

  it("keeps the back office's pages in the window and sends every other web address to the browser", () => {
    expect(ownerPageNavigation(ORIGIN, "https://backoffice.example/login?returnTo=%2F")).toEqual({ where: "stay" });
    expect(ownerPageNavigation(ORIGIN, "https://backoffice.example/more")).toEqual({ where: "stay" });
    expect(ownerPageNavigation(ORIGIN, "https://example.com/pull/1")).toEqual({ where: "open", link: "https://example.com/pull/1" });
    expect(ownerPageNavigation(ORIGIN, "http://example.com/")).toEqual({ where: "open", link: "http://example.com/" });
  });

  it("treats a look-alike origin as somewhere else", () => {
    for (const url of ["https://backoffice.example.evil.example/", "http://backoffice.example/", "https://backoffice.example:8443/"])
      expect(ownerPageNavigation(ORIGIN, url)).toEqual({ where: "open", link: url });
  });

  it("hands a run's T3 Code thread link back as the t3-thread link main opens in T3 Code", () => {
    expect(ownerPageNavigation(ORIGIN, "t3code://threads/local/thread-1")).toEqual({
      where: "open",
      link: "t3-thread://v2/local/thread-1",
    });
    // The page encodes each id the way T3 Code does (worker/src/models/approval.ts); an id that keeps a %3A survives.
    expect(ownerPageNavigation(ORIGIN, "t3code://threads/env%2E1/abc%253Adef")).toEqual({
      where: "open",
      link: "t3-thread://v2/env.1/abc%3Adef",
    });
  });

  it("drops anything main doesn't open, a malformed thread link included", () => {
    for (const url of [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "t3code://new",
      "t3code://new?prompt=hi",
      "t3code://threads/local/thread-1?prompt=hi",
      "t3code://threads/local/a%2Fb",
      "t3code://threads/local/%E0%A4%A",
      "not a url",
    ])
      expect(ownerPageNavigation(ORIGIN, url)).toEqual({ where: "drop" });
  });

  it("reads the session from where the window landed", () => {
    expect(sessionFromLanding(ORIGIN, "https://backoffice.example/")).toBe(true);
    expect(sessionFromLanding(ORIGIN, "https://backoffice.example/login?returnTo=%2F")).toBe(false);
    expect(sessionFromLanding(ORIGIN, "https://backoffice.example/history")).toBe(undefined);
    expect(sessionFromLanding(ORIGIN, "https://example.com/")).toBe(undefined);
  });
});
