// `npm run deploy`: after pulling updates, rewrite worker/wrangler.local.jsonc
// from the current worker/wrangler.jsonc and the resource ids saved in it,
// then apply new migrations and deploy. Edits to the template (ORIGIN,
// TIME_ZONE, new bindings) reach the deployment this way. When the update
// added dependencies (the front page's build tools, say), it installs them
// first, since the deploy builds the page. Every process goes through the
// injected runner, like setup.
//
// Where there is no local config (an automated deploy, e.g. the opt-in CI job
// in .github/workflows/ci.yml), the ids come from the environment instead:
// AGENT_ECONOMY_D1_DATABASE_ID and AGENT_ECONOMY_KV_NAMESPACE_ID, with
// CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN for wrangler.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { missingDependencies } from "./dependencies.ts";
import { checkCi, type CiCheck } from "./ci-status.ts";
import { checkFreshness, type FreshnessCheck } from "./freshness.ts";
import type { CommandRunner } from "./runner.ts";
import { wrangler } from "./wrangler.ts";
import {
  LOCAL_CONFIG,
  TEMPLATE_CONFIG,
  databaseNameOf,
  fillConfig,
  localConfigText,
  parseJsonc,
  savedIds,
  telemetryChoice,
  agentDecisionsChoice,
  type ResourceIds,
} from "./wrangler-config.ts";

export interface DeployDeps {
  run: CommandRunner;
  log: (line: string) => void;
  repoDir: string;
  env: Readonly<Record<string, string | undefined>>;
  /**
   * The stale-checkout guard (freshness.ts): checked before anything changes, and HEAD is stamped on the Worker as
   * DEPLOYED_COMMIT. The scripts always pass it; left out (tests of other things), neither happens.
   */
  freshness?: Omit<FreshnessCheck, "repoDir" | "log" | "action"> | undefined;
  /**
   * The red-CI guard (ci-status.ts): after the freshness check, the commit about to go live must have passed CI.
   * `npm run deploy` always passes it; left out (setup's first deploy, tests of other things), it isn't checked.
   */
  ci?: Omit<CiCheck, "repoDir" | "log" | "env" | "commit"> | undefined;
  /** Shows the Worker's upload while it runs (the operator, on a colour terminal); left out, it just runs. */
  busy?: <T>(status: string, work: Promise<T>) => Promise<T>;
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

/**
 * The resource ids given in the environment, for a deploy with no local
 * config. Both ids or neither: half a set is a mistake worth stopping on.
 */
export function envIds(env: DeployDeps["env"]): ResourceIds | "partial" | undefined {
  const databaseId = env.AGENT_ECONOMY_D1_DATABASE_ID?.trim();
  const kvId = env.AGENT_ECONOMY_KV_NAMESPACE_ID?.trim();
  if (!databaseId && !kvId) return undefined;
  if (!databaseId || !kvId) return "partial";
  return { databaseId, kvId, accountId: env.CLOUDFLARE_ACCOUNT_ID?.trim() || undefined };
}

/** The ids to deploy with: the saved local config first, else the environment. Logs why when there are none. */
function deploymentIds(localPath: string, env: DeployDeps["env"], log: DeployDeps["log"]): ResourceIds | undefined {
  if (existsSync(localPath)) {
    const ids = savedIds(readJsonc(localPath));
    if (!ids) log(`${LOCAL_CONFIG} doesn't hold your database and key-value ids. Run \`npm run setup\` to look them up again.`);
    return ids;
  }
  const fromEnv = envIds(env);
  if (fromEnv === "partial") {
    log("Set both AGENT_ECONOMY_D1_DATABASE_ID and AGENT_ECONOMY_KV_NAMESPACE_ID to deploy without a local config, or neither.");
    return undefined;
  }
  if (!fromEnv) log(NO_DEPLOYMENT);
  return fromEnv;
}

/** The first line of an error message, without the command output that follows it. */
const firstLine = (message: string) => (message.split("\n")[0] ?? "").replace(/:$/, "");

/** Regenerates the local config, applies migrations and deploys. Returns whether it all worked. */
export async function runDeploy({ run, log, repoDir, env, freshness, ci, busy = (_status, work) => work }: DeployDeps): Promise<boolean> {
  const localPath = join(repoDir, LOCAL_CONFIG);
  // Without a local config this is an automated deploy whose log may be
  // public (CI): it never prints the Worker's address or wrangler's output.
  const automated = !existsSync(localPath);
  const source = automated ? "the ids in the environment" : "your saved ids";
  const ids = deploymentIds(localPath, env, log);
  if (!ids) return false;
  const fresh = freshness ? await checkFreshness({ ...freshness, repoDir, log, action: "Deploying the back office" }) : undefined;
  if (fresh && !fresh.ok) return false;
  if (ci && !(await checkCi({ ...ci, repoDir, log, env, commit: fresh?.commit }))) return false;
  const template = readJsonc(join(repoDir, TEMPLATE_CONFIG));
  if (template === undefined) {
    log(`${TEMPLATE_CONFIG} is missing or not valid JSONC. Restore it with \`git checkout ${TEMPLATE_CONFIG}\` and try again.`);
    return false;
  }
  let config;
  try {
    const previous = readJsonc(localPath);
    config = fillConfig(template, ids, telemetryChoice(env, previous), agentDecisionsChoice(env, previous));
  } catch (error) {
    log(`${error instanceof Error ? error.message : String(error)}. Restore it with \`git checkout ${TEMPLATE_CONFIG}\` and try again.`);
    return false;
  }
  writeFileSync(localPath, localConfigText(config));
  log(`Wrote ${LOCAL_CONFIG} from ${TEMPLATE_CONFIG} and ${source}.`);
  const missing = missingDependencies(repoDir);
  if (missing.length) {
    log(
      `Installing dependencies this update added (${missing.slice(0, 3).join(", ")}${missing.length > 3 ? ", …" : ""}) with \`npm install\`…`,
    );
    const installed = await run({ command: "npm", args: ["install"], cwd: repoDir });
    if (installed.code !== 0) {
      log(
        `\`npm install\` failed (exit ${installed.code}). Check your internet connection, then run \`npm install\` yourself to see the full error.`,
      );
      return false;
    }
  }
  const cf = wrangler({ run, repoDir, accountId: () => env.CLOUDFLARE_ACCOUNT_ID || ids.accountId });
  try {
    log("Applying database migrations…");
    await cf.applyMigrations(databaseNameOf(config));
    log("Deploying the Worker…");
    const url = await busy("deploying", cf.deploy(fresh?.commit ? { DEPLOYED_COMMIT: fresh.commit } : {}));
    log(url && !automated ? `Deployed to ${url}` : "Deployed.");
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(
      automated
        ? `Deploy failed: ${firstLine(message)} (wrangler's output is left out of this log; run \`npm run deploy\` on your machine to see it)`
        : `Deploy failed: ${message}`,
    );
    return false;
  }
}
