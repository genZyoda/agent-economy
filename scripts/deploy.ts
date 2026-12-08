// npm run deploy    after pulling updates: regenerate worker/wrangler.local.jsonc
//                   from worker/wrangler.jsonc, apply new migrations, redeploy.
// npm run deploy -- --allow-stale
//                   deploy even when this checkout is behind origin or older than
//                   the live back office (scripts/setup/freshness.ts); without a
//                   terminal to ask on, that is refused otherwise.
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readConfig } from "../kit/lib/config.ts";
import { runDeploy } from "./setup/deploy.ts";
import { ALLOW_STALE } from "./setup/freshness.ts";
import { liveCommit } from "./setup/owner-api.ts";
import { terminalPrompter } from "./setup/prompt.ts";
import { spawnRunner } from "./setup/runner.ts";

const USAGE = `Usage: npm run deploy [-- ${ALLOW_STALE}]

  ${ALLOW_STALE}   Deploy even if this checkout is behind origin or older than the live back office`;

let values;
try {
  ({ values } = parseArgs({
    options: { "allow-stale": { type: "boolean", default: false }, help: { type: "boolean", short: "h", default: false } },
  }));
} catch (error) {
  console.error(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
  process.exit(2);
}
if (values.help) {
  console.log(USAGE);
} else {
  const api = readConfig(homedir())?.api;
  const ok = await runDeploy({
    run: spawnRunner,
    log: (line) => console.log(line),
    repoDir: resolve(dirname(fileURLToPath(import.meta.url)), ".."),
    env: process.env,
    freshness: {
      git: spawnRunner,
      command: "npm run deploy",
      upstream: true,
      liveCommit: api ? () => liveCommit(api) : undefined,
      ask: process.stdin.isTTY && process.stdout.isTTY ? terminalPrompter.ask : undefined,
      allowStale: values["allow-stale"],
    },
  });
  if (!ok) process.exitCode = 1;
}
