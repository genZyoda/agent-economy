// `npm run deploy` with a fake wrangler: the local config is written again
// from the current template and the saved ids before migrating and deploying.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { missingDependencies } from "../../scripts/setup/dependencies.ts";
import { runDeploy } from "../../scripts/setup/deploy.ts";
import { runSetup } from "../../scripts/setup/run.ts";
import { stripJsonc } from "../../scripts/setup/wrangler-config.ts";
import { at } from "./helpers.ts";
import {
  OPTIONS,
  TEMPLATE,
  fakeBackOffice,
  fakeRunner,
  newCloud,
  scriptedPrompter,
  setupDeps,
  tempRepo,
  type Cloud,
} from "./setup-fakes.ts";

const localConfig = (repo: string): unknown => JSON.parse(stripJsonc(readFileSync(join(repo, "worker", "wrangler.local.jsonc"), "utf8")));

test("deploy rebuilds the local config from the current template and the saved ids", async (t) => {
  const deployed: { cloud?: Cloud } = {};
  const api = await fakeBackOffice(t, () => deployed.cloud);
  const cloud = newCloud(api.url);
  cloud.accounts = [
    { id: "acc-1", name: "Personal" },
    { id: "acc-2", name: "Work" },
  ];
  deployed.cloud = cloud;
  const runner = fakeRunner(cloud);
  const repo = tempRepo(t);
  const { deps } = setupDeps(t, { runner, prompt: scriptedPrompter({ ask: ["2"] }).prompt, repo });
  assert.equal(await runSetup({ ...OPTIONS, engines: ["claude"] }, deps), true);

  // The owner edits the template, as its comments invite.
  writeFileSync(join(repo, "worker", "wrangler.jsonc"), TEMPLATE.replace('"NOTE": ', '"TIME_ZONE": "Europe/Berlin", "NOTE": '));
  runner.calls.length = 0;
  const output: string[] = [];
  assert.equal(await runDeploy({ run: runner.run, log: (line) => output.push(line), repoDir: repo, env: {} }), true, output.join("\n"));
  const config = localConfig(repo);
  assert.equal(at(config, "vars", "TIME_ZONE"), "Europe/Berlin", "the template edit reaches the deployment");
  assert.equal(at(config, "d1_databases", 0, "database_id"), "d1-uuid-1234");
  assert.equal(at(config, "kv_namespaces", 0, "id"), "kv-id-5678");
  assert.equal(at(config, "account_id"), "acc-2");
  assert.deepEqual(runner.lines(), [
    "npx wrangler d1 migrations apply agent-economy --remote --config worker/wrangler.local.jsonc",
    "npx wrangler deploy --config worker/wrangler.local.jsonc",
  ]);
  assert.ok(runner.calls.every((call) => call.env?.CLOUDFLARE_ACCOUNT_ID === "acc-2"));
  assert.match(output.join("\n"), new RegExp(`Deployed to ${api.url}`));
});

