// Setup's optional desktop-app step: macOS only, opt-in, builds in desktop/
// with that folder's own dependencies, and points the app at the back office
// without ever writing a token. Fake runner and prompter; no network.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { desktopPlan, desktopSettingsPath, installDesktop, pointDesktopAt, tellDesktopWhere } from "../../scripts/setup/desktop.ts";
import type { Command } from "../../scripts/setup/runner.ts";

function temp(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "ae-desktop-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fakes(t: { after: (fn: () => void) => void }, answers: string[] = [], failOn?: string) {
  const repoDir = temp(t);
  const home = temp(t);
  mkdirSync(join(repoDir, "desktop"));
  writeFileSync(join(repoDir, "desktop", "package.json"), "{}");
  const calls: Command[] = [];
  const asked: string[] = [];
  const said: string[] = [];
  return {
    calls,
    asked,
    said,
    home,
    repoDir,
    deps: {
      run: async (c: Command) => {
        calls.push(c);
        const failed = failOn !== undefined && c.args.includes(failOn);
        return { code: failed ? 1 : 0, stdout: "", stderr: failed ? "boom" : "" };
      },
      prompt: { ask: async (q: string) => (asked.push(q), answers.shift() ?? ""), askSecret: async () => "" },
      say: (line: string) => said.push(line),
      repoDir,
      home,
      platform: "darwin" as const,
      interactive: true,
      api: "https://back-office.example.workers.dev",
    },
  };
}

test("desktop: the plan says what will happen on each platform and choice", () => {
  assert.match(desktopPlan("linux", "yes").join(" "), /macOS only/);
  assert.match(desktopPlan("darwin", "no").join(" "), /Skip/);
  assert.match(desktopPlan("darwin", "ask").join(" "), /Offer to build/);
  assert.match(desktopPlan("darwin", "yes").join(" "), /pass to Approve, Deny and answer runs/);
  assert.match(desktopPlan("darwin", "yes").join(" "), /owner key is never saved/);
});

test("desktop: skipped off macOS, with --no-desktop, without a terminal, or when the owner says no", async (t) => {
  for (const [over, answers] of [
    [{ platform: "linux" as const, choice: "yes" as const }, []],
    [{ choice: "no" as const }, []],
    [{ choice: "ask" as const, interactive: false }, []],
    [{ choice: "ask" as const }, ["n"]],
  ] as const) {
    const f = fakes(t, [...answers]);
    await installDesktop({ ...f.deps, ...over });
    assert.deepEqual(f.calls, [], JSON.stringify(over));
    assert.match(f.said.join(" "), /Skipped/);
  }
});

test("desktop: yes builds in desktop/ with its own dependencies, installs, and points the app at the back office", async (t) => {
  const f = fakes(t, ["y"]);
  await installDesktop({ ...f.deps, choice: "ask" });
  assert.equal(f.asked.length, 1);
  assert.deepEqual(
    f.calls.map((c) => [c.command, ...c.args]),
    [
      ["npm", "ci", "--no-audit", "--no-fund"],
      ["node", "node_modules/electron/install.js"],
      ["npm", "run", "install-app"],
    ],
  );
  for (const c of f.calls) assert.equal(c.cwd, join(f.repoDir, "desktop"));
  const settings: unknown = JSON.parse(readFileSync(desktopSettingsPath(f.home), "utf8"));
  assert.deepEqual(settings, {
    backOffice: "https://back-office.example.workers.dev",
    clone: f.repoDir,
    node: process.execPath,
  });
  assert.equal(statSync(desktopSettingsPath(f.home)).mode & 0o777, 0o600);
});

test("desktop: pointing the app at a back office keeps the owner's other settings and writes no token", (t) => {
  const home = temp(t);
  pointDesktopAt(home, "https://one.example");
  writeFileSync(
    desktopSettingsPath(home),
    JSON.stringify({ backOffice: "https://one.example", plannerApi: "https://planner.example/v1", launchAtLogin: true }),
  );
  pointDesktopAt(home, "https://two.example");
  const text = readFileSync(desktopSettingsPath(home), "utf8");
  assert.deepEqual(JSON.parse(text), { backOffice: "https://two.example", plannerApi: "https://planner.example/v1", launchAtLogin: true });
  assert.doesNotMatch(text, /token/i);
});

test("desktop: telling the app where its clone and Node are keeps every other setting", (t) => {
  const home = temp(t);
  pointDesktopAt(home, "https://one.example");
  tellDesktopWhere(home, { clone: "/Users/someone/agent-economy", node: "/opt/node/bin/node" });
  tellDesktopWhere(home, { clone: "/Users/someone/code/agent-economy", node: "/opt/node/bin/node" });
  assert.deepEqual(JSON.parse(readFileSync(desktopSettingsPath(home), "utf8")), {
    backOffice: "https://one.example",
    clone: "/Users/someone/code/agent-economy",
    node: "/opt/node/bin/node",
  });
  assert.equal(statSync(desktopSettingsPath(home)).mode & 0o777, 0o600);
});

test("desktop: a failed build stops with the tail of its output", async (t) => {
  const f = fakes(t, [], "install-app");
  await assert.rejects(installDesktop({ ...f.deps, choice: "yes" }), /Building and packaging it failed:\nboom/);
});
