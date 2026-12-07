import { describe, it } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "./expect.ts";
import { migrateFrom, PREVIOUS_NAMES } from "../src/main/migrate.ts";

function dirs() {
  const base = mkdtempSync(join(tmpdir(), "la-migrate-"));
  const from = join(base, "Life Queue");
  const to = join(base, "Life Alert");
  mkdirSync(from);
  mkdirSync(to);
  return { from, to };
}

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
