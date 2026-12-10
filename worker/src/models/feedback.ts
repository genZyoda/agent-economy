// Agent reports: when agent-economy itself gets in an agent's way (a tool
// error, a confusing result, something missing, a doc that's wrong), the agent
// files a short report, and the maintainer's relay turns it into a public
// issue on the project's GitHub repository. This is the one place text an
// agent wrote leaves a copy, so it is bounded here: a fixed set of fields, a
// scrubber that runs on the title and body before anything is sent (paths,
// emails, addresses, hosts, ids and secrets become placeholders), length caps
// after scrubbing, and the usage report's off switch turns it off too. See "Agent reports" in the README.
import { z } from "zod";
import { isLocalOrigin, saysOff, TELEMETRY_ENDPOINT } from "./telemetry.ts";

/** Where reports go: the usage-numbers collector's host, its feedback path. */
export const FEEDBACK_ENDPOINT = new URL("/v1/feedback", TELEMETRY_ENDPOINT).toString();

/** The relay's own schema version for a report; the collector accepts only versions it knows. */
export const FEEDBACK_SCHEMA_VERSION = 1;

/** The collector refuses a body larger than this, in bytes. */
export const FEEDBACK_MAX_BYTES = 8192;
export const FEEDBACK_TITLE_MAX = 120;
export const FEEDBACK_TITLE_MIN = 3;
export const FEEDBACK_BODY_MAX = 4000;

export const FEEDBACK_KINDS = ["bug", "friction", "idea"] as const;
export const FEEDBACK_AREAS = [
  "install",
  "update",
  "memory",
  "inbox",
  "runs",
  "briefs",
  "mcp",
  "kit",
  "desktop",
  "approval-page",
  "docs",
  "other",
] as const;
export const FEEDBACK_SOURCES = ["agent", "app"] as const;
export const FEEDBACK_HARNESSES = ["claude-code", "codex", "opencode", "other", "unknown"] as const;

/** Exactly what the collector receives: nothing else has a field to go in. */
export const FeedbackReport = z.strictObject({
  schema: z.literal(FEEDBACK_SCHEMA_VERSION),
  installId: z.uuid(),
  version: z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/),
  kind: z.enum(FEEDBACK_KINDS),
  area: z.enum(FEEDBACK_AREAS),
  source: z.enum(FEEDBACK_SOURCES),
  harness: z.enum(FEEDBACK_HARNESSES),
  title: z.string().min(FEEDBACK_TITLE_MIN).max(FEEDBACK_TITLE_MAX),
  body: z.string().max(FEEDBACK_BODY_MAX),
});
export type FeedbackReport = z.infer<typeof FeedbackReport>;

/**
 * Where this copy sends reports, or null when it doesn't: the usage report's switch (TELEMETRY=off) turns both off, a
 * copy on localhost never sends, and a TELEMETRY_URL elsewhere moves reports to the same host's /v1/feedback (https only).
 */
