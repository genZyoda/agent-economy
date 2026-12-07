// Where `npm run test:system` finds a Claude sign-in for its Claude Code model
// steps, so nobody has to paste a token: the throwaway HOME it runs `claude -p`
// in is signed out by design.
//
// In this order, the first that has one wins:
//   1. The environment: CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY.
//   2. A Keychain item you stored once (macOS, opt-in): service
//      `agent-economy-system-test`, holding a `claude setup-token` token or an
//      API key. `security add-generic-password -U -a "$USER" -s agent-economy-system-test -w`
//      asks for the value without echoing it.
//   3. The Claude Code already signed in on this machine (its Keychain item on
//      macOS, ~/.claude/.credentials.json elsewhere): only its current access
//      token, passed to the throwaway session as CLAUDE_CODE_OAUTH_TOKEN for this
//      one run. Its refresh token is never read out or copied, so the run can't
//      rotate it and sign the real Claude Code out. When the access token is
//      close to expiring, the signed-in `claude` is asked to refresh it first
//      (`claude auth status`, in the real HOME), and it is read again.
//   4. None: the steps are reported NOT RUN with the reason.
//
// The value goes only into the child's environment. It is never printed,
// logged, written to a file or put in an argument list, and the result says
// only which source it came from.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isRecord, parseJson } from "../kit/lib/json.ts";

export const KEYCHAIN_SERVICE = "agent-economy-system-test";
export const CLAUDE_CODE_KEYCHAIN_SERVICE = "Claude Code-credentials";
/** A system test takes several minutes; a token with less left than this is refreshed first. */
export const MIN_VALID_MS = 20 * 60_000;

export type ClaudeEnv = { CLAUDE_CODE_OAUTH_TOKEN?: string; ANTHROPIC_API_KEY?: string };
export type ClaudeCredential = { found: true; source: string; env: ClaudeEnv } | { found: false; reason: string };

export type CredentialSources = {
  env: Readonly<Record<string, string | undefined>>;
  /** The secret stored under a Keychain service, or undefined (no item, not macOS, refused). */
  keychain: (service: string) => string | undefined;
  /** The signed-in Claude Code's stored credentials, as text, or undefined. */
  claudeCode: () => string | undefined;
  /** Asks the signed-in Claude Code to refresh its sign-in. */
  refresh: () => void;
  now: () => number;
};

/** A stored secret as the env var Claude Code reads it from: API keys and OAuth tokens differ. */
function asEnv(secret: string): ClaudeEnv | undefined {
  const value = secret.trim();
  if (value.startsWith("sk-ant-api")) return { ANTHROPIC_API_KEY: value };
  if (value.startsWith("sk-ant-")) return { CLAUDE_CODE_OAUTH_TOKEN: value };
  return undefined;
}

/** The access token from Claude Code's stored credentials, and when it expires. Never the refresh token. */
export function signedInAccess(stored: string | undefined): { token: string; expiresAt: number } | undefined {
  if (!stored) return undefined;
  let parsed: unknown;
  try {
    parsed = parseJson(stored);
  } catch {
    return undefined;
  }
  const oauth = isRecord(parsed) ? parsed.claudeAiOauth : undefined;
  if (!isRecord(oauth)) return undefined;
  const { accessToken, expiresAt } = oauth;
  if (typeof accessToken !== "string" || !accessToken.startsWith("sk-ant-")) return undefined;
  return { token: accessToken, expiresAt: typeof expiresAt === "number" ? expiresAt : 0 };
}

export function findClaudeCredential(sources: CredentialSources): ClaudeCredential {
  const { env } = sources;
  if (env.CLAUDE_CODE_OAUTH_TOKEN)
    return { found: true, source: "CLAUDE_CODE_OAUTH_TOKEN", env: { CLAUDE_CODE_OAUTH_TOKEN: env.CLAUDE_CODE_OAUTH_TOKEN } };
  if (env.ANTHROPIC_API_KEY) return { found: true, source: "ANTHROPIC_API_KEY", env: { ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY } };

  const stored = sources.keychain(KEYCHAIN_SERVICE);
  const storedEnv = stored ? asEnv(stored) : undefined;
  if (storedEnv) return { found: true, source: `Keychain item ${KEYCHAIN_SERVICE}`, env: storedEnv };

  let access = signedInAccess(sources.claudeCode());
  if (!access)
    return {
      found: false,
      reason: `no CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY, no Keychain item ${KEYCHAIN_SERVICE}, and no signed-in Claude Code on this machine`,
    };
  if (access.expiresAt - sources.now() < MIN_VALID_MS) {
    sources.refresh();
    access = signedInAccess(sources.claudeCode()) ?? access;
  }
  const left = access.expiresAt - sources.now();
  if (left < MIN_VALID_MS)
    return {
      found: false,
      reason: `the signed-in Claude Code's token ${left > 0 ? `expires in ${Math.round(left / 60_000)} min` : "has expired"} and \`claude auth status\` didn't refresh it`,
    };
  return {
    found: true,
    source: "the signed-in Claude Code on this machine (its current access token only)",
    env: { CLAUDE_CODE_OAUTH_TOKEN: access.token },
  };
}

/** Reads a generic password from the login Keychain; undefined when there is none or it can't be read without asking. */
function readKeychain(service: string): string | undefined {
  if (process.platform !== "darwin") return undefined;
  try {
    // stdio is piped and nothing here is printed; a missing item exits non-zero and throws.
    return execFileSync("/usr/bin/security", ["find-generic-password", "-s", service, "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 10_000,
    }).trim();
  } catch {
    return undefined;
  }
}

function readClaudeCode(): string | undefined {
  if (process.platform === "darwin") return readKeychain(CLAUDE_CODE_KEYCHAIN_SERVICE);
  try {
    return readFileSync(join(homedir(), ".claude", ".credentials.json"), "utf8");
  } catch {
    return undefined;
  }
}

/** The real machine's sources: `claude` is the binary the test found on PATH. */
export function machineSources(claude: string): CredentialSources {
  return {
    env: process.env,
    keychain: readKeychain,
    claudeCode: readClaudeCode,
    refresh: () => {
      try {
        // The real HOME and environment: this is the signed-in Claude Code refreshing its own sign-in.
        execFileSync(claude, ["auth", "status"], { stdio: "ignore", timeout: 60_000 });
      } catch {
        // Not refreshed: the caller says so.
      }
    },
    now: Date.now,
  };
}
