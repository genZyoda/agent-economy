// npm run deploy    after pulling updates: regenerate worker/wrangler.local.jsonc
//                   from worker/wrangler.jsonc, apply new migrations, redeploy.
// npm run deploy -- --allow-stale
//                   deploy even when this checkout is behind origin or older than
//                   the live back office (scripts/setup/freshness.ts); without a
//                   terminal to ask on, that is refused otherwise.
// npm run deploy -- --allow-red
//                   deploy even when CI on this commit failed, never started or
//                   hasn't finished (scripts/setup/ci-status.ts); likewise refused
//                   without a terminal otherwise.
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readConfig } from "../kit/lib/config.ts";
import { runDeploy } from "./setup/deploy.ts";
import { ALLOW_RED } from "./setup/ci-status.ts";
import { ALLOW_STALE } from "./setup/freshness.ts";
import { liveCommit } from "./setup/owner-api.ts";
import { terminalPrompter } from "./setup/prompt.ts";
import { spawnRunner } from "./setup/runner.ts";
import { colorLevel } from "./setup/look.ts";
import { terminalView, wantsTerminalView } from "./setup/view.ts";

const USAGE = `Usage: npm run deploy [-- ${ALLOW_STALE}] [${ALLOW_RED}]

  ${ALLOW_STALE}   Deploy even if this checkout is behind origin or older than the live back office
  ${ALLOW_RED}     Deploy even if CI on this commit failed, never started or hasn't finished`;

let values;
try {
  ({ values } = parseArgs({
    options: {
      "allow-stale": { type: "boolean", default: false },
      "allow-red": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  }));
} catch (error) {
  console.error(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
  process.exit(2);
}
if (values.help) {
  console.log(USAGE);
} else {
  const api = readConfig(homedir())?.api;
  // On a colour terminal the deploy is drawn like setup (scripts/setup/look.ts); CI, pipes and NO_COLOR get plain lines.
  const level = colorLevel(process.env, Boolean(process.stdout.isTTY));
  const columns = process.stdout.columns || 80;
  const view =
    level !== "none" && wantsTerminalView({ level, columns, agent: false })
      ? terminalView({
          level,
          out: {
            write: (text) => process.stdout.write(text),
            columns: () => process.stdout.columns || columns,
            rows: () => process.stdout.rows || 24,
          },
        })
      : undefined;
  view?.open("agent-economy deploy: update your back office");
  view?.step(1, 1, "Apply database migrations and deploy the back office");
  const ask = process.stdin.isTTY && process.stdout.isTTY ? terminalPrompter.ask : undefined;
  const ok = await runDeploy({
    run: spawnRunner,
    log: view ? (line) => view.say(line) : (line) => console.log(line),
    repoDir: resolve(dirname(fileURLToPath(import.meta.url)), ".."),
    env: process.env,
    ...(view ? { busy: view.busy } : {}),
    freshness: {
      git: spawnRunner,
      command: "npm run deploy",
      upstream: true,
      liveCommit: api ? () => liveCommit(api) : undefined,
      ask:
        ask && view
          ? (question) => {
              view.interrupt();
              return ask(question);
            }
          : ask,
      allowStale: values["allow-stale"],
    },
    ci: {
      run: spawnRunner,
      command: "npm run deploy",
      ask:
        ask && view
          ? (question) => {
              view.interrupt();
              return ask(question);
            }
          : ask,
      allowRed: values["allow-red"],
    },
  });
  view?.close(ok);
  if (!ok) process.exitCode = 1;
}
