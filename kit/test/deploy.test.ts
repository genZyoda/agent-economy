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
