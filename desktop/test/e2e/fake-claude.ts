#!/usr/bin/env -S node --experimental-strip-types --no-warnings
// A stand-in for Claude Code's `claude auth` commands, for agent test mode only: the tour's step 1 reads its
// status and starts its sign-in. Signed out until `auth login`, which "finishes in the browser" a moment later.
// State is one file (FAKE_ENGINE_STATE_DIR/claude.json); nothing opens and nothing leaves this machine.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { argv, env, exit, stdout } from "node:process";
import { z } from "zod";

const file = join(env.FAKE_ENGINE_STATE_DIR ?? "", "claude.json");
const signedIn = () => existsSync(file) && z.object({ loggedIn: z.boolean() }).parse(JSON.parse(readFileSync(file, "utf8"))).loggedIn;
const [a, b] = argv.slice(2);
if (a === "auth" && b === "status") {
  // Indented over several lines, as the real one prints it.
  stdout.write(`${JSON.stringify({ loggedIn: signedIn(), authMethod: signedIn() ? "claude.ai" : "none" }, null, 2)}\n`);
  exit(0);
}
if (a === "auth" && b === "login") {
  setTimeout(() => writeFileSync(file, JSON.stringify({ loggedIn: true })), 1200);
  setTimeout(() => exit(0), 1400);
} else exit(1);
