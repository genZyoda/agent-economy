// `npm run deploy`: after pulling updates, rewrite worker/wrangler.local.jsonc
// from the current worker/wrangler.jsonc and the resource ids saved in it,
// then apply new migrations and deploy. Edits to the template (ORIGIN,
// TIME_ZONE, new bindings) reach the deployment this way. Every process goes
// through the injected runner, like setup.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CommandRunner } from "./runner.ts";
import { wrangler } from "./wrangler.ts";
import { LOCAL_CONFIG, TEMPLATE_CONFIG, databaseNameOf, fillConfig, localConfigText, parseJsonc, savedIds } from "./wrangler-config.ts";

export interface DeployDeps {
  run: CommandRunner;
  log: (line: string) => void;
  repoDir: string;
  env: Readonly<Record<string, string | undefined>>;
}

const NO_DEPLOYMENT =
  `There is no ${LOCAL_CONFIG} in this clone, so there is no deployment to update from here. ` +
  "A machine connected with `npm run setup -- --join` can't deploy: run `npm run deploy` on the machine you deployed from. " +
  "To deploy from this machine instead, run `npm run setup` here.";

/** Reads a JSONC file; undefined when it is missing or unreadable. */
function readJsonc(path: string): unknown {
  if (!existsSync(path)) return undefined;
  try {
    return parseJsonc(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

/** Regenerates the local config, applies migrations and deploys. Returns whether it all worked. */
export async function runDeploy({ run, log, repoDir, env }: DeployDeps): Promise<boolean> {
  const localPath = join(repoDir, LOCAL_CONFIG);
  if (!existsSync(localPath)) {
    log(NO_DEPLOYMENT);
    return false;
  }
  const ids = savedIds(readJsonc(localPath));
  if (!ids) {
    log(`${LOCAL_CONFIG} doesn't hold your database and key-value ids. Run \`npm run setup\` to look them up again.`);
    return false;
  }
  const template = readJsonc(join(repoDir, TEMPLATE_CONFIG));
  if (template === undefined) {
    log(`${TEMPLATE_CONFIG} is missing or not valid JSONC. Restore it with \`git checkout ${TEMPLATE_CONFIG}\` and try again.`);
    return false;
  }
  let config;
  try {
    config = fillConfig(template, ids);
  } catch (error) {
    log(`${error instanceof Error ? error.message : String(error)}. Restore it with \`git checkout ${TEMPLATE_CONFIG}\` and try again.`);
    return false;
  }
  writeFileSync(localPath, localConfigText(config));
  log(`Wrote ${LOCAL_CONFIG} from ${TEMPLATE_CONFIG} and your saved ids.`);
  const cf = wrangler({ run, repoDir, accountId: () => env.CLOUDFLARE_ACCOUNT_ID || ids.accountId });
  try {
    log("Applying database migrations…");
    await cf.applyMigrations(databaseNameOf(config));
    log("Deploying the Worker…");
    const url = await cf.deploy();
    log(url ? `Deployed to ${url}` : "Deployed.");
    return true;
  } catch (error) {
    log(`Deploy failed: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}
