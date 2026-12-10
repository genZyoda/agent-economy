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
// in a bug report costs little, a leaked path, host or token costs a lot.

/** This project's own repository: the only GitHub links and `owner/repo#n` references a report keeps. */
export const PROJECT_REPOSITORY = "genZyoda/agent-economy";

export interface ScrubOptions {
  /** The repository whose links and references are kept (`owner/name`); every other GitHub link becomes `<url>`. */
  repository: string;
  /** Hosts to replace wherever they appear, whatever their suffix: the copy's own origin and its parent domain. */
  privateHosts: readonly string[];
}

const DEFAULTS: ScrubOptions = { repository: PROJECT_REPOSITORY, privateHosts: [] };

/** The placeholders the scrubber writes; a second pass keeps them, so scrubbing scrubbed text changes nothing. */
const PLACEHOLDERS = ["path", "email", "url", "host", "ip", "id", "secret", "repo"] as const;

// Private-use characters fence off the GitHub links kept while the rest is scrubbed; any in the input are dropped first.
const FENCE_OPEN = "\uE000";
const FENCE_CLOSE = "\uE001";

/** Control characters, zero-width and direction marks, and the private-use area (where the fences live). */
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF\uE000-\uF8FF]/g;
const HTML_COMMENT = /<!--[\s\S]*?(?:-->|$)/g;
const HTML_TAG = new RegExp(`<(?!(?:${PLACEHOLDERS.join("|")})>)\\/?[A-Za-z][\\w:-]*(?:\\s[^<>]*)?\\/?>`, "g");
/** A github.com link with no user info, up to the next space: kept (see githubPath) or replaced whole. */
const GITHUB_URL = /\bhttps?:\/\/(?:www\.)?github\.com(?![\w.@:-])[^\s<>"'`]*/gi;
/**
 * GitHub without a scheme: `github.com/owner/name/…`, SSH (`git@github.com:owner/name.git`), git's `From github.com:…`,
 * and any githubusercontent.com host. Kept only for this project's repository on github.com itself.
 */
const GITHUB_BARE = /(?<![\w.-])(?:[\w.-]+@)?((?:[\w-]+\.)*github(?:usercontent)?\.com)(?![\w-])([:/][^\s"'`<>]*)?/gi;
/** Sentence punctuation after a link, which belongs to the sentence. */
const TRAILING_PUNCTUATION = /[).,;:!?\]}]+$/;
/** One plain path segment: no dots alone or doubled, no percent escapes, no colons. */
const PLAIN_SEGMENT = /^[A-Za-z0-9_][\w-]*(?:\.[\w-]+)*$/;
/** The only shapes of path kept after this project's `owner/name`; anything else (`..`, `%2e`, `compare/a...b:c`) is a `<url>`. */
const KEPT_GITHUB_SHAPES = [
  /^$/,
  /^\/(?:issues|pulls|releases|actions|discussions)$/,
  /^\/(?:issues|pull|discussions)\/\d{1,9}$/,
  /^\/pull\/\d{1,9}\/(?:files|commits)$/,
  /^\/commit\/[0-9a-f]{7,40}$/,
  /^\/releases\/tag\/v\d{1,4}\.\d{1,4}\.\d{1,4}$/,
  /^\/actions\/runs\/\d{1,12}$/,
];
const ANY_URL = /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s"'`]+/gi;
const WWW = /\bwww\.[\w-]+(?:\.[\w-]+)+[^\s"'`]*/gi;
const EMAIL = /[\w.+%-]+@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}/g;
/** `user@machine` (a shell prompt, an npm scope aside): a user name and a host name, both private. */
const USER_AT_HOST = /(?<![\w.@-])[\w.-]*\w@[A-Za-z][\w-]*(?:\.[\w-]+)*/g;
const JWT = /\beyJ[\w-]{4,}(?:\.[\w-]+){1,2}/g;
const PREFIXED_SECRET =
  /(?<![\w-])(?:aek_|aep_|sk-|sk_|pk_|rk_|ghp_|gho_|ghs_|ghu_|ghr_|github_pat_|xox[a-z]?-|glpat-|npm_|AIza|AKIA|ASIA)[\w-]{4,}/g;
