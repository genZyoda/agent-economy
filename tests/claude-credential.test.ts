import test from "node:test";
import assert from "node:assert/strict";
import {
  findClaudeCredential,
  KEYCHAIN_SERVICE,
  MIN_VALID_MS,
  signedInAccess,
  type CredentialSources,
} from "../scripts/claude-credential.ts";

// Synthetic values only: shaped like Claude's, never real.
const NOW = 1_800_000_000_000;
const stored = (accessToken: string, expiresAt: number) =>
  JSON.stringify({ claudeAiOauth: { accessToken, refreshToken: "sk-ant-ort01-synthetic-refresh", expiresAt, scopes: ["user:inference"] } });

const refreshes = { count: 0 };
function sources(over: Partial<CredentialSources> & { items?: Record<string, string> } = {}): CredentialSources {
  refreshes.count = 0;
  return {
    env: {},
    keychain: (service) => over.items?.[service],
    claudeCode: () => undefined,
    refresh: () => {
      refreshes.count++;
    },
    now: () => NOW,
    ...over,
  };
}

test("the environment wins, OAuth token before API key", () => {
  const found = findClaudeCredential(
    sources({
      env: { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-env", ANTHROPIC_API_KEY: "sk-ant-api03-env" },
      claudeCode: () => stored("sk-ant-oat01-x", NOW + 3_600_000),
    }),
  );
  assert.deepEqual(found, { found: true, source: "CLAUDE_CODE_OAUTH_TOKEN", env: { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-env" } });
  const key = findClaudeCredential(sources({ env: { ANTHROPIC_API_KEY: "sk-ant-api03-env" } }));
  assert.deepEqual(key, { found: true, source: "ANTHROPIC_API_KEY", env: { ANTHROPIC_API_KEY: "sk-ant-api03-env" } });
});

test("the dedicated Keychain item comes next, as the env var its kind needs", () => {
  const oauth = findClaudeCredential(sources({ items: { [KEYCHAIN_SERVICE]: "sk-ant-oat01-stored\n" } }));
  assert.ok(oauth.found);
  assert.deepEqual(oauth.env, { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-stored" });
  const api = findClaudeCredential(sources({ items: { [KEYCHAIN_SERVICE]: "sk-ant-api03-stored" } }));
  assert.ok(api.found);
  assert.deepEqual(api.env, { ANTHROPIC_API_KEY: "sk-ant-api03-stored" });
  // Something that isn't a Claude credential is passed over.
  const junk = findClaudeCredential(sources({ items: { [KEYCHAIN_SERVICE]: "hello" } }));
  assert.equal(junk.found, false);
});

test("the signed-in Claude Code gives only its access token, never the refresh token", () => {
  const s = sources({ claudeCode: () => stored("sk-ant-oat01-live", NOW + 3_600_000) });
  const found = findClaudeCredential(s);
  assert.ok(found.found);
  assert.deepEqual(found.env, { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-live" });
  assert.doesNotMatch(JSON.stringify(found), /refresh|ort01/);
  assert.equal(refreshes.count, 0);
});

test("a token about to expire is refreshed by the signed-in Claude Code, then read again", () => {
  let token = stored("sk-ant-oat01-old", NOW + 60_000);
  const s = sources({
    claudeCode: () => token,
    refresh: () => {
      token = stored("sk-ant-oat01-new", NOW + 8 * 3_600_000);
    },
  });
  const found = findClaudeCredential(s);
  assert.ok(found.found);
  assert.deepEqual(found.env, { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-new" });
});

test("a token that stays stale is NOT RUN with the reason, and no secret in it", () => {
  const s = sources({ claudeCode: () => stored("sk-ant-oat01-old", NOW + MIN_VALID_MS - 120_000) });
  const found = findClaudeCredential(s);
  assert.equal(found.found, false);
  assert.ok(!found.found && /expires in 18 min/.test(found.reason));
  assert.doesNotMatch(JSON.stringify(found), /sk-ant/);
  assert.equal(refreshes.count, 1);
});

test("nothing anywhere says where it looked", () => {
  const found = findClaudeCredential(sources());
  assert.equal(found.found, false);
  assert.ok(!found.found && found.reason.includes(KEYCHAIN_SERVICE));
});

test("signedInAccess ignores malformed or foreign data", () => {
  assert.equal(signedInAccess(undefined), undefined);
  assert.equal(signedInAccess("not json"), undefined);
  assert.equal(signedInAccess(JSON.stringify({ mcpOAuth: {} })), undefined);
  assert.equal(signedInAccess(JSON.stringify({ claudeAiOauth: { accessToken: 42 } })), undefined);
  assert.deepEqual(signedInAccess(stored("sk-ant-oat01-a", 5)), { token: "sk-ant-oat01-a", expiresAt: 5 });
});
