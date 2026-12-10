// "Update available": reading the kit's update files, deciding what the window
// shows, and checking the clone and Node before the Update button may run.
// Synthetic files in temporary folders only.
import { describe, it } from "node:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "./expect.ts";
import {
  availableRelease,
  checkDue,
  CHECK_INTERVAL_MS,
  RETRY_MS,
  kitCheckDue,
  confirmUpdateText,
  isNewer,
  parseLastUpdate,
  parseUpdatesFile,
  parseVersion,
  trayUpdateLabel,
  unseenResult,
  updateFailureReport,
  updateView,
} from "../src/shared/update.ts";
import { readLastUpdate, readUpdates, updateArgs, updateTarget, withNodeOnPath } from "../src/main/update.ts";
import { demoUpdate } from "../src/shared/demo.ts";

const NOW = Date.parse("2026-12-07T12:00:00Z");
const file = (latest?: unknown, extra: Record<string, unknown> = {}) => ({
  enabled: true,
  checkedAt: NOW - 1000,
  ...(latest === undefined ? {} : { latest }),
  ...extra,
});
const release = { version: "0.3.0", notes: "### Changes\n\n- Something new.", publishedAt: "2026-12-06T09:00:00Z" };

function tempHome(): { home: string; done: () => void } {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "la-update-")));
  return { home, done: () => rmSync(home, { recursive: true, force: true }) };
}

describe("versions", () => {
  it("compares X.Y.Z only", () => {
    expect(parseVersion("1.2.3")).toEqual([1, 2, 3]);
    expect(parseVersion("v0.10.0")).toEqual([0, 10, 0]);
    expect(parseVersion("1.2")).toBe(undefined);
    expect(parseVersion("1.2.3-beta.1")).toBe(undefined);
    expect(parseVersion("01.2.3")).toBe(undefined);
    expect(isNewer("0.10.0", "0.9.9")).toBe(true);
    expect(isNewer("1.0.0", "0.99.99")).toBe(true);
    expect(isNewer("0.2.0", "0.2.0")).toBe(false);
    expect(isNewer("0.1.9", "0.2.0")).toBe(false);
    expect(isNewer("garbage", "0.1.0")).toBe(false);
    expect(isNewer("0.2.0", "garbage")).toBe(false);
  });
});

describe("the kit's update files", () => {
  it("reads updates.json, and treats anything malformed as nothing known", () => {
    expect(parseUpdatesFile(file(release))?.latest?.version).toBe("0.3.0");
    expect(parseUpdatesFile(undefined)).toBe(undefined);
    expect(parseUpdatesFile("not json")).toBe(undefined);
    expect(parseUpdatesFile([])).toBe(undefined);
    // A latest that isn't a release is dropped; the rest stays.
    expect(parseUpdatesFile(file({ version: "<b>9</b>", notes: "" }))?.latest).toBe(undefined);
    expect(parseUpdatesFile(file({ version: "1.0.0", notes: 5 }))?.latest).toEqual({ version: "1.0.0", notes: "", publishedAt: "" });
    expect(parseUpdatesFile({ enabled: "yes", checkedAt: "x" })).toEqual({ enabled: true, checkedAt: 0 });
    expect(parseUpdatesFile(file({ ...release, notes: "x".repeat(30_000) }))?.latest?.notes.length).toBe(20_000);
  });

  it("reads last-update.json only when it is whole", () => {
    const ok = { ok: true, from: "0.2.0", to: "0.3.0", finishedAt: "2026-12-07T10:00:00Z", message: "Updated to 0.3.0: kit 0.3.0." };
    expect(parseLastUpdate(ok)).toEqual(ok);
    expect(parseLastUpdate({ ok: false, finishedAt: "2026-12-07T10:00:00Z", message: "Stopped." })?.ok).toBe(false);
    expect(parseLastUpdate({ ...ok, finishedAt: "yesterday" })).toBe(undefined);
    expect(parseLastUpdate({ ...ok, message: 3 })).toBe(undefined);
    expect(parseLastUpdate(null)).toBe(undefined);
  });

  it("reads both from ~/.agent-economy", () => {
    const { home, done } = tempHome();
    try {
      expect(readUpdates(home)).toBe(undefined);
      mkdirSync(join(home, ".agent-economy"));
      writeFileSync(join(home, ".agent-economy", "updates.json"), JSON.stringify(file(release)));
      writeFileSync(join(home, ".agent-economy", "last-update.json"), "{ broken");
      expect(readUpdates(home)?.latest?.version).toBe("0.3.0");
      expect(readLastUpdate(home)).toBe(undefined);
    } finally {
      done();
    }
  });
});

