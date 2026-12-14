// Held turns: each message the app sends is held open with `t3 … --wait`
// until the agent finishes, so nothing polls T3 Code for replies. Synthetic
// calls only; the real `t3` is never run here.
import test from "node:test";
import assert from "node:assert/strict";
import { SEND_TAKEN_MS, sendHeld, startHeld, T3Error, T3Unreachable, type T3Holder } from "../src/main/t3.ts";

const target = { project: "/synthetic/project", provider: "", model: "" };

/** A holder the test drives: it records the call, then prints lines and ends when told. */
function fakeHolder() {
  const calls: {
    args: readonly string[];
    stdin: string;
    line: (l: string) => void;
    end: (code: number | null, stdout?: string, stderr?: string) => void;
    killed: () => boolean;
  }[] = [];
  const hold: T3Holder = (args, stdin, onLine) => {
    let finish: (v: { code: number | null; stdout: string; stderr: string }) => void = () => {};
    const done = new Promise<{ code: number | null; stdout: string; stderr: string }>((r) => {
      finish = r;
    });
    let killed = false;
    calls.push({
      args,
      stdin,
      line: onLine,
      end: (code, stdout = "", stderr = "") => finish({ code, stdout, stderr }),
      killed: () => killed,
    });
    return {
      done,
      kill: () => {
        killed = true;
        finish({ code: null, stdout: "", stderr: "" });
      },
    };
  };
  return { hold, calls };
}

test("start --wait gives the thread id as soon as t3 prints it, and the turn's end later", async () => {
  const { hold, calls } = fakeHolder();
  const started = startHeld(hold, target, "--A title", "Hello");
  const call = calls[0];
  assert.ok(call);
  assert.deepEqual(call.args, ["thread", "start", "--wait", "--title", "A title", "/synthetic/project", "-"]);
  assert.equal(call.stdin, "Hello");
  call.line("Thread fake-7");
  const { threadId, ended } = await started;
  assert.equal(threadId, "fake-7");
  call.end(0, "The reply.\n");
  assert.equal(await ended, "done");
});

test("a start refused before any thread exists says why; a run that asks or fails ends that way", async () => {
  {
    const { hold, calls } = fakeHolder();
    const started = startHeld(hold, target, "t", "m");
    calls[0]?.end(1, "", "Error: connect ECONNREFUSED 127.0.0.1\n");
    await assert.rejects(started, T3Unreachable);
  }
  {
    const { hold, calls } = fakeHolder();
    const started = startHeld(hold, target, "t", "m");
    calls[0]?.line("Thread fake-8");
    calls[0]?.end(2);
    assert.equal(await (await started).ended, "asks");
  }
  {
    // No run to wait on: the id comes on stdout and the call ends at once.
    const { hold, calls } = fakeHolder();
    const started = startHeld(hold, target, "t", "m");
    calls[0]?.end(0, "fake-9\n");
    const { threadId, ended } = await started;
    assert.equal(threadId, "fake-9");
    assert.equal(await ended, "done");
  }
});

test("send --wait --json is taken unless refused at once, and ends with the run's status", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  {
    const { hold, calls } = fakeHolder();
    const sent = sendHeld(hold, "fake-1", "More, please");
    assert.deepEqual(calls[0]?.args, ["thread", "send", "--wait", "--json", "fake-1", "-"]);
    t.mock.timers.tick(SEND_TAKEN_MS);
    const { ended } = await sent;
    calls[0]?.end(0, JSON.stringify({ threadId: "fake-1", runId: "r", status: "completed", reply: "Done.", error: null }));
    assert.equal(await ended, "done");
  }
  {
    const { hold, calls } = fakeHolder();
    const sent = sendHeld(hold, "fake-2", "x");
    calls[0]?.end(1, "", "Thread fake-2 is no longer available.\n");
    await assert.rejects(sent, (e: unknown) => e instanceof T3Error && /no longer available/.test(e.message));
  }
  {
    // A quick run that failed was still taken: its result is on stdout.
    const { hold, calls } = fakeHolder();
    const sent = sendHeld(hold, "fake-3", "x");
    calls[0]?.end(1, JSON.stringify({ threadId: "fake-3", runId: "r", status: "failed", reply: null, error: "boom" }));
    assert.equal(await (await sent).ended, "failed");
  }
  assert.throws(() => sendHeld(fakeHolder().hold, "--flag", "x"), T3Error);
});

test("a start that never names its thread gives up like any t3 call, and ends its process", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { hold, calls } = fakeHolder();
  const started = startHeld(hold, target, "t", "m");
  t.mock.timers.tick(30_000);
  await assert.rejects(started, (e: unknown) => e instanceof T3Error && !(e instanceof T3Unreachable));
  assert.equal(calls[0]?.killed(), true);
});
