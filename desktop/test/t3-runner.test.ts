import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { T3Error, T3Unreachable, t3Runner } from "../src/main/t3.ts";

/** A stand-in `t3` that prints `stderr` and fails, as the real one does when something goes wrong. */
function fakeT3(dir: string, stderr: string): string {
  const bin = join(dir, `t3-${Math.random().toString(36).slice(2)}`);
  writeFileSync(bin, `#!/bin/sh\necho ${JSON.stringify(stderr)} >&2\nexit 1\n`);
  chmodSync(bin, 0o700);
  return bin;
}

describe("t3 runner errors", () => {
  it("knows when T3 Code certainly did nothing, so a start can be tried again", async () => {
    const dir = mkdtempSync(join(tmpdir(), "t3-runner-"));
    try {
      for (const said of ["No running T3 Code server was found.", "connect ECONNREFUSED 127.0.0.1:3773", "server not running"]) {
        await assert.rejects(t3Runner(fakeT3(dir, said))(["thread", "start"]), T3Unreachable, said);
      }
      await assert.rejects(t3Runner(join(dir, "missing-t3"))(["thread", "start"]), T3Unreachable);
      // Anything else may have happened after the thread was made: a plain T3Error, never "unreachable".
      const other = t3Runner(fakeT3(dir, "Something went wrong after the thread was made"))(["thread", "start"]);
      await assert.rejects(other, (e: unknown) => e instanceof T3Error && !(e instanceof T3Unreachable));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