test("deploy on a clone without a deployment explains that a --join machine can't deploy", async (t) => {
  const runner = fakeRunner(newCloud("http://127.0.0.1:9"));
  const repo = tempRepo(t);
  const output: string[] = [];
  assert.equal(await runDeploy({ run: runner.run, log: (line) => output.push(line), repoDir: repo, env: {} }), false);
  assert.match(output.join("\n"), /--join` can't deploy: run `npm run deploy` on the machine you deployed from/);
  assert.deepEqual(runner.calls, []);
  assert.equal(existsSync(join(repo, "worker", "wrangler.local.jsonc")), false);
});

test("a dependency an update added is installed before setup or deploy builds the Worker, even though wrangler is there", async (t) => {
  const deployed: { cloud?: Cloud } = {};
  const api = await fakeBackOffice(t, () => deployed.cloud);
  const cloud = newCloud(api.url);
  deployed.cloud = cloud;
  const runner = fakeRunner(cloud);
  const repo = tempRepo(t);
  const manifest = (devDependencies: Record<string, string>) =>
    writeFileSync(join(repo, "package.json"), JSON.stringify({ devDependencies: { wrangler: "4.0.0", ...devDependencies } }));
  const installed = (name: string) => {
    mkdirSync(join(repo, "node_modules", name), { recursive: true });
    writeFileSync(join(repo, "node_modules", name, "package.json"), "{}");
  };
  installed("wrangler");
  manifest({});
  assert.deepEqual(missingDependencies(repo), []);
  const { deps } = setupDeps(t, { runner, prompt: scriptedPrompter().prompt, repo });
  assert.equal(await runSetup({ ...OPTIONS, engines: ["claude"] }, deps), true);
  assert.ok(!runner.lines().includes("npm install"), "nothing to install on a clone that is up to date");

  // A pull brings a release with a new build tool.
  manifest({ "synthetic-bundler": "1.0.0" });
  assert.deepEqual(missingDependencies(repo), ["synthetic-bundler"]);
  runner.calls.length = 0;
  const output: string[] = [];
  assert.equal(await runDeploy({ run: runner.run, log: (line) => output.push(line), repoDir: repo, env: {} }), true, output.join("\n"));
  assert.deepEqual(runner.lines(), [
    "npm install",
    "npx wrangler d1 migrations apply agent-economy --remote --config worker/wrangler.local.jsonc",
    "npx wrangler deploy --config worker/wrangler.local.jsonc",
  ]);
  assert.match(output.join("\n"), /Installing dependencies this update added \(synthetic-bundler\)/);

  runner.calls.length = 0;
  assert.equal(await runSetup({ ...OPTIONS, engines: ["claude"] }, deps), true);
  assert.equal(runner.lines()[0], "npm install", "setup installs it too");

  installed("synthetic-bundler");
  assert.deepEqual(missingDependencies(repo), []);
});

// An automated deploy (the opt-in CI job) has no local config: the ids come
// from the environment, and a failed migration stops the deploy.
const CI_ENV = {
  AGENT_ECONOMY_D1_DATABASE_ID: "d1-from-env",
  AGENT_ECONOMY_KV_NAMESPACE_ID: "kv-from-env",
  CLOUDFLARE_ACCOUNT_ID: "acc-env",
};

test("deploy without a local config uses the ids in the environment", async (t) => {
  const cloud = newCloud("https://agent-economy.example.workers.dev");
  const runner = fakeRunner(cloud);
  const repo = tempRepo(t);
  const output: string[] = [];
  assert.equal(await runDeploy({ run: runner.run, log: (line) => output.push(line), repoDir: repo, env: CI_ENV }), true, output.join("\n"));
  const config = localConfig(repo);
  assert.equal(at(config, "d1_databases", 0, "database_id"), "d1-from-env");
  assert.equal(at(config, "kv_namespaces", 0, "id"), "kv-from-env");
  assert.equal(at(config, "account_id"), "acc-env");
  assert.deepEqual(runner.lines(), [
    "npx wrangler d1 migrations apply agent-economy --remote --config worker/wrangler.local.jsonc",
    "npx wrangler deploy --config worker/wrangler.local.jsonc",
  ]);
  assert.ok(runner.calls.every((call) => call.env?.CLOUDFLARE_ACCOUNT_ID === "acc-env"));
  assert.equal(cloud.deployed, 1);
  assert.match(output.join("\n"), /the ids in the environment/);
  assert.match(output.join("\n"), /^Deployed\.$/m);
  assert.doesNotMatch(output.join("\n"), /workers\.dev/, "an automated deploy's log may be public: no Worker address");
});

test("deploy with only one id in the environment refuses before running anything", async (t) => {
  const runner = fakeRunner(newCloud("http://127.0.0.1:9"));
  const repo = tempRepo(t);
  const output: string[] = [];
  const env = { AGENT_ECONOMY_D1_DATABASE_ID: "d1-from-env" };
  assert.equal(await runDeploy({ run: runner.run, log: (line) => output.push(line), repoDir: repo, env }), false);
  assert.match(output.join("\n"), /Set both AGENT_ECONOMY_D1_DATABASE_ID and AGENT_ECONOMY_KV_NAMESPACE_ID/);
  assert.deepEqual(runner.calls, []);
  assert.equal(existsSync(join(repo, "worker", "wrangler.local.jsonc")), false);
});

test("a failed migration stops the deploy, so code never ships ahead of its schema", async (t) => {
  const cloud = newCloud("http://127.0.0.1:9");
  cloud.failOn = "d1 migrations apply";
  const runner = fakeRunner(cloud);
  const repo = tempRepo(t);
  const output: string[] = [];
  assert.equal(await runDeploy({ run: runner.run, log: (line) => output.push(line), repoDir: repo, env: CI_ENV }), false);
  assert.deepEqual(runner.lines(), ["npx wrangler d1 migrations apply agent-economy --remote --config worker/wrangler.local.jsonc"]);
  assert.equal(cloud.deployed, 0);
  assert.match(output.join("\n"), /Deploy failed: Applying database migrations failed \(exit 1\) \(wrangler's output is left out/);
  assert.doesNotMatch(output.join("\n"), /broke/, "wrangler's own output stays out of an automated deploy's log");
});

test("AGENT_ECONOMY_TELEMETRY=off turns the usage report off, and later deploys keep it off until it is turned on", async (t) => {
  const deployed: { cloud?: Cloud } = {};
  const api = await fakeBackOffice(t, () => deployed.cloud);
  const cloud = newCloud(api.url);
  deployed.cloud = cloud;
  const runner = fakeRunner(cloud);
  const repo = tempRepo(t);
  const { deps } = setupDeps(t, { runner, prompt: scriptedPrompter().prompt, repo });
  assert.equal(await runSetup({ ...OPTIONS, engines: ["claude"] }, deps), true);
  assert.equal(at(localConfig(repo), "vars", "TELEMETRY"), undefined, "on by default: nothing is written");

  const deploy = (env: Record<string, string>) => runDeploy({ run: runner.run, log: () => undefined, repoDir: repo, env });
  assert.equal(await deploy({ AGENT_ECONOMY_TELEMETRY: "off" }), true);
  assert.equal(at(localConfig(repo), "vars", "TELEMETRY"), "off");
  assert.equal(await deploy({}), true);
  assert.equal(at(localConfig(repo), "vars", "TELEMETRY"), "off", "a later deploy without the setting keeps it off");
  assert.equal(await deploy({ CI: "1" }), true);
  assert.equal(at(localConfig(repo), "vars", "TELEMETRY"), "off");
  assert.equal(await deploy({ AGENT_ECONOMY_TELEMETRY: "on" }), true);
  assert.equal(at(localConfig(repo), "vars", "TELEMETRY"), undefined, "turned back on");
  assert.equal(await deploy({ DO_NOT_TRACK: "1" }), true);
  assert.equal(at(localConfig(repo), "vars", "TELEMETRY"), "off", "DO_NOT_TRACK is honoured");

  // A deploy with no local config (CI's) has no earlier choice: its environment decides.
  const ciRepo = tempRepo(t);
  const ciEnv = { AGENT_ECONOMY_D1_DATABASE_ID: "d1-ci", AGENT_ECONOMY_KV_NAMESPACE_ID: "kv-ci", CI: "1" };
  const ciDeploy = (env: Record<string, string>) => runDeploy({ run: runner.run, log: () => undefined, repoDir: ciRepo, env });
  assert.equal(await ciDeploy(ciEnv), true);
  assert.equal(at(localConfig(ciRepo), "vars", "TELEMETRY"), undefined);
  assert.equal(await ciDeploy({ ...ciEnv, AGENT_ECONOMY_TELEMETRY: "off" }), true);
  assert.equal(at(localConfig(ciRepo), "vars", "TELEMETRY"), "off", "the repository variable keeps a CI deploy off");

  // Setup run again keeps the choice too.
  assert.equal(await runSetup({ ...OPTIONS, engines: ["claude"] }, deps), true);
  assert.equal(at(localConfig(repo), "vars", "TELEMETRY"), "off");
});
