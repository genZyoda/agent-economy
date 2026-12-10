// Agent test mode (`--agent-test`): a copy of Life Journey an agent can drive
// without touching the owner's screen, browser, T3 Code, Finder, sign-ins or
// back office. Windows stay hidden, the profile and HOME are throwaway
// folders, every network request stays on this machine, and every hand-off to
// the OS (a link, a sign-in browser, Finder, the clipboard, a dialog) is
// written to a log the test reads instead of reaching the OS.
//
// These are the pure rules; main.ts applies them and scripts/agent-test.ts
// drives a copy in this mode. The mode refuses to start rather than run
// against anything real.
import { isAbsolute, relative } from "node:path";
import { z } from "zod";

export const AGENT_TEST_FLAG = "--agent-test";
/** The hand-off log, inside the throwaway data folder. */
export const HANDOFF_LOG = "handoffs.jsonl";
/** The process exit code when the mode refuses to start. */
export const REFUSED_EXIT = 3;

/** A web address served by this machine: http(s) on localhost or a loopback IP. */
export function isLocalAddress(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (!["http:", "https:", "ws:", "wss:"].includes(u.protocol) || u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  return host === "localhost" || host === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(host);
}

/** True when `child` is strictly inside `parent`; both must already be real, absolute paths. */
export function strictlyInside(child: string, parent: string): boolean {
  if (!isAbsolute(child) || !isAbsolute(parent)) return false;
  const rel = relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * Chromium's switch that keeps it off the macOS Keychain. The app also sets it with appendSwitch, but Chromium's
 * network service, which reads the cookie key, only reliably sees it on the command line the process started with
 * (Electron's own tests pass it there, electron/electron#53790). So every launch an agent makes puts it there, and
 * agent test mode refuses to start without it: an agent-driven copy never shows a "Safe Storage" Keychain prompt.
 */
export const MOCK_KEYCHAIN_FLAG = "--use-mock-keychain";

/** The arguments for an Electron launch, with the switch added last (after the app's folder). */
export function electronArgs(...args: string[]): string[] {
  return [...args, MOCK_KEYCHAIN_FLAG];
}

export interface AgentTestSetup {
  packaged: boolean;
  /** --use-mock-keychain is on the command line this process started with. */
  mockKeychain: boolean;
  /** --demo was given too: that would run the ordinary visible app, so it is refused. */
  demo: boolean;
  /** The data folder from --data-dir, resolved with symlinks followed; undefined when not given or missing. */
  dataDir: string | undefined;
  /** The system temp folder, resolved with symlinks followed. */
  tempRoot: string;
  /** HOME as this process sees it, resolved with symlinks followed. */
  home: string;
  /** The saved back office and planner addresses in that data folder; empty means none. */
  backOffice: string;
  plannerApi: string;
  /** The `t3` from --t3-bin, resolved with symlinks followed; undefined when not given or missing. */
  t3Bin: string | undefined;
  /** The folder of the repository's synthetic `t3` (test/e2e), resolved the same way. */
  fakeT3Dir: string;
}

/** Why agent test mode won't start with this setup; empty when it may. */
export function agentTestRefusals(s: AgentTestSetup): string[] {
  const out: string[] = [];
  if (s.packaged) out.push("The installed app never runs in agent test mode; run it from the repository.");
  if (s.demo) out.push("Agent test mode can't be combined with --demo, which runs the ordinary visible app.");
  if (!s.mockKeychain)
    out.push(`Agent test mode must be started with ${MOCK_KEYCHAIN_FLAG} on its command line, so nothing asks the Keychain.`);
  if (!s.dataDir) out.push("Agent test mode needs --data-dir=<an existing throwaway folder>.");
  else if (!strictlyInside(s.dataDir, s.tempRoot))
    out.push(`The data folder must be a throwaway folder inside the system temp folder, not ${s.dataDir}.`);
  if (!strictlyInside(s.home, s.tempRoot)) out.push("HOME must be a throwaway folder inside the system temp folder.");
  if (s.backOffice && !isLocalAddress(s.backOffice))
    out.push("The back office address must be on this machine (localhost or 127.0.0.1), or empty.");
  if (s.plannerApi && !isLocalAddress(s.plannerApi)) out.push("The planner address must be on this machine, or empty.");
  if (s.t3Bin && !syntheticCommand(s.t3Bin, s.fakeT3Dir, s.tempRoot))
    out.push("--t3-bin must be the synthetic t3 in test/e2e or a script in the temp folder, never T3 Code's own.");
  return out;
}

/**
 * A command agent test mode may run in place of T3 Code's, Claude Code's or Codex's: one of the synthetic stand-ins
 * in test/e2e, or a script in the temp folder. `real` is the command's path with symlinks followed. Checked at
 * launch and again each time the mode looks for a command, since the tour notices one installed later.
 */
export function syntheticCommand(real: string, fakeDir: string, tempRoot: string): boolean {
  return strictlyInside(real, fakeDir) || strictlyInside(real, tempRoot);
}

/**
 * Where agent test mode looks for Claude Code and Codex: only those of the usual places that are inside its
 * throwaway HOME (never /opt/homebrew or /Applications, where the owner's real ones are).
 */
export function agentTestCandidates(candidates: readonly string[], home: string): string[] {
  return candidates.filter((p) => strictlyInside(p, home));
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MAX_HOPS = 10;

/**
 * Wraps fetch so a request to anywhere but this machine fails instead of
 * leaving it, redirects included: they are followed here, one hop at a time,
 * and each hop is checked before it is made. `blocked` hears each refusal.
 */
export function localOnlyFetch(f: typeof fetch, blocked: (url: string) => void = () => undefined): typeof fetch {
  const refuse = (url: string) => {
    blocked(url);
    return new Error("Agent test mode: refused a request off this machine.");
  };
  return async (input, init) => {
    let url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!isLocalAddress(url)) throw refuse(url);
    // "manual" hands the redirect back unfollowed and "error" fails on one: neither leaves the machine.
    if (init?.redirect === "manual" || init?.redirect === "error") return f(input, init);
    let next: RequestInit = { ...init, redirect: "manual" };
    let res = await f(input, next);
    for (let hop = 0; REDIRECTS.has(res.status); hop++) {
      const location = res.headers.get("location");
      if (!location) return res;
      if (hop >= MAX_HOPS) throw new Error("Agent test mode: too many redirects.");
      url = new URL(location, url).href;
      if (!isLocalAddress(url)) throw refuse(url);
      // As browsers do: 303, and 301/302 after a POST, become a GET without a body.
      const method = (next.method ?? "GET").toUpperCase();
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST"))
        next = { ...next, method: "GET", body: null };
      res = await f(url, next);
    }
    return res;
  };
}

/** What a hand-off would have done, one JSON object per line in the hand-off log. */
export const HandOffSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("open"), url: z.string() }),
  z.object({ kind: z.literal("signIn"), url: z.string() }),
  z.object({ kind: z.literal("reveal"), path: z.string() }),
  z.object({ kind: z.literal("clipboard"), text: z.string() }),
  z.object({ kind: z.literal("dialog"), title: z.string() }),
  z.object({ kind: z.literal("blocked"), url: z.string() }),
]);
export type HandOff = z.infer<typeof HandOffSchema>;

/** Reads the hand-off log; lines that don't parse are dropped. */
export function parseHandOffs(text: string): HandOff[] {
  const out: HandOff[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed = HandOffSchema.safeParse(JSON.parse(line));
      if (parsed.success) out.push(parsed.data);
    } catch {
      // A torn line from a crash: skip it.
    }
  }
  return out;
}
