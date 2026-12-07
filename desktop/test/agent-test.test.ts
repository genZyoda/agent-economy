import { describe, it } from "node:test";
import { expect } from "./expect.ts";
import {
  agentTestRefusals,
  isLocalAddress,
  localOnlyFetch,
  parseHandOffs,
  strictlyInside,
  type AgentTestSetup,
} from "../src/shared/agent-test.ts";

const ok: AgentTestSetup = {
  packaged: false,
  dataDir: "/private/var/folders/xy/T/la-agent-1/data",
  tempRoot: "/private/var/folders/xy/T",
  home: "/private/var/folders/xy/T/la-agent-1/home",
  backOffice: "http://127.0.0.1:8787",
  plannerApi: "",
};

describe("agent test mode", () => {
  it("starts with a throwaway data folder, a throwaway HOME and a local back office", () => {
    expect(agentTestRefusals(ok)).toEqual([]);
    expect(agentTestRefusals({ ...ok, backOffice: "http://localhost:9000", plannerApi: "http://[::1]:9001/v1" })).toEqual([]);
    // No back office at all (synthetic briefs only) is fine; a real one never is.
    expect(agentTestRefusals({ ...ok, backOffice: "" })).toEqual([]);
  });

  it("refuses a back office that isn't on this machine", () => {
    for (const backOffice of [
      "https://agent-economy.example.workers.dev",
      "http://192.168.1.20:8787",
      "http://127.0.0.1.example.com",
      "http://user@127.0.0.1:8787",
      "file:///etc/passwd",
      "not a url",
    ]) {
      const refused = agentTestRefusals({ ...ok, backOffice });
      expect(refused).toHaveLength(1);
      expect(refused[0]).toMatch(/back office/);
    }
  });

  it("refuses a planner that isn't on this machine", () => {
    expect(agentTestRefusals({ ...ok, plannerApi: "https://planner.example.com/v1" })[0]).toMatch(/planner/);
  });

  it("refuses without a data folder, or with one outside the temp folder", () => {
    expect(agentTestRefusals({ ...ok, dataDir: undefined })[0]).toMatch(/--data-dir/);
    for (const dataDir of [
      "/Users/someone/Library/Application Support/Life Alert",
      "/private/var/folders/xy/T",
      "/private/var/folders/xy/Temp-other/data",
    ])
      expect(agentTestRefusals({ ...ok, dataDir })[0]).toMatch(/throwaway folder inside the system temp folder/);
  });

  it("refuses the real HOME and the packaged app", () => {
    expect(agentTestRefusals({ ...ok, home: "/Users/someone" })[0]).toMatch(/HOME/);
    expect(agentTestRefusals({ ...ok, packaged: true })[0]).toMatch(/installed app/);
  });

  it("tells local addresses from everything else", () => {
    expect(isLocalAddress("http://127.0.0.1:1/x")).toBe(true);
    expect(isLocalAddress("https://localhost/")).toBe(true);
    expect(isLocalAddress("ws://127.0.0.1:9229")).toBe(true);
    expect(isLocalAddress("http://localhost.example.com/")).toBe(false);
    expect(isLocalAddress("t3-thread://v2/x/y")).toBe(false);
    expect(isLocalAddress("http://0.0.0.0:80/")).toBe(false);
  });

  it("only counts paths strictly inside", () => {
    expect(strictlyInside("/tmp/a/b", "/tmp/a")).toBe(true);
    expect(strictlyInside("/tmp/a", "/tmp/a")).toBe(false);
    expect(strictlyInside("/tmp/ab", "/tmp/a")).toBe(false);
    expect(strictlyInside("/tmp/a/../b", "/tmp/a")).toBe(false);
    expect(strictlyInside("relative/a", "/tmp")).toBe(false);
  });

  it("fails requests off this machine before they leave", async () => {
    const asked: string[] = [];
    const fake: typeof fetch = async (input) => {
      asked.push(String(input));
      return new Response("ok");
    };
    const f = localOnlyFetch(fake);
    expect(await (await f("http://127.0.0.1:8787/v1/health")).text()).toBe("ok");
    let refused = "";
    await f(new URL("https://api.example.com/v1")).catch((e: unknown) => (refused = e instanceof Error ? e.message : ""));
    expect(refused).toMatch(/refused a request off this machine/);
    expect(asked).toEqual(["http://127.0.0.1:8787/v1/health"]);
  });

  it("reads the hand-off log and skips torn lines", () => {
    const log = [
      JSON.stringify({ at: "2026-01-01T00:00:00.000Z", kind: "open", url: "https://example.com/a" }),
      '{"kind":"reveal","pa',
      JSON.stringify({ kind: "clipboard", text: "hi" }),
      JSON.stringify({ kind: "unknown" }),
      "",
    ].join("\n");
    expect(parseHandOffs(log)).toEqual([
      { kind: "open", url: "https://example.com/a" },
      { kind: "clipboard", text: "hi" },
    ]);
  });
});