describe("when the app starts the kit's check", () => {
  it("when the answer is missing, or on and a day old; never when the owner turned it off", () => {
    expect(checkDue(undefined, NOW)).toBe(false);
    expect(checkDue({ enabled: true, checkedAt: NOW - 1000 }, NOW)).toBe(false);
    expect(checkDue({ enabled: true, checkedAt: NOW - CHECK_INTERVAL_MS }, NOW)).toBe(true);
    expect(checkDue({ enabled: false, checkedAt: 0 }, NOW)).toBe(false);
    // After a failed check the kit asks for a sooner retry; the app honours it either way.
    expect(checkDue({ enabled: true, checkedAt: NOW - 1000, retryAt: NOW }, NOW)).toBe(true);
    expect(checkDue({ enabled: true, checkedAt: NOW - 1000, retryAt: NOW + 1 }, NOW)).toBe(false);
    expect(checkDue({ enabled: false, checkedAt: 0, retryAt: 0 }, NOW)).toBe(false);
    // The running app starts the kit's check at those retry times too, but never twice within an hour.
    const failed = { enabled: true, checkedAt: NOW - 2 * RETRY_MS, retryAt: NOW };
    expect(kitCheckDue(failed, NOW, NOW - 2 * RETRY_MS)).toBe(true);
    expect(kitCheckDue(failed, NOW, NOW - RETRY_MS + 1)).toBe(false);
    expect(kitCheckDue({ enabled: true, checkedAt: NOW - 1000 }, NOW, 0)).toBe(false);
  });
});

describe("what the window shows", () => {
  const updates = parseUpdatesFile(file(release));

  it("a newer release, with Update only where the clone and Node check out", () => {
    expect(updateView({ updates, appVersion: "0.2.0", runnable: true })).toEqual({
      available: { version: "0.3.0", current: "0.2.0", notes: release.notes, publishedAt: release.publishedAt },
      canRun: true,
    });
    expect(updateView({ updates, appVersion: "0.2.0", runnable: false }).canRun).toBe(false);
  });

  it("nothing when the app is on it already, is newer, or the check is off", () => {
    expect(updateView({ updates, appVersion: "0.3.0", runnable: true }).available).toBe(undefined);
    expect(updateView({ updates, appVersion: "0.4.0", runnable: true }).available).toBe(undefined);
    expect(availableRelease(parseUpdatesFile(file(release, { enabled: false })), "0.2.0")).toBe(undefined);
    expect(updateView({ updates: undefined, appVersion: "0.2.0", runnable: true })).toEqual({ canRun: true });
  });

  it("while running: the version and its log, no old result", () => {
    const result = { ok: false, finishedAt: "2026-12-06T10:00:00Z", message: "Stopped." };
    const v = updateView({ updates, appVersion: "0.2.0", runnable: true, running: "0.3.0", result, log: "/x/update.log" });
    expect(v.running).toBe("0.3.0");
    expect(v.result).toBe(undefined);
    expect(v.log).toBe("/x/update.log");
    expect(trayUpdateLabel(v)).toBe("Updating to 0.3.0…");
  });

  it("after: the message, with the log only when it failed", () => {
    const failed = { ok: false, finishedAt: "2026-12-07T10:00:00Z", message: "Stopped: npm ci failed." };
    expect(updateView({ updates, appVersion: "0.2.0", runnable: true, result: failed, log: "/x/update.log" })).toMatchObject({
      result: { ok: false, message: "Stopped: npm ci failed." },
      log: "/x/update.log",
    });
    const worked = { ...failed, ok: true, message: "Updated to 0.3.0." };
    expect(updateView({ updates, appVersion: "0.3.0", runnable: true, result: worked, log: "/x/update.log" })).toEqual({
      canRun: true,
      result: { ok: true, message: "Updated to 0.3.0." },
    });
  });

  it("each update's message once", () => {
    const last = { ok: true, finishedAt: "2026-12-07T10:00:00Z", message: "Updated." };
    expect(unseenResult(last, null)).toBe(true);
    expect(unseenResult(last, "2026-12-07T09:00:00Z")).toBe(true);
    expect(unseenResult(last, "2026-12-07T10:00:00Z")).toBe(false);
    expect(unseenResult(undefined, null)).toBe(false);
  });

  it("the tray offers it, and the dialog says what will happen", () => {
    expect(trayUpdateLabel(updateView({ updates, appVersion: "0.2.0", runnable: false }))).toBe("Update available: 0.3.0…");
    expect(trayUpdateLabel({ canRun: true })).toBe(undefined);
    const { message, detail } = confirmUpdateText("0.3.0", "0.2.0");
    expect(message).toBe("Update agent-economy to 0.3.0?");
    for (const part of [/npm run update/, /migrations/, /redeploys your back office/, /reinstalls the kit/, /quits and reopens/])
      expect(detail).toMatch(part);
  });

  it("the demo's release is synthetic and newer than the app", () => {
    const demo = parseUpdatesFile(demoUpdate("0.1.0", new Date(NOW)));
    expect(availableRelease(demo, "0.1.0")?.version).toBe("0.2.0");
  });

  it("the fresh-install demo has nothing to update", () => {
    const fresh = parseUpdatesFile(demoUpdate("0.1.0", new Date(NOW), true));
    expect(fresh?.enabled).toBe(true);
    expect(availableRelease(fresh, "0.1.0")).toBe(undefined);
  });
});

