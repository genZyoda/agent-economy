import { describe, it } from "node:test";
import { expect } from "./expect.ts";
import { back, canBack, canForward, forward, here, NAV_MAX, settle, startNav, visit, type Place } from "../src/shared/history.ts";

const at = (over: Partial<Place> = {}): Place => ({ folder: "all", calendar: false, settings: false, sessions: false, ...over });

describe("back and forward through the window", () => {
  it("walks back and forward like a browser", () => {
    let n = startNav(at());
    n = visit(n, at({ folder: "gmail" }));
    n = visit(n, at({ folder: "gmail", sel: "m1" }));
    expect(canBack(n)).toBe(true);
    expect(canForward(n)).toBe(false);
    n = back(n);
    expect(here(n)).toEqual(at({ folder: "gmail" }));
    n = back(n);
    expect(here(n)).toEqual(at());
    expect(canBack(n)).toBe(false);
    expect(back(n)).toBe(n);
    n = forward(forward(n));
    expect(here(n)).toEqual(at({ folder: "gmail", sel: "m1" }));
    expect(forward(n)).toBe(n);
  });

  it("drops the places ahead when the owner goes somewhere new after going back", () => {
    let n = visit(visit(startNav(at()), at({ folder: "x" })), at({ settings: true }));
    n = visit(back(n), at({ brief: "b1" }));
    expect(canForward(n)).toBe(false);
    expect(n.stack.map((p) => p.brief ?? p.folder)).toEqual(["all", "x", "b1"]);
  });

  it("counts the same place twice in a row once", () => {
    const n = visit(startNav(at({ sessions: true, session: "t1" })), at({ sessions: true, session: "t1" }));
    expect(n.stack).toHaveLength(1);
    expect(visit(n, at({ sessions: true, session: "t2" })).stack).toHaveLength(2);
    // With Sessions closed, which session was last picked doesn't matter.
    expect(visit(startNav(at()), at({ session: "t9" })).stack).toHaveLength(1);
  });

  it("updates the current place without a new entry when it changed on its own", () => {
    let n = visit(startNav(at()), at({ sel: "a" }));
    n = settle(n, at({ sel: "b" }));
    expect(n.stack).toHaveLength(2);
    expect(here(n)).toEqual(at({ sel: "b" }));
    expect(here(back(n))).toEqual(at());
  });

  it("keeps the latest places only", () => {
    let n = startNav(at({ sel: "0" }));
    for (let i = 1; i <= NAV_MAX + 20; i++) n = visit(n, at({ sel: String(i) }));
    expect(n.stack).toHaveLength(NAV_MAX);
    expect(here(n)?.sel).toBe(String(NAV_MAX + 20));
  });
});
