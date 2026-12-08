import { describe, it } from "node:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "./expect.ts";
import { adoptFolder, heldByRunningCopy, migrateFrom, PREVIOUS_NAMES, RENAMED_FROM } from "../src/main/migrate.ts";

function dirs() {
  const base = mkdtempSync(join(tmpdir(), "la-migrate-"));
  const from = join(base, "Life Queue");
  const to = join(base, "Life Journey");
  mkdirSync(from);
  mkdirSync(to);
  return { from, to };
}

/** A synthetic "Life Alert" folder as the app left it: a 0700 folder, 0600 sign-ins, settings, a subfolder and Chromium's stale lock. */
function alertFolder() {
  const base = mkdtempSync(join(tmpdir(), "lj-adopt-"));
  const from = join(base, "Life Alert");
  const to = join(base, "Life Journey");
  mkdirSync(from, { mode: 0o700 });
  writeFileSync(join(from, "tokens.json"), JSON.stringify({ backOffice: { accessToken: "synthetic" } }), { mode: 0o600 });
  writeFileSync(join(from, "settings.json"), JSON.stringify({ backOffice: "https://bo.example", launchAtLogin: true }), { mode: 0o600 });
  writeFileSync(join(from, "sessions.json"), "[]", { mode: 0o600 });
  mkdirSync(join(from, "attachments"), { mode: 0o700 });
  writeFileSync(join(from, "attachments", "a.png"), "png");
  symlinkSync(`${hostname()}-999999`, join(from, "SingletonLock"));
  return { base, from, to };
}

const dead = () => false;
const mode = (p: string) => statSync(p).mode & 0o777;

describe("adopting the Life Alert folder", () => {
  it("is the name just before this one", () => {
    expect(RENAMED_FROM).toBe("Life Alert");
  });

  it("renames the whole folder when the new one doesn't exist yet, so sign-ins and their modes come along", () => {
    const { from, to } = alertFolder();
    expect(adoptFolder(from, to, { alive: dead })).toEqual({ kind: "renamed" });
    expect(existsSync(from)).toBe(false);
    expect(JSON.parse(readFileSync(join(to, "tokens.json"), "utf8"))).toEqual({ backOffice: { accessToken: "synthetic" } });
    expect(mode(to)).toBe(0o700);
    expect(mode(join(to, "tokens.json"))).toBe(0o600);
    expect(readFileSync(join(to, "attachments", "a.png"), "utf8")).toBe("png");
    // Second launch: nothing left to adopt.
    expect(adoptFolder(from, to, { alive: dead })).toEqual({ kind: "none" });
  });

  it("still renames when the new folder exists but is empty, as Electron leaves it once its path is asked for", () => {
    const { from, to } = alertFolder();
    mkdirSync(to, { mode: 0o755 });
    expect(adoptFolder(from, to, { alive: dead })).toEqual({ kind: "renamed" });
    expect(mode(to)).toBe(0o700);
    expect(mode(join(to, "tokens.json"))).toBe(0o600);
  });

  it("merges into a new folder setup already wrote to, never replacing what is there, once", () => {
    const { from, to } = alertFolder();
    mkdirSync(to, { mode: 0o700 });
    writeFileSync(join(to, "settings.json"), JSON.stringify({ clone: "/synthetic/clone", backOffice: "https://new.example" }));
    writeFileSync(join(to, "sessions.json"), '[{"id":"kept"}]');
    const result = adoptFolder(from, to, { alive: dead });
    expect(result).toMatchObject({ kind: "merged" });
    expect(JSON.parse(readFileSync(join(to, "settings.json"), "utf8"))).toEqual({
      backOffice: "https://new.example",
      launchAtLogin: true,
      clone: "/synthetic/clone",
    });
    expect(mode(join(to, "settings.json"))).toBe(0o600);
    expect(mode(join(to, "tokens.json"))).toBe(0o600);
    expect(readFileSync(join(to, "sessions.json"), "utf8")).toBe('[{"id":"kept"}]');
    expect(existsSync(join(to, "attachments", "a.png"))).toBe(true);
    // The stale lock is a symlink: left where it was, never followed or moved.
    expect(existsSync(join(to, "SingletonLock"))).toBe(false);
    expect(readlinkSync(join(from, "SingletonLock"))).toBe(`${hostname()}-999999`);
    // The marker stops a second run, even if the old folder changes.
    writeFileSync(join(from, "outbox.json"), "[]");
    expect(adoptFolder(from, to, { alive: dead })).toEqual({ kind: "none" });
    expect(existsSync(join(to, "outbox.json"))).toBe(false);
  });

  it("removes the old folder when everything in it came over", () => {
    const base = mkdtempSync(join(tmpdir(), "lj-adopt-"));
    const from = join(base, "Life Alert");
    const to = join(base, "Life Journey");
    mkdirSync(from);
    mkdirSync(to);
    writeFileSync(join(from, "settings.json"), "{}");
    writeFileSync(join(from, "tokens.json"), "{}", { mode: 0o600 });
    writeFileSync(join(to, "settings.json"), JSON.stringify({ clone: "/synthetic/clone" }));
    expect(adoptFolder(from, to, { alive: dead })).toEqual({ kind: "merged", moved: ["settings.json", "tokens.json"], kept: [] });
    expect(existsSync(from)).toBe(false);
  });

  it("leaves both alone while the old app is still running from that folder", () => {
    const { from, to } = alertFolder();
    expect(adoptFolder(from, to, { alive: (pid) => pid === 999999 })).toMatchObject({ kind: "skipped" });
    expect(existsSync(join(from, "tokens.json"))).toBe(true);
    expect(existsSync(to)).toBe(false);
  });

  it("reads the lock only as this machine's live process", () => {
    const { from } = alertFolder();
    expect(heldByRunningCopy(from, () => true)).toBe(true);
    expect(heldByRunningCopy(from, () => true, "another-host")).toBe(false);
    expect(heldByRunningCopy(from, dead)).toBe(false);
    expect(heldByRunningCopy(join(from, "attachments"), () => true)).toBe(false);
  });

  it("never follows a symlinked folder, either side", () => {
    const { base, from, to } = alertFolder();
    const linked = join(base, "Linked");
    symlinkSync(from, linked);
    expect(adoptFolder(linked, to, { alive: dead })).toMatchObject({ kind: "skipped" });
    expect(existsSync(to)).toBe(false);
    const elsewhere = join(base, "elsewhere");
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, to);
    expect(adoptFolder(from, to, { alive: dead })).toMatchObject({ kind: "skipped" });
    expect(lstatSync(to).isSymbolicLink()).toBe(true);
    expect(existsSync(join(from, "tokens.json"))).toBe(true);
  });

  it("leaves a folder that belongs to another user", () => {
    const { from, to } = alertFolder();
    expect(adoptFolder(from, to, { alive: dead, uid: statSync(from).uid + 1 })).toMatchObject({ kind: "skipped" });
    expect(existsSync(to)).toBe(false);
  });

  it("does nothing when there was never a Life Alert", () => {
    const base = mkdtempSync(join(tmpdir(), "lj-adopt-"));
    expect(adoptFolder(join(base, "Life Alert"), join(base, "Life Journey"))).toEqual({ kind: "none" });
  });
});