describe("the clone and Node the Update button uses", () => {
  function clone(home: string, name = "agent-economy") {
    const dir = join(home, name);
    mkdirSync(join(dir, "scripts"), { recursive: true });
    writeFileSync(join(dir, "scripts", "update.ts"), "");
    writeFileSync(join(dir, "package.json"), "{}");
    const node = join(home, "bin-node");
    writeFileSync(node, "");
    return { dir, node };
  }

  it("accepts a clone inside the home folder with the update script, and an absolute Node that exists", () => {
    const { home, done } = tempHome();
    try {
      const { dir, node } = clone(home);
      const target = updateTarget({ clone: dir, node }, home);
      expect(target).toEqual({ clone: dir, node });
      if (!target) return;
      expect(updateArgs(target)).toEqual(["--experimental-strip-types", "--no-warnings", join(dir, "scripts", "update.ts"), "--yes"]);
    } finally {
      done();
    }
  });

  it("refuses empty settings, relative paths, a folder that isn't a clone, a missing Node, and a symlink out of home", () => {
    const { home, done } = tempHome();
    const { home: elsewhere, done: done2 } = tempHome();
    try {
      const { dir, node } = clone(home);
      expect(updateTarget({ clone: "", node: "" }, home)).toBe(undefined);
      expect(updateTarget({ clone: "agent-economy", node }, home)).toBe(undefined);
      expect(updateTarget({ clone: dir, node: "node" }, home)).toBe(undefined);
      expect(updateTarget({ clone: dir, node: join(home, "no-node") }, home)).toBe(undefined);
      expect(updateTarget({ clone: dir, node: home }, home)).toBe(undefined);
      mkdirSync(join(home, "not-a-clone"));
      expect(updateTarget({ clone: join(home, "not-a-clone"), node }, home)).toBe(undefined);
      const outside = clone(elsewhere);
      expect(updateTarget({ clone: outside.dir, node }, home)).toBe(undefined);
      symlinkSync(outside.dir, join(home, "link"));
      expect(updateTarget({ clone: join(home, "link"), node }, home)).toBe(undefined);
    } finally {
      done();
      done2();
    }
  });

  it("puts Node's own folder first on PATH, for npm beside it", () => {
    expect(withNodeOnPath({ PATH: "/usr/bin" }, "/opt/node/bin/node").PATH).toBe("/opt/node/bin:/usr/bin");
    expect(withNodeOnPath({}, "/opt/node/bin/node").PATH).toMatch(/^\/opt\/node\/bin:\/usr\/bin/);
  });
});

describe("reporting an update that stopped", () => {
  const failed = {
    ok: false,
    from: "0.2.0",
    to: "0.2.1",
    finishedAt: "2026-12-07T10:00:00.000Z",
    message: "Stopped: the back office wasn't updated.",
    step: "deploy",
  };
  it("reports a fault once, as a bug about updates, naming the step", () => {
    const last = parseLastUpdate(failed);
    const report = updateFailureReport(last, null);
    expect(report).toMatchObject({ kind: "bug", area: "update", source: "app", title: "Update stopped at deploy" });
    expect(report?.body).toMatch(/`deploy` step, updating from 0\.2\.0 to 0\.2\.1[\s\S]*back office wasn't updated/);
    expect(updateFailureReport(last, failed.finishedAt)).toBe(undefined);
    expect(updateFailureReport(parseLastUpdate({ ...failed, finishedAt: "2026-12-08T10:00:00.000Z" }), failed.finishedAt)?.title).toBe(
      "Update stopped at deploy",
    );
  });
  it("never reports a success, a refusal, local changes, or a record without a step", () => {
    expect(updateFailureReport(parseLastUpdate({ ...failed, ok: true }), null)).toBe(undefined);
    expect(updateFailureReport(parseLastUpdate({ ...failed, step: "confirm" }), null)).toBe(undefined);
    expect(updateFailureReport(parseLastUpdate({ ...failed, step: "local-changes" }), null)).toBe(undefined);
    const { step: _step, ...older } = failed;
    expect(updateFailureReport(parseLastUpdate(older), null)).toBe(undefined);
    expect(parseLastUpdate({ ...failed, step: "Not A Step!" })?.step).toBe(undefined);
    expect(updateFailureReport(undefined, null)).toBe(undefined);
  });
  it("still reports a failure the window already showed, until one is reported (a launch with no sign-in yet loses nothing)", () => {
    const last = parseLastUpdate(failed);
    expect(unseenResult(last, failed.finishedAt)).toBe(false);
    expect(updateFailureReport(last, null)?.title).toBe("Update stopped at deploy");
  });
  it("leaves odd versions out of the text", () => {
    expect(updateFailureReport(parseLastUpdate({ ...failed, from: "/Users/example" }), null)?.body).toMatch(/from unknown to 0\.2\.1/);
  });
});
