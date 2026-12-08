// Removed integrations, switched off in the harness. The owner's Remove (in the desktop app) hides an app in the
// back office, which keeps the briefs off it; this makes the harness agree, so no session can call it either.
//
//   Claude Code  a deny rule `mcp__<server>` in ~/.claude/settings.json `permissions.deny`, one per server the kit
//                saw behind the app (claude.ai connectors too: `mcp__claude_ai_<Name>`). Restore takes the rule out.
//                The kit removes only rules it added itself (kept in its state), never one the owner wrote.
//
// Nothing is disconnected or deleted: sign-ins stay, and Restore undoes it. A settings file that isn't valid JSON is
// left alone. Runs with the integrations check (../lib/integrations.ts), so it applies at the next session start.
import { existsSync, readFileSync, statSync } from "node:fs";
import { writeFileAtomic } from "./config.ts";
import { isArray, isRecord, parseJson } from "./json.ts";

/** Claude Code's rule for every tool of one MCP server. */
export const denyRule = (serverKey: string) => `mcp__${serverKey}`;

/**
 * Settings with the kit's deny rules set to exactly `wanted`: adds the missing ones, removes the ones it added before
 * (`added`) that are no longer wanted, and leaves every other rule alone. Returns the new settings (the same object when
 * nothing changed) and the rules the kit now owns.
 */
export function withDenies(
  settings: Record<string, unknown>,
  wanted: readonly string[],
  added: readonly string[],
): { settings: Record<string, unknown>; added: string[] } {
  const permissions = isRecord(settings.permissions) ? settings.permissions : {};
  const current = isArray(permissions.deny) ? permissions.deny.filter((r): r is string => typeof r === "string") : [];
  const want = new Set(wanted);
  const ours = new Set(added);
  // A rule already there that the kit didn't add is the owner's: it stays, and stays theirs.
  const owned = [...want].filter((r) => ours.has(r) || !current.includes(r));
  const kept = current.filter((r) => !ours.has(r) || want.has(r));
  const next = [...kept, ...[...want].filter((r) => !kept.includes(r))];
  const same = next.length === current.length && next.every((r, i) => r === current[i]);
  if (same) return { settings, added: owned.sort() };
  const nextPermissions: Record<string, unknown> = { ...permissions };
  if (next.length) nextPermissions.deny = next;
  else delete nextPermissions.deny;
  const out: Record<string, unknown> = { ...settings };
  if (Object.keys(nextPermissions).length) out.permissions = nextPermissions;
  else delete out.permissions;
  return { settings: out, added: owned.sort() };
}

/**
 * Applies `wanted` to Claude Code's settings file. Returns the rules the kit now owns, or `added` unchanged when the
 * file can't be read as a JSON object (it is never overwritten then).
 */
export function applyClaudeDenies(path: string, wanted: readonly string[], added: readonly string[]): string[] {
  let settings: Record<string, unknown> = {};
  let before = "";
  if (existsSync(path)) {
    try {
      before = readFileSync(path, "utf8");
      const parsed: unknown = before.trim() ? parseJson(before) : {};
      if (!isRecord(parsed)) return [...added];
      settings = parsed;
    } catch {
      return [...added];
    }
  } else if (!wanted.length) return [];
  const result = withDenies(settings, wanted, added);
  if (result.settings !== settings) {
    const mode = existsSync(path) ? statSync(path).mode & 0o777 : 0o644;
    writeFileAtomic(path, JSON.stringify(result.settings, null, 2) + "\n", mode);
  }
  return result.added;
}