describe("moving over from Life Queue", () => {
  it("knows the earlier name", () => {
    expect(PREVIOUS_NAMES.includes("Life Queue")).toBe(true);
  });

  it("copies settings and local state once, and never the Keychain-encrypted sign-ins", () => {
    const { from, to } = dirs();
    writeFileSync(join(from, "settings.json"), JSON.stringify({ backOffice: "https://bo.example", plannerApi: "https://p.example/v1" }));
    writeFileSync(join(from, "local.json"), JSON.stringify({ done: { a: "2026-01-15" }, later: {} }));
    writeFileSync(join(from, "tokens.bin"), "encrypted");
    expect(migrateFrom([from], to)).toEqual(["settings.json", "local.json"]);
    expect(JSON.parse(readFileSync(join(to, "settings.json"), "utf8"))).toEqual({
      backOffice: "https://bo.example",
      plannerApi: "https://p.example/v1",
    });
    expect(existsSync(join(to, "tokens.bin"))).toBe(false);
    // Second launch: nothing again, even if the old folder changed.
    writeFileSync(join(from, "checkins.json"), "{}");
    expect(migrateFrom([from], to)).toEqual([]);
    expect(existsSync(join(to, "checkins.json"))).toBe(false);
  });

  it("keeps what is already set under the new name, such as the address setup wrote", () => {
    const { from, to } = dirs();
    writeFileSync(join(from, "settings.json"), JSON.stringify({ backOffice: "https://old.example", plannerApi: "https://p.example/v1" }));
    writeFileSync(join(to, "settings.json"), JSON.stringify({ backOffice: "https://new.example" }));
    writeFileSync(join(from, "local.json"), "{}");
    writeFileSync(join(to, "local.json"), JSON.stringify({ done: {}, later: { x: "y" } }));
    migrateFrom([from], to);
    expect(JSON.parse(readFileSync(join(to, "settings.json"), "utf8"))).toEqual({
      backOffice: "https://new.example",
      plannerApi: "https://p.example/v1",
    });
    expect(JSON.parse(readFileSync(join(to, "local.json"), "utf8"))).toEqual({ done: {}, later: { x: "y" } });
  });

  it("does nothing on a fresh install", () => {
    const { to } = dirs();
    expect(migrateFrom([join(to, "..", "nowhere")], to)).toEqual([]);
  });
});