/**
 * A secret under a key, in prose, config or JSON: any key containing one of these words (access_token, client_secret,
 * "apiKey") or a short one (pwd, pw, auth, session), an optional closing quote, `:` or `=`, and the whole value: a quoted
 * one up to its closing quote (escaped quotes included; with no closing quote, to the end of the line), an unquoted one up
 * to a space, a comma or a closing brace, however short.
 */
const KEY_VALUE_SECRET =
  /\b((?:[\w-]*(?:password|passwd|passphrase|secret|token|api[_-]?key|authorization|cookie|credential|private[_-]?key)[\w-]*)|pwd|pw|auth|session(?:[_-]?id)?)(["']?\s*(?:=>|[:=])\s*)(?:"(?:[^"\\\n]|\\[^\n]?)*(?:"|(?=\n|$))|'(?:[^'\\\n]|\\[^\n]?)*(?:'|(?=\n|$))|(?:(?:Bearer|Basic)\s+)?[^\s,}"']+)/gi;
const BEARER = /\b(Bearer|Basic|Owner)\s+(?=[\w.~+/=-]*[\d_=])[\w.~+/=-]{8,}/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const PATH_TAIL = String.raw`[^\s"'\x60<>()[\]{},;]*`;
const UNIX_PATH = new RegExp(
  String.raw`(?<![\w.-])\/(?:Users|home|private|var|tmp|Volumes|opt|root|mnt|media|run|etc|srv|workspace|workspaces|nix|snap)(?=\/|\b)(?:\/${PATH_TAIL})?`,
  "g",
);
/** `/Users/<name with spaces>/…`: the name runs to the next slash. */
/** Folders under a home folder may hold spaces too, as long as another slash follows; the last part runs to a space. */
const SPACED_TAIL = String.raw`(?:\/[^/\n"'\x60<>]{1,64}?(?=\/))*${PATH_TAIL}`;
const SPACED_HOME = new RegExp(String.raw`(?<![\w.-])\/(?:Users|home)\/[^/\n"'\x60<>]{1,64}?(?=\/)${SPACED_TAIL}`, "gi");
/**
 * `/Users/Jane Doe` at the end of a path: the name and up to two more words, whatever their case. It can take a word
 * of the sentence after a one-word name too; a word too many hidden is the safe side.
 */
