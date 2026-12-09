#!/usr/bin/env -S node --experimental-strip-types --no-warnings
// A stand-in for Codex's `codex login` commands, for agent test mode only. Signed in from the start, so the
// tour's step 1 shows one engine ready and one to sign in. Nothing opens and nothing leaves this machine.
import { argv, exit, stdout } from "node:process";

const [a, b] = argv.slice(2);
if (a === "login" && b === "status") {
  stdout.write("Logged in using ChatGPT\n");
  exit(0);
}
exit(a === "login" ? 0 : 1);
