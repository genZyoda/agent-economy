// Agent test mode (`--agent-test`): a copy of Life Alert an agent can drive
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

export interface AgentTestSetup {
  packaged: boolean;
  /** The data folder from --data-dir, resolved with symlinks followed; undefined when not given or missing. */
  dataDir: string | undefined;
  /** The system temp folder, resolved with symlinks followed. */
  tempRoot: string;
  /** HOME as this process sees it, resolved with symlinks followed. */
  home: string;
  /** The saved back office and planner addresses in that data folder; empty means none. */
  backOffice: string;
  plannerApi: string;
}

/** Why agent test mode won't start with this setup; empty when it may. */
export function agentTestRefusals(s: AgentTestSetup): string[] {
  const out: string[] = [];
  if (s.packaged) out.push("The installed app never runs in agent test mode; run it from the repository.");
  if (!s.dataDir) out.push("Agent test mode needs --data-dir=<an existing throwaway folder>.");
  else if (!strictlyInside(s.dataDir, s.tempRoot))
    out.push(`The data folder must be a throwaway folder inside the system temp folder, not ${s.dataDir}.`);
  if (!strictlyInside(s.home, s.tempRoot)) out.push("HOME must be a throwaway folder inside the system temp folder.");
  if (s.backOffice && !isLocalAddress(s.backOffice))
    out.push("The back office address must be on this machine (localhost or 127.0.0.1), or empty.");
  if (s.plannerApi && !isLocalAddress(s.plannerApi)) out.push("The planner address must be on this machine, or empty.");
  return out;
}

/** Wraps fetch so a request to anywhere but this machine fails instead of leaving it. */
export function localOnlyFetch(f: typeof fetch): typeof fetch {
  return (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!isLocalAddress(url)) return Promise.reject(new Error("Agent test mode: refused a request off this machine."));
    return f(input, init);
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