export function feedbackTarget(settings: { TELEMETRY?: string | undefined; TELEMETRY_URL?: string | undefined; ORIGIN: string }) {
  if (saysOff(settings.TELEMETRY) || isLocalOrigin(settings.ORIGIN)) return null;
  const own = settings.TELEMETRY_URL?.trim();
  if (!own) return FEEDBACK_ENDPOINT;
  try {
    const url = new URL(own);
    return url.protocol === "https:" ? new URL("/v1/feedback", url).toString() : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// The scrubber. Reports become public issues, so whatever an agent wrote is
// cleaned here before it leaves: each rule replaces what it finds with a
// placeholder in angle brackets. It is deliberately broad: a stray placeholder
// in a bug report costs little, a leaked path or token costs a lot.

// Private-use characters fence off the GitHub links kept while the rest is scrubbed; any in the input are dropped first.
const FENCE_OPEN = "";
const FENCE_CLOSE = "";

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁠-⁤﻿-]/g;
const HTML_COMMENT = /<!--[\s\S]*?(?:-->|$)/g;
/** Any tag except the scrubber's own placeholders, so scrubbing scrubbed text changes nothing. */
const HTML_TAG = /<(?!(?:path|email|url|host|ip|id|secret)>)\/?[A-Za-z][\w:-]*(?:\s[^<>]*)?\/?>/g;
/** A github.com link with no user info, query or fragment; the path keeps only plain characters. */
const GITHUB_URL = /\bhttps?:\/\/(?:www\.)?github\.com(?![\w.@:-])(?:\/[\w.~%/-]*)?(?:[?#][^\s<>"'`]*)?/gi;
const ANY_URL = /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s"'`]+/gi;
const WWW = /\bwww\.[\w-]+(?:\.[\w-]+)+[^\s"'`]*/gi;
const EMAIL = /[\w.+%-]+@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}/g;
const JWT = /\beyJ[\w-]{4,}(?:\.[\w-]+){1,2}/g;
const PREFIXED_SECRET =
  /(?<![\w-])(?:aek_|aep_|sk-|sk_|pk_|rk_|ghp_|gho_|ghs_|ghu_|ghr_|github_pat_|xox[a-z]?-|glpat-|npm_|AIza|AKIA|ASIA)[\w-]{4,}/g;
const KEY_VALUE_SECRET =
  /\b(password|passwd|secret|token|api[_-]?key|authorization|cookie)(\s*[:=]\s*)("?)(?:(?:Bearer|Basic)\s+)?[^\s"']{6,}\3/gi;
const BEARER = /\b(Bearer|Basic|Owner)\s+(?=[\w.~+/=-]*[\d_=])[\w.~+/=-]{8,}/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const UNIX_PATH =
  /(?<![\w.-])\/(?:Users|home|private|var|tmp|Volumes|opt|root|mnt|etc|srv|workspace|workspaces)(?=\/|\b)(?:\/[^\s"'`<>()[\]{},;]*)?/g;
const HOME_PATH = /(?<![\w.-])~\/[^\s"'`<>()[\]{},;]*/g;
const WINDOWS_PATH = /\b[A-Za-z]:\\[^\s"'`<>]*/g;
const UNC_PATH = /\\\\[\w.-]+\\[^\s"'`<>]*/g;
const PRIVATE_HOST = /\b(?:[\w-]+\.)+(?:workers\.dev|pages\.dev|local|lan|internal|localhost|home\.arpa|ts\.net)\b/gi;
const IPV4 = /(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.]*\d)/g;
const IPV6_FULL = /(?<![\w:])(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}(?![\w:])/gi;
const IPV6_SHORT = /(?<![\w:])(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?(?![\w:])/gi;
const LONG_RUN = /[A-Za-z0-9+/_-]{32,}={0,2}/g;
const MENTION = /(^|[^\w`@/.-])@([A-Za-z0-9][\w-]*(?:\/[\w-]+)?)/g;

/** A long unbroken run that looks like key material: all hex, or mixed case with digits (an identifier rarely is). */
function looksLikeKey(run: string): boolean {
  if (/^[0-9a-f]+$/i.test(run.replace(/=+$/, ""))) return true;
  return /\d/.test(run) && /[a-z]/.test(run) && /[A-Z]/.test(run);
}

/** A run of 32+ key-like characters (a commit SHA in a github.com link path is let through: 40 hex). */
const looksLikeSecretRun = (part: string) => part.length >= 32 && !/^[0-9a-f]{40}$/.test(part) && looksLikeKey(part);

function scrubSecrets(text: string): string {
  return text
    .replace(JWT, "<secret>")
    .replace(PREFIXED_SECRET, "<secret>")
    .replace(KEY_VALUE_SECRET, (_m, key: string, sep: string) => `${key}${sep}<secret>`)
    .replace(BEARER, (_m, scheme: string) => `${scheme} <secret>`);
}

/** An IPv6-looking match that is really one (two colons in a row, or eight groups), not a word like "a::b". */
const realIpv6 = (match: string) => match.length >= 3 && /[0-9]/.test(match);

/**
 * Cleans text an agent wrote for a public issue: HTML is dropped, and paths, emails, links (except github.com ones),
 * private hosts, IP addresses, ids and secrets become `<path>`, `<email>`, `<url>`, `<host>`, `<ip>`, `<id>` and
 * `<secret>`; `@name` is put in backticks so it pings nobody. Pure; tests/feedback-model.test.ts covers each rule.
 */
export function scrubText(text: string): string {
  const kept: string[] = [];
  const keep = (value: string) => `${FENCE_OPEN}${kept.push(value) - 1}${FENCE_CLOSE}`;
  let out = text.normalize("NFC").replace(/\r\n?/g, "\n").replace(CONTROL, "");
  out = out.replace(HTML_COMMENT, "").replace(HTML_TAG, "");
  // A github.com link is kept without its query or fragment, unless its path holds something secret-looking.
  out = out.replace(GITHUB_URL, (link) => {
    const path = link.replace(/[?#][\s\S]*$/, "").replace(/\/+$/, "");
    return scrubSecrets(path) === path && !path.split("/").some(looksLikeSecretRun) ? keep(path) : "<url>";
  });
  out = scrubSecrets(out);
  // A link's trailing punctuation (a closing bracket, a full stop) belongs to the sentence, not the link.
  const link = (match: string) => `<url>${/[).,;:!?\]}]*$/.exec(match)?.[0] ?? ""}`;
  out = out.replace(ANY_URL, link).replace(WWW, link);
  out = out.replace(EMAIL, "<email>");
  out = out.replace(UUID, "<id>");
  out = out.replace(UNIX_PATH, "<path>").replace(HOME_PATH, "<path>").replace(WINDOWS_PATH, "<path>").replace(UNC_PATH, "<path>");
  out = out.replace(PRIVATE_HOST, "<host>");
  out = out.replace(IPV4, "<ip>").replace(IPV6_FULL, "<ip>");
  out = out.replace(IPV6_SHORT, (match) => (realIpv6(match) ? "<ip>" : match));
  out = out.replace(LONG_RUN, (run) => (looksLikeKey(run) ? "<secret>" : run));
  out = out.replace(MENTION, (_m, before: string, name: string) => `${before}\`@${name}\``);
  out = out.replace(new RegExp(`${FENCE_OPEN}(\\d+)${FENCE_CLOSE}`, "g"), (_m, i: string) => kept[Number(i)] ?? "");
  return out;
}

/** The first `max` characters (whole code points), with an ellipsis when anything was cut. */
function clipTo(text: string, max: number): string {
  const points = Array.from(text);
  return points.length <= max ? text : `${points.slice(0, Math.max(0, max - 1)).join("")}…`;
}

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/** A scrubbed title: one line, collapsed spaces, capped; a title scrubbing left too short says what it was. */
export function scrubTitle(title: string): string {
  const line = scrubText(title).replace(/\s+/g, " ").trim();
  const clipped = clipTo(line, FEEDBACK_TITLE_MAX);
  return Array.from(clipped).length >= FEEDBACK_TITLE_MIN ? clipped : "Agent report";
}

/** A scrubbed body: trailing spaces and runs of blank lines tidied, capped. */
export function scrubBody(body: string): string {
  const tidy = scrubText(body)
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return clipTo(tidy, FEEDBACK_BODY_MAX);
}

export interface FeedbackInput {
  installId: string;
  version: string;
  kind: (typeof FEEDBACK_KINDS)[number];
  area: (typeof FEEDBACK_AREAS)[number];
  source: (typeof FEEDBACK_SOURCES)[number];
  harness: (typeof FEEDBACK_HARNESSES)[number];
  title: string;
  body: string;
}

/**
 * The report as it will be sent: title and body scrubbed and capped, the whole payload under FEEDBACK_MAX_BYTES
 * (the body is cut further when multi-byte text makes it larger), checked against the schema.
 */
export function feedbackReport(input: FeedbackInput): FeedbackReport {
  const base = {
    schema: FEEDBACK_SCHEMA_VERSION,
    installId: input.installId,
    version: /^v?(\d{1,4}\.\d{1,4}\.\d{1,4})/.exec(input.version.trim())?.[1] ?? "0.0.0",
    kind: input.kind,
    area: input.area,
    source: input.source,
    harness: input.harness,
    title: scrubTitle(input.title),
  };
  let body = scrubBody(input.body);
  while (bytes({ ...base, body }) > FEEDBACK_MAX_BYTES) {
    const over = bytes({ ...base, body }) - FEEDBACK_MAX_BYTES;
    body = clipTo(body, Math.max(0, Array.from(body).length - Math.max(16, Math.ceil(over / 2))));
  }
  return FeedbackReport.parse({ ...base, body });
}
