// `npm run setup -- --join`: connect a second machine to a back office that
// is already deployed. No wrangler, no npm: just the URL and the owner key.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isSecureApi, normalizeApi, runSetup } from "../../scripts/setup/run.ts";
import { at, readJsonObject, stringAt } from "./helpers.ts";
import { OPTIONS, fakeBackOffice, fakeRunner, newCloud, scriptedPrompter, setupDeps, sha256, tempRepo } from "./setup-fakes.ts";

const OWNER_KEY = "tH1s-is-a-test-owner-key_0123456789abcdefgh";
const JOIN = { ...OPTIONS, join: true };

async function backOffice(t: test.TestContext) {
  const api = await fakeBackOffice(t, () => undefined, { ownerKeyHash: () => sha256(OWNER_KEY) });
  return { api, runner: fakeRunner(newCloud(api.url)) };
}

test("back-office URLs are accepted the way people type them", () => {
  assert.equal(normalizeApi(" agent-economy.someone.workers.dev/ "), "https://agent-economy.someone.workers.dev");
  assert.equal(normalizeApi("http://127.0.0.1:8787"), "http://127.0.0.1:8787");
  assert.equal(normalizeApi(""), "");
});

test("join asks for the URL and owner key, mints this machine's token and installs, without wrangler", async (t) => {
  const { api, runner } = await backOffice(t);
  const { prompt, asked } = scriptedPrompter({ ask: [`${api.url}/`], secret: [OWNER_KEY] });
  const { deps, output, home } = setupDeps(t, { runner, prompt, repo: tempRepo(t, { withNodeModules: false }) });
  assert.equal(await runSetup({ ...JOIN, engines: ["claude", "opencode"] }, deps), true, output.join("\n"));

  assert.deepEqual(runner.calls, [], "no wrangler, npm or browser");
  assert.equal(asked.length, 2);
  assert.match(asked[0] ?? "", /Back-office URL/);
  assert.match(asked[1] ?? "", /owner key .*hidden/);
  const mint = api.requests.find((r) => r.path === "/v1/owner/kit-token");
  assert.equal(mint?.headers.authorization, `Owner ${OWNER_KEY}`);
  assert.deepEqual(mint?.body, { label: "test-laptop" });

  const config = readJsonObject(join(home, ".agent-economy", "config.json"));
  assert.equal(config.api, api.url);
  assert.equal(config.accessToken, "kit-token-1");
  assert.match(
    stringAt(readJsonObject(join(home, ".claude", "settings.json")), "hooks", "SessionStart", 0, "hooks", 0, "command"),
    /\.agent-economy\/kit\/hooks\/claude\.ts/,
  );
  assert.equal(at(readJsonObject(join(home, ".config", "opencode", "opencode.json")), "mcp", "mirror", "url"), `${api.url}/mcp`);
  assert.ok(existsSync(join(home, ".agent-economy", "kit", "bin", "mirror.ts")));

  const text = output.join("\n");
  assert.equal(text.includes(OWNER_KEY), false, "join never shows the key");
  assert.match(text, new RegExp(`Your approval page: ${api.url}/`));
  assert.equal(
    api.requests.some((r) => r.path === "/v1/owner/seed"),
    false,
    "join does not reseed",
  );
});

test("installed into Codex, setup ends on the one-time /hooks step; without Codex it doesn't", async (t) => {
  const { api, runner } = await backOffice(t);
  const withCodex = setupDeps(t, { runner, prompt: scriptedPrompter({ secret: [OWNER_KEY] }).prompt, repo: tempRepo(t) });
  assert.equal(await runSetup({ ...JOIN, api: api.url, engines: ["claude", "codex"] }, withCodex.deps), true);
  const tail = withCodex.output.slice(-2).join("\n");
  assert.match(tail, /One step left:[\s\S]*run \/hooks once[\s\S]*without your memory/, withCodex.output.join("\n"));

  const without = setupDeps(t, { runner, prompt: scriptedPrompter({ secret: [OWNER_KEY] }).prompt, repo: tempRepo(t) });
  assert.equal(await runSetup({ ...JOIN, api: api.url, engines: ["claude"] }, without.deps), true);
  assert.doesNotMatch(without.output.join("\n"), /\/hooks|One step left/);
});

