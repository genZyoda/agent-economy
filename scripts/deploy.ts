// npm run deploy    after pulling updates: regenerate worker/wrangler.local.jsonc
//                   from worker/wrangler.jsonc, apply new migrations, redeploy.
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runDeploy } from "./setup/deploy.ts";
import { spawnRunner } from "./setup/runner.ts";

const ok = await runDeploy({
  run: spawnRunner,
  log: (line) => console.log(line),
  repoDir: resolve(dirname(fileURLToPath(import.meta.url)), ".."),
  env: process.env,
});
if (!ok) process.exitCode = 1;
