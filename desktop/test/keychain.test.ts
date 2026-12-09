// Nothing an agent or a script starts may reach the macOS Keychain: a "Safe Storage" prompt lands on the owner's
// screen. These checks read the source and the scripts, so they never launch Electron themselves.
import { describe, it } from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { expect } from "./expect.ts";
import { electronArgs, MOCK_KEYCHAIN_FLAG } from "../src/shared/agent-test.ts";

const ROOT = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const tsFiles = (dir: string): string[] =>
  readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? tsFiles(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : [],
  );

describe("the Keychain", () => {
  it("every launch helper adds the mock-keychain switch", () => {
    expect(electronArgs(".", "--agent-test")).toEqual([".", "--agent-test", MOCK_KEYCHAIN_FLAG]);
  });

  it("every npm script that starts Electron passes the switch on its command line", () => {
    const scripts = z.object({ scripts: z.record(z.string(), z.string()) }).parse(JSON.parse(read("package.json"))).scripts;
    const starting = Object.entries(scripts).filter(([, cmd]) => /(^|[\s&;])electron\s/.test(cmd));
    expect(starting.length > 0).toBe(true);
    for (const [name, cmd] of starting) expect(`${name}: ${cmd}`).toMatch(/ --use-mock-keychain\b/);
  });

  it("every Electron launch in the scripts and tests goes through electronArgs", () => {
    let launches = 0;
    for (const file of [...tsFiles("scripts"), ...tsFiles("test")]) {
      const src = read(file);
      for (const m of src.matchAll(/electron\.launch\(/g)) {
        launches++;
        // The launch's own `args:`, the first one after the call.
        const args = /args:\s*([^\n]*)/.exec(src.slice(m.index))?.[1] ?? "none";
        expect(`${file}: ${args}`).toMatch(/: electronArgs\(/);
      }
      for (const m of src.matchAll(/spawn\(ELECTRON,\s*([^,]+)/g)) {
        launches++;
        expect(`${file}: ${m[1] ?? ""}`).toMatch(/electronArgs\(/);
      }
    }
    expect(launches > 0).toBe(true);
  });

  it("the app sets the switch before anything opens a session, and never uses safeStorage", () => {
    const main = read("src/main/main.ts");
    const set = main.indexOf('app.commandLine.appendSwitch("use-mock-keychain")');
    expect(set >= 0).toBe(true);
    for (const later of ["app.whenReady(", "session.defaultSession", "session.fromPartition"]) {
      const at = main.indexOf(later);
      if (at >= 0) expect(`${later} after the switch: ${at > set}`).toBe(`${later} after the switch: true`);
    }
    for (const file of tsFiles("src")) expect(`${file}: ${/\bsafeStorage\b/.test(read(file))}`).toBe(`${file}: false`);
  });
});
