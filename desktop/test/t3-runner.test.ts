import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addT3Project } from "../src/main/onboarding.ts";
import { findT3, readT3Failure, T3Error, T3Unreachable, t3Runner } from "../src/main/t3.ts";

/** A stand-in `t3` that prints `stderr` and fails, as the real one does in a terminal. */
function fakeT3(dir: string, stderr: string): string {
  const bin = join(dir, `t3-${Math.random().toString(36).slice(2)}`);
  writeFileSync(bin, `#!/bin/sh\necho ${JSON.stringify(stderr)} >&2\nexit 1\n`);
  chmodSync(bin, 0o700);
  return bin;
}

/** A stand-in `t3` that fails with its error on stdout and nothing on stderr, as the real one does with no terminal. */
function fakeT3Stdout(dir: string, stdout: string): string {
  const bin = join(dir, `t3-${Math.random().toString(36).slice(2)}`);
  writeFileSync(bin, `#!/bin/sh\ncat <<'OUT'\n${stdout}\nOUT\nexit 1\n`);
  chmodSync(bin, 0o700);
  return bin;
}

/** What the real `t3 project add` prints, with no terminal, for a folder it already has (synthetic path and frames). */
const ALREADY_ON_STDOUT = [
  "[09:41:07.123] ERROR (#2): ProjectAlreadyExistsError: An active project already exists for '/home/example/ledgerline'.",
  "    at file:///Applications/Example.app/Contents/Resources/app.asar/dist/cli.mjs:101:37",
  "    at projectAddMutation (Beta)",
  "    at runProjectMutation (file:///Applications/Example.app/Contents/Resources/app.asar/dist/cli.mjs:99:67)",
].join("\n");

