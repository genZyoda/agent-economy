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
    expect(ownerPageNavigation(ORIGIN, "https://backoffice.example/login?returnTo=%2F")).toBe("stay");
    expect(ownerPageNavigation(ORIGIN, "https://backoffice.example/more")).toBe("stay");
    expect(ownerPageNavigation(ORIGIN, "https://example.com/pull/1")).toBe("browser");
    expect(ownerPageNavigation(ORIGIN, "http://example.com/")).toBe("browser");
  });

  it("treats a look-alike origin as somewhere else", () => {
    expect(ownerPageNavigation(ORIGIN, "https://backoffice.example.evil.example/")).toBe("browser");
    expect(ownerPageNavigation(ORIGIN, "http://backoffice.example/")).toBe("browser");
    expect(ownerPageNavigation(ORIGIN, "https://backoffice.example:8443/")).toBe("browser");
  });

  it("drops anything that isn't a web address", () => {
    expect(ownerPageNavigation(ORIGIN, "file:///etc/passwd")).toBe("drop");
    expect(ownerPageNavigation(ORIGIN, "javascript:alert(1)")).toBe("drop");
    expect(ownerPageNavigation(ORIGIN, "t3code://new")).toBe("drop");
    expect(ownerPageNavigation(ORIGIN, "not a url")).toBe("drop");
  });

  it("reads the session from where the window landed", () => {
    expect(sessionFromLanding(ORIGIN, "https://backoffice.example/")).toBe(true);
    expect(sessionFromLanding(ORIGIN, "https://backoffice.example/login?returnTo=%2F")).toBe(false);
    expect(sessionFromLanding(ORIGIN, "https://backoffice.example/history")).toBe(undefined);
    expect(sessionFromLanding(ORIGIN, "https://example.com/")).toBe(undefined);
  });
});