const SPACED_HOME_END = /(?<![\w.-])\/(?:Users|home)\/[\w.-]+(?: [\w-]+){1,2}(?![\w/-])/gi;
/** `C:\Users\<name with spaces>\…`, folders with spaces under it, and a spaced name at the end; any case. */
const SPACED_WINDOWS_HOME =
  /\b[A-Za-z]:\\(?:Users|Documents and Settings)\\[^\\\n"'`<>]{1,64}?(?=\\)(?:\\[^\\\n"'`<>]{1,64}?(?=\\))*[^\s"'`<>]*/gi;
const SPACED_WINDOWS_HOME_END = /\b[A-Za-z]:\\(?:Users|Documents and Settings)\\[\w.-]+(?: [\w-]+){1,2}(?![\w\\-])/gi;
/** `Users/<name>/…` and `home/<name>/…` without the leading slash (a path someone shortened). */
const RELATIVE_HOME = new RegExp(String.raw`(?<![\w.-])(?:Users|home)\/[^\s/]+(?:\/${PATH_TAIL})?`, "g");
const HOME_PATH = new RegExp(String.raw`(?<![\w.-])(?:~|\$HOME|\$\{HOME\}|\$USERPROFILE)(?=[/\\])${PATH_TAIL}`, "g");
const WINDOWS_PATH = /\b[A-Za-z]:\\[^\s"'`<>]*/g;
const WINDOWS_VAR_PATH = /%(?:USERPROFILE|HOMEPATH|HOMEDRIVE|APPDATA|LOCALAPPDATA|TEMP|TMP)%[^\s"'`<>]*/gi;
const UNC_PATH = /\\\\[\w.-]+\\[^\s"'`<>]*/g;
const PRIVATE_HOST = /\b(?:[\w-]+\.)+(?:workers\.dev|pages\.dev|local|lan|internal|localhost|home\.arpa|ts\.net)\b/gi;
/** A dotted name: labels and a last label in any case (checked lowercased), not inside a path or right after `@`. */
const HOSTNAME = /(?<![\w.@/\\-])((?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+)([A-Za-z]{2,24})(?![\w-])/g;
const IPV4 = /(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.]*\d)/g;
const IPV6_FULL = /(?<![\w:])(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}(?![\w:])/gi;
const IPV6_SHORT = /(?<![\w:])(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?(?![\w:])/gi;
/** `owner/repo#12` or `owner/repo@sha`: GitHub links these to other repositories' issues and commits. */
const REPO_REF = /(?<![\w./-])([A-Za-z0-9][\w.-]*)\/([\w.-]+)(#\d+|@[0-9a-f]{7,40}\b)/g;
const LONG_RUN = /[A-Za-z0-9_-]{32,}/g;
const LONG_BASE64 = /[A-Za-z0-9+/]{32,}={0,2}/g;
const MENTION = /(^|[^\w`@/.-])@([A-Za-z0-9][\w-]*(?:\/[\w-]+)?)/g;

/** Last labels that are file extensions far more often than hosts: `persona.ts`, `README.md`, `Life Journey.app`. */
const FILE_EXTENSIONS: ReadonlySet<string> = new Set(
  (
    "ts tsx mts cts js jsx mjs cjs json jsonc md mdx txt yml yaml toml lock log html htm css scss sql sh bash zsh fish py rb rs go " +
    "java kt swift cs fs pl ps vb php lua png jpg jpeg gif svg webp ico pdf zip gz tgz tar xz db env ini cfg conf xml csv plist app " +
    "dmg pkg exe dll so dylib wasm map vue test spec bak tmp"
  ).split(" "),
);
/** Generic top-level domains common enough to treat a dotted name ending in one as a host (every two-letter one is too). */
const GENERIC_TLDS: ReadonlySet<string> = new Set(
  (
    "com net org edu gov mil int info biz io dev ai co me xyz online site tech cloud store shop blog page tools space live world " +
    "email family house home network systems solutions digital media agency studio design company group services center works run " +
    "link click host website win club pro name mobi asia jobs travel news art law fun top icu vip one ltd inc llc team chat social " +
    "zone today life land city photo photos codes software engineering computer support"
  ).split(" "),
);
/** The one host left as written: github.com alone (anything under it is a link, handled above). */
const allowedHost = (host: string) => host === "github.com";

/** Whether a dotted name is a host to hide: its last label is a country code or a common generic TLD, not a file extension. */
function isHostName(labels: string, last: string): boolean {
  const host = `${labels}${last}`.toLowerCase();
  const tld = last.toLowerCase();
  if (allowedHost(host) || FILE_EXTENSIONS.has(tld)) return false;
  return tld.length === 2 || GENERIC_TLDS.has(tld);
}

/** A long run that looks like base64 key material: padding, a `+` or `/`, or mixed case with digits. */
const looksLikeBase64 = (run: string) => /=$|\+/.test(run) || (/\d/.test(run) && /[a-z]/.test(run) && /[A-Z]/.test(run));

const sameRepository = (owner: string, name: string, repository: string) => `${owner}/${name}`.toLowerCase() === repository.toLowerCase();

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether a link holds nothing secret-looking: a long run in it is let through only as a 40-hex commit id. */
const cleanLink = (link: string) =>
  scrubSecrets(link) === link && (link.match(/[A-Za-z0-9_-]{32,}/g) ?? []).every((run) => /^[0-9a-f]{40}$/.test(run));

/**
 * Whether the path after github.com (`owner/name…`, with its query and fragment already dropped) is a kept link into
 * `repository`: this project's own repository, in one of KEPT_GITHUB_SHAPES or a plain `blob|tree/<ref>/<path>`.
 */
function keptGithubPath(path: string, repository: string): boolean {
  const parts = /^([^/]+)\/([^/]+?)(\.git)?(\/.*)?$/.exec(path);
  if (!parts) return false;
  const [, owner = "", name = "", dotGit, tail = ""] = parts;
  if (!sameRepository(owner, name, repository)) return false;
  const rest = tail.replace(/\/+$/, "");
  if (dotGit) return rest === "";
  if (KEPT_GITHUB_SHAPES.some((shape) => shape.test(rest))) return true;
  const tree = /^\/(?:blob|tree)\/(.+)$/.exec(rest);
  return !!tree?.[1] && tree[1].split("/").every((segment) => PLAIN_SEGMENT.test(segment));
}

/** A matched link split into the link (query and fragment dropped, trailing slashes too) and its sentence punctuation. */
function splitLink(match: string) {
  const trail = TRAILING_PUNCTUATION.exec(match)?.[0] ?? "";
  const link = match
    .slice(0, match.length - trail.length)
    .replace(/[?#][\s\S]*$/, "")
    .replace(/\/+$/, "");
  return { link, trail };
}

/** The hostnames a copy's origin gives away: the host itself and, with three labels or more, its parent domain. */
export function originHosts(origin: string): string[] {
  try {
    const host = new URL(origin).hostname.toLowerCase();
    if (!host.includes(".") || /^[\d.]+$/.test(host) || host.startsWith("[")) return [];
    const labels = host.split(".");
    return labels.length >= 3 ? [host, labels.slice(1).join(".")] : [host];
  } catch {
    return [];
  }
}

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
 * Cleans text an agent wrote for a public issue: HTML is dropped, and paths, emails, `user@machine`, links (except
 * into this project's repository), hosts, IP addresses, ids, other repositories' references and secrets become
 * `<path>`, `<email>`, `<host>`, `<url>`, `<ip>`, `<id>`, `<repo>` and `<secret>`; `@name` is put in backticks.
 * Pure; tests/feedback-model.test.ts covers each rule.
 */
export function scrubText(text: string, options: Partial<ScrubOptions> = {}): string {
  const { repository, privateHosts } = { ...DEFAULTS, ...options };
  const kept: string[] = [];
  const keep = (value: string) => `${FENCE_OPEN}${kept.push(value) - 1}${FENCE_CLOSE}`;
  let out = text.normalize("NFC").replace(/\r\n?/g, "\n").replace(CONTROL, "");
  // Until nothing changes: one pass would leave `<!<!-- x -->-- marker -->` as a marker, and `<scr<b>ipt>` as a tag.
  for (let pass = 0; pass < 50; pass++) {
    const stripped = out.replace(HTML_COMMENT, "").replace(HTML_TAG, "");
    if (stripped === out) break;
    out = stripped;
  }
  // Only links into this project's own repository are kept, without query or fragment, and only with nothing secret-looking.
  // The whole link up to the next space is matched, so nothing it held (`:fork:main`, `/../../other`) is left behind.
  out = out.replace(GITHUB_URL, (match) => {
    const { link, trail } = splitLink(match);
    const path = link.replace(/^https?:\/\/(?:www\.)?github\.com\/?/i, "");
    return `${keptGithubPath(path, repository) && cleanLink(link) ? keep(link) : "<url>"}${trail}`;
  });
  out = out.replace(GITHUB_BARE, (match, host: string, tail: string | undefined) => {
    const here = /^(?:www\.)?github\.com$/i.test(host) && (!match.includes("@") || /^git@/i.test(match));
    const { link, trail } = splitLink(match);
    if (!tail || link.endsWith(host)) return here ? match : `<url>${trail}`;
    const path = link.slice(link.toLowerCase().indexOf(host.toLowerCase()) + host.length + 1);
    return `${here && keptGithubPath(path, repository) && cleanLink(link) ? keep(link) : "<url>"}${trail}`;
  });
  out = scrubSecrets(out);
  // A link's trailing punctuation (a closing bracket, a full stop) belongs to the sentence, not the link.
  const link = (match: string) => `<url>${/[).,;:!?\]}]*$/.exec(match)?.[0] ?? ""}`;
  out = out.replace(ANY_URL, link).replace(WWW, link);
  // Before user@host: `owner/repo@sha` is a reference, kept only for this project's repository.
  out = out.replace(REPO_REF, (match, owner: string, name: string, ref: string) =>
    sameRepository(owner, name, repository) ? keep(match) : `<repo>${ref.startsWith("#") ? ref : ""}`,
  );
  out = out.replace(EMAIL, "<email>").replace(USER_AT_HOST, "<host>");
  // The host and every name under it (`api.` or `staging.` in front of the parent domain) become one `<host>`.
  for (const host of privateHosts.filter((h) => h.includes(".")))
    out = out.replace(new RegExp(`(?<![\\w.-])(?:[\\w-]+\\.)*${escapeRegExp(host)}(?![\\w-])`, "gi"), "<host>");
  out = out.replace(UUID, "<id>");
  out = out
    .replace(SPACED_HOME, "<path>")
    .replace(SPACED_HOME_END, "<path>")
    .replace(UNIX_PATH, "<path>")
    .replace(RELATIVE_HOME, "<path>")
    .replace(HOME_PATH, "<path>")
    .replace(SPACED_WINDOWS_HOME, "<path>")
    .replace(SPACED_WINDOWS_HOME_END, "<path>")
    .replace(WINDOWS_PATH, "<path>")
    .replace(WINDOWS_VAR_PATH, "<path>")
    .replace(UNC_PATH, "<path>");
  out = out.replace(PRIVATE_HOST, "<host>");
  out = out.replace(HOSTNAME, (match, labels: string, tld: string) => (isHostName(labels, tld) ? "<host>" : match));
  out = out.replace(IPV4, "<ip>").replace(IPV6_FULL, "<ip>");
  out = out.replace(IPV6_SHORT, (match) => (realIpv6(match) ? "<ip>" : match));
  out = out.replace(LONG_RUN, "<secret>");
  out = out.replace(LONG_BASE64, (run) => (looksLikeBase64(run) ? "<secret>" : run));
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
export function scrubTitle(title: string, options: Partial<ScrubOptions> = {}): string {
  const line = scrubText(title, options).replace(/\s+/g, " ").trim();
  const clipped = clipTo(line, FEEDBACK_TITLE_MAX);
  return Array.from(clipped).length >= FEEDBACK_TITLE_MIN ? clipped : "Agent report";
}

/** A scrubbed body: trailing spaces and runs of blank lines tidied, capped. */
export function scrubBody(body: string, options: Partial<ScrubOptions> = {}): string {
  const tidy = scrubText(body, options)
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
  /** This copy's own hostnames (originHosts), scrubbed wherever they appear. */
  privateHosts?: readonly string[];
}

/**
 * The report as it will be sent: title and body scrubbed and capped, the whole payload under FEEDBACK_MAX_BYTES
 * (the body is cut further when multi-byte text makes it larger), checked against the schema.
 */
export function feedbackReport(input: FeedbackInput): FeedbackReport {
  const options = { privateHosts: input.privateHosts ?? [] };
  const base = {
    schema: FEEDBACK_SCHEMA_VERSION,
    installId: input.installId,
    version: /^v?(\d{1,4}\.\d{1,4}\.\d{1,4})/.exec(input.version.trim())?.[1] ?? "0.0.0",
    kind: input.kind,
    area: input.area,
    source: input.source,
    harness: input.harness,
    title: scrubTitle(input.title, options),
  };
  let body = scrubBody(input.body, options);
  while (bytes({ ...base, body }) > FEEDBACK_MAX_BYTES) {
    const over = bytes({ ...base, body }) - FEEDBACK_MAX_BYTES;
    body = clipTo(body, Math.max(0, Array.from(body).length - Math.max(16, Math.ceil(over / 2))));
  }
  return FeedbackReport.parse({ ...base, body });
}