describe("t3 runner errors", () => {
  it("knows when T3 Code certainly did nothing, so a start can be tried again", async () => {
    const dir = mkdtempSync(join(tmpdir(), "t3-runner-"));
    try {
      for (const said of ["No running T3 Code server was found.", "connect ECONNREFUSED 127.0.0.1:3773", "server not running"]) {
        await assert.rejects(t3Runner(fakeT3(dir, said))(["thread", "start"]), T3Unreachable, said);
        await assert.rejects(t3Runner(fakeT3Stdout(dir, `[09:41:07.123] ERROR (#1): ${said}`))(["thread", "start"]), T3Unreachable, said);
      }
      await assert.rejects(t3Runner(join(dir, "missing-t3"))(["thread", "start"]), T3Unreachable);
      // Anything else may have happened after the thread was made: a plain T3Error, never "unreachable".
      const other = t3Runner(fakeT3(dir, "Something went wrong after the thread was made"))(["thread", "start"]);
      await assert.rejects(other, (e: unknown) => e instanceof T3Error && !(e instanceof T3Unreachable));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("shows the real error when t3 printed it on stdout, not 'didn't answer'", async () => {
    const dir = mkdtempSync(join(tmpdir(), "t3-runner-"));
    try {
      await assert.rejects(
        t3Runner(fakeT3Stdout(dir, ALREADY_ON_STDOUT))(["project", "add", "--title", "ledgerline", "/home/example/ledgerline"]),
        (e: unknown) =>
          e instanceof T3Error &&
          !(e instanceof T3Unreachable) &&
          e.kind === "ProjectAlreadyExistsError" &&
          e.message === "An active project already exists for '/home/example/ledgerline'.",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("reading what a failed t3 said", () => {
  it("prefers stderr, then the first line of stdout a person would read, without the logger's prefix or the stack", () => {
    assert.deepEqual(readT3Failure(ALREADY_ON_STDOUT, ""), {
      message: "An active project already exists for '/home/example/ledgerline'.",
      kind: "ProjectAlreadyExistsError",
      unreachable: false,
    });
    assert.equal(
      readT3Failure("ignored on stdout", "\n  Thread synthetic-1 is no longer available.\n").message,
      "Thread synthetic-1 is no longer available.",
    );
    assert.equal(readT3Failure("Plain words on stdout.\n    at somewhere (file.mjs:1:1)", "  \n").message, "Plain words on stdout.");
  });

  it("falls back to 'didn't answer' only when t3 said nothing at all, or only a stack", () => {
    assert.equal(readT3Failure("", "").message, "T3 Code didn't answer.");
    assert.equal(readT3Failure("    at somewhere (file.mjs:1:1)\n", "").message, "T3 Code didn't answer.");
  });

  it("keeps the message to one line of at most 200 characters", () => {
    const long = readT3Failure(`[09:41:07.123] ERROR (#3): ${"x".repeat(500)}\nsecond line`, "");
    assert.equal(long.message, "x".repeat(200));
  });

  it("says T3 Code isn't running when it couldn't connect, on either stream, but not from a stack frame's name", () => {
    assert.equal(readT3Failure("", "Failed to connect to the server").message, "T3 Code isn't running. Open it and try again.");
    assert.equal(readT3Failure("[09:41:07.123] ERROR (#1): connect ECONNREFUSED 127.0.0.1:3773", "").unreachable, true);
    const framed = readT3Failure("[09:41:07.123] ERROR (#2): Something else broke.\n    at connectToServer (cli.mjs:5:5)", "");
    assert.deepEqual([framed.message, framed.unreachable], ["Something else broke.", false]);
    // A folder or title named like the words, or other output on stdout before the error, isn't a failure to connect.
    for (const name of ["connectors", "connection", "not running", "no server"]) {
      const quoted = readT3Failure(`[09:41:07.123] ERROR (#2): ProjectPathError: Nothing at '/home/example/${name}'.`, "");
      assert.deepEqual([quoted.message, quoted.unreachable], [`Nothing at '/home/example/${name}'.`, false], name);
      const bare = readT3Failure("", `Nothing at /home/example/${name}/app`);
      assert.deepEqual([bare.message, bare.unreachable], [`Nothing at /home/example/${name}/app`, false], name);
      const titled = readT3Failure("", `The title "${name} plan" is taken.`);
      assert.deepEqual([titled.message, titled.unreachable], [`The title "${name} plan" is taken.`, false], name);
    }
    // What the real t3 says when no server takes the request.
    for (const said of [
      "No running T3 Code server found.",
      "No running T3 Code server uses /home/example/.t3. Start T3 Code, then retry.",
      "The server is not running",
      "The service is not running. Check the service log.",
    ]) {
      assert.equal(readT3Failure("", said).unreachable, true, said);
    }
    // Something else that isn't running, or a server-side thing missing, is not T3 Code being down.
    for (const said of ["Provider codex is not running for thread synthetic-1.", "No server preview tab is open for this thread."]) {
      assert.deepEqual([readT3Failure("", said).message, readT3Failure("", said).unreachable], [said, false], said);
    }
    // An apostrophe in the words isn't a quote: what follows still counts.
    assert.equal(readT3Failure("", "It isn't up: the server is not running.").unreachable, true);
    assert.equal(readT3Failure("", "It isn't up: '/home/example/x' has no server.").unreachable, false);
    assert.equal(
      readT3Failure("", "Couldn't connect to T3 Code at 127.0.0.1:3773").message,
      "T3 Code isn't running. Open it and try again.",
    );
    assert.equal(readT3Failure("", "Error: Connection refused").message, "T3 Code isn't running. Open it and try again.");
    const chatter = readT3Failure("Server not running yet, starting one\n[09:41:07.123] ERROR (#2): Something else broke.", "");
    assert.deepEqual([chatter.message, chatter.unreachable], ["Something else broke.", false]);
  });

  it("stays quick on very long output", () => {
    const started = Date.now();
    readT3Failure("", `${"x".repeat(4_000_000)}\n${"'".repeat(100_000)}`);
    readT3Failure(`[09:41:07.123] ERROR (#2): ${"y".repeat(4_000_000)}`, "");
    assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
  });

  it("shows the logger's error line, not a warning printed before it", () => {
    const warned = readT3Failure(
      "[09:41:07.001] WARN (#2): Settings file is old.\n[09:41:07.123] ERROR (#2): ProjectAlreadyExistsError: An active project already exists for '/home/example/ledgerline'.",
      "",
    );
    assert.deepEqual(
      [warned.message, warned.kind],
      ["An active project already exists for '/home/example/ledgerline'.", "ProjectAlreadyExistsError"],
    );
  });
});

describe("adding the tour's project to T3 Code", () => {
  it("is done when T3 Code already has the folder, as the real t3 reports it with no terminal", async () => {
    const dir = mkdtempSync(join(tmpdir(), "t3-runner-"));
    try {
      await addT3Project(t3Runner(fakeT3Stdout(dir, ALREADY_ON_STDOUT)), "/home/example/ledgerline");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("still fails with T3 Code's own words for anything else", async () => {
    const dir = mkdtempSync(join(tmpdir(), "t3-runner-"));
    try {
      const bin = fakeT3Stdout(dir, "[09:41:07.123] ERROR (#2): ProjectPathError: The folder '/home/example/gone' doesn't exist.");
      await assert.rejects(addT3Project(t3Runner(bin), "/home/example/gone"), /The folder '\/home\/example\/gone' doesn't exist\./);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("finding t3", () => {
  it("prefers T3 Code's own bin folder, and looks in ~/.local/bin last", () => {
    const home = "/home/example";
    const only =
      (...have: string[]) =>
      (p: string) =>
        have.includes(p);
    assert.equal(findT3(home, only(`${home}/.t3/bin/t3`, `${home}/.local/bin/t3`, "/opt/homebrew/bin/t3")), `${home}/.t3/bin/t3`);
    assert.equal(findT3(home, only(`${home}/.local/bin/t3`, "/usr/local/bin/t3")), "/usr/local/bin/t3");
    assert.equal(findT3(home, only(`${home}/.local/bin/t3`)), `${home}/.local/bin/t3`);
    assert.equal(findT3(home, only()), undefined);
  });
});