test("join with --api skips the URL question", async (t) => {
  const { api, runner } = await backOffice(t);
  const { prompt, asked } = scriptedPrompter({ secret: [OWNER_KEY] });
  const { deps } = setupDeps(t, { runner, prompt, repo: tempRepo(t) });
  assert.equal(await runSetup({ ...JOIN, api: api.url, engines: ["claude"] }, deps), true);
  assert.equal(asked.length, 1);
});

test("join explains a wrong owner key or a URL that isn't a back office, and writes nothing", async (t) => {
  const { api, runner } = await backOffice(t);
  const wrongKey = scriptedPrompter({ secret: ["wrong-key-wrong-key-wrong-key"] });
  const first = setupDeps(t, { runner, prompt: wrongKey.prompt, repo: tempRepo(t) });
  assert.equal(await runSetup({ ...JOIN, api: api.url, engines: ["claude"] }, first.deps), false);
  const text = first.output.join("\n");
  assert.match(text, /Setup stopped at step 3 of 6 \(Connect this machine\)/);
  assert.match(text, /did not accept that owner key/);
  assert.match(text, /What to do: /);
  assert.equal(text.includes("wrong-key-wrong-key-wrong-key"), false);
  assert.deepEqual(readdirSync(first.home), [], "nothing installed or saved");

  const notOurs = scriptedPrompter({ ask: [`${api.url}/nope`], secret: [OWNER_KEY] });
  const second = setupDeps(t, { runner, prompt: notOurs.prompt, repo: tempRepo(t) });
  assert.equal(await runSetup({ ...JOIN, engines: ["claude"] }, second.deps), false);
  assert.match(
    second.output.join("\n"),
    /step 2 of 6 \(Find your back office\)[\s\S]*did not answer as an agent-economy back office[\s\S]*What to do: +Use the approval page address/,
  );
  assert.equal(notOurs.asked.length, 1, "no key is asked for an unknown URL");
});

test("join --dry-run prints the plan and asks nothing", async (t) => {
  const { runner } = await backOffice(t);
  const { prompt, asked } = scriptedPrompter();
  const { deps, output, home } = setupDeps(t, { runner, prompt, repo: tempRepo(t) });
  assert.equal(await runSetup({ ...JOIN, dryRun: true, engines: ["codex"] }, deps), true);
  assert.match(output.join("\n"), /Dry run[\s\S]*1\. Check Node[\s\S]*6\. Finish/);
  assert.deepEqual(asked, []);
  assert.deepEqual(runner.calls, []);
  assert.deepEqual(readdirSync(home), []);
});

test("join refuses a plain-http back office unless it is this machine", async (t) => {
  assert.equal(isSecureApi("https://agent-economy.someone.workers.dev"), true);
  assert.equal(isSecureApi("http://127.0.0.1:8787"), true);
  assert.equal(isSecureApi("http://localhost:8787"), true);
  assert.equal(isSecureApi("http://[::1]:8787"), true);
  assert.equal(isSecureApi("http://agent-economy.someone.workers.dev"), false);
  assert.equal(isSecureApi("http://192.168.1.20:8787"), false);

  const { runner } = await backOffice(t);
  const { prompt, asked } = scriptedPrompter({ secret: [OWNER_KEY] });
  const { deps, output, home } = setupDeps(t, { runner, prompt, repo: tempRepo(t) });
  assert.equal(await runSetup({ ...JOIN, api: "http://agent-economy.someone.workers.dev", engines: ["claude"] }, deps), false);
  assert.match(output.join("\n"), /step 2 of 6 \(Find your back office\)[\s\S]*is not https[\s\S]*What to do: +Use the https:\/\/ address/);
  assert.deepEqual(asked, [], "no key is asked for an insecure URL");
  assert.deepEqual(readdirSync(home), []);
});
