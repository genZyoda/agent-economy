// npm run update                 move this clone to the latest release, apply its database
//                                migrations, redeploy, reinstall the kit and Life Journey
// npm run update -- --yes        the same without the question (no terminal, or on the owner's say)
// npm run update -- --no-desktop leave Life Journey as it is
// npm run update -- --allow-stale deploy even if the live back office runs newer code than the release
//
// See scripts/update/run.ts. `--after-pull` is internal: stage 2, run by stage 1
// with the release's own code.
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { terminalPrompter } from "./setup/prompt.ts";
import { spawnRunner } from "./setup/runner.ts";
import { runAfterPull, runUpdate, type UpdateDeps } from "./update/run.ts";

const { values } = parseArgs({
  options: {
    yes: { type: "boolean", default: false },
    "no-desktop": { type: "boolean", default: false },
    "after-pull": { type: "boolean", default: false },
    "allow-stale": { type: "boolean", default: false },
    from: { type: "string" },
    help: { type: "boolean", short: "h", default: false },
  },
});

if (values.help) {
  console.log("Usage: npm run update [-- --yes] [-- --no-desktop] [-- --allow-stale]   (docs/updating.md)");
} else {
  const deps: UpdateDeps = {
    run: spawnRunner,
    prompt: terminalPrompter,
    log: (line) => console.log(line),
    repoDir: resolve(dirname(fileURLToPath(import.meta.url)), ".."),
    home: homedir(),
    platform: process.platform,
    env: process.env,
    interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    node: process.execPath,
  };
  const desktop = !values["no-desktop"];
  const ok = values["after-pull"]
    ? await runAfterPull({ from: values.from, desktop, yes: values.yes, allowStale: values["allow-stale"] }, deps)
    : await runUpdate({ yes: values.yes, desktop, allowStale: values["allow-stale"] }, deps);
  if (!ok) process.exitCode = 1;
}
