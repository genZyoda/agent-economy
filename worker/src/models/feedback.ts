// Agent reports: when agent-economy itself gets in an agent's way (a tool
// error, a confusing result, something missing, a doc that's wrong), the agent
// files a short report, and the maintainer's relay turns it into a public
// issue on the project's GitHub repository. This is the one place text an
// agent wrote leaves a copy, so it is bounded here: a fixed set of fields, a
// scrubber that runs on the title and body before anything is sent (paths,
// emails, addresses, hosts, ids and secrets become placeholders), length caps
// after scrubbing, and the usage report's off switch turns it off too. See "Agent reports" in docs/privacy.md.
import { z } from "zod";
import { REPO_PATHS } from "./repo-paths.ts";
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
const PLACEHOLDERS = ["path", "email", "url", "host", "ip", "id", "secret", "repo", "redacted"] as const;

// Private-use characters fence off the GitHub links kept while the rest is scrubbed; any in the input are dropped first.
const FENCE_OPEN = "\uE000";
const FENCE_CLOSE = "\uE001";

/**
 * Control characters, invisible ones (soft hyphens, zero-width and direction marks, variation selectors, fillers, Unicode
 * tags) and the private-use area (where the fences live): dropped first, so nothing can hide inside a word.
 */
const CONTROL =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uE000-\uF8FF]|\uDB40[\uDC00-\uDC7F]/g;
/** A regex-escaped dot between word characters (`mirror\.example\.com`), read as a dot so the host rules see the host. */
const ESCAPED_DOT = /(?<=\w)\\+\.(?=\w)/g;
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
 * "apiKey") or a short one (pwd, pw, auth, session), an optional closing quote (JSON-escaped too), `:`, `=` or `=>`, and
 * the whole value. A quoted or bracketed value ("…", '…', `…`, """…""", curly quotes, «…», (…), […], {…}, <…>, or
 * JSON-escaped \"…\") runs to its closing mark, escaped quotes included, or to the end of the line when it never closes;
 * an unquoted one runs to a space, a comma or a closing brace or bracket, however short. A value that is already a placeholder is
 * left alone.
 */
/** `:`, `=` or `=>`, and the same written another way: `->`, `%3D`, `\x3d`, `\u003d`, `&#61;`, `&equals;`, `= =`. */
const SEPARATOR = String.raw`(?:=>|->|%3d|\\x3d|\\u003d|&#0*61;|&#x0*3d;|&equals;|[:=])(?:\s*=(?!>))?`;
const KEY_VALUE_SECRET = new RegExp(
  [
    String.raw`\b((?:[\w-]*(?:password|passwd|passphrase|secret|token|api[_-]?key|authorization|cookie|credential|private[_-]?key)[\w-]*)|[\w-]*key|pwd|pw|pass(?:code)?|pin|otp|sid|auth|session(?:[_-]?id)?)`,
    String.raw`(\\*["'\x60]?\s*${SEPARATOR}\s*)`,
    `(?![=>]|<(?:${PLACEHOLDERS.join("|")})>)(?:`,
    [
      String.raw`"{3}[\s\S]*?(?:"{3}|$)`,
      String.raw`'{3}[\s\S]*?(?:'{3}|$)`,
      String.raw`\\+"[^\n]*?(?:\\+"|(?=\n|$))`,
      String.raw`\\+'[^\n]*?(?:\\+'|(?=\n|$))`,
      String.raw`"(?:[^"\\\n]|\\[^\n]?)*(?:"|(?=\n|$))`,
      String.raw`'(?:[^'\\\n]|\\[^\n]?)*(?:'|(?=\n|$))`,
      String.raw`\x60[^\x60\n]*(?:\x60|(?=\n|$))`,
      String.raw`[\u201C\u201D][^\u201C\u201D\n]*(?:[\u201C\u201D]|(?=\n|$))`,
      String.raw`[\u2018\u2019][^\u2018\u2019\n]*(?:[\u2018\u2019]|(?=\n|$))`,
      String.raw`\u00AB[^\u00BB\n]*(?:\u00BB|(?=\n|$))`,
      String.raw`\u2039[^\u203A\n]*(?:\u203A|(?=\n|$))`,
      String.raw`\([^)\n]*(?:\)|(?=\n|$))`,
      String.raw`\[[^\]\n]*(?:\]|(?=\n|$))`,
      String.raw`\{[^}\n]*(?:\}|(?=\n|$))`,
      String.raw`<[^>\n]*(?:>|(?=\n|$))`,
      String.raw`(?:(?:Bearer|Basic|Token|Bot|Digest)\s+)?[^\s,})\]"'\x60]+`,
    ].join("|"),
    ")",
  ].join(""),
  "gi",
);
/**
 * Headers whose whole value is a credential, whatever its scheme (`Authorization: Token …`, `Digest … response="…"`, every
 * cookie in `Cookie: a=b; sid=…`): the value runs to the end of the line.
 */
const CREDENTIAL_HEADER = /\b((?:proxy-)?authorization|(?:set-)?cookie)(\\*["'\x60]?\s*(?:=>|[:=])[ \t]*)[^\n]*/gi;
const BEARER = /\b(Bearer|Basic|Owner|Token|Bot|Digest|Negotiate|NTLM)\s+(?=[\w.~+/=-]*[\d_=])[\w.~+/=-]{8,}/g;
/** A phone or card number written in groups (`+1 (555) 123-4567`, `4111 1111 1111 1111`): nine digits or more. */
const DIGIT_GROUPS = /(?<!\w|\d[.:])\+?\(?\d{1,4}\)?(?:[ .-]?\(?\d{2,4}\)?){2,5}(?!\w|[.:]\d)/g;
/** An address written with dashes, as cloud host names do: `ip-10-0-0-5`, `10-0-0-5`. */
const DASHED_IP = /(?<![\w-])(?:ip-)?(?:\d{1,3}-){3}\d{1,3}(?![\w-])/gi;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const PATH_TAIL = String.raw`[^\s"'\x60<>()[\]{},;]*`;
const UNIX_PATH = new RegExp(
  String.raw`(?<![\w.-])\/(?:Users|home|private|var|tmp|Volumes|opt|root|mnt|media|run|etc|srv|workspace|workspaces|nix|snap)(?=\/|\b)(?:\/${PATH_TAIL})?`,
  "g",
);
/**
 * Once a home folder starts, the rest of the path is the user's: `Users`, `home` or `Documents and Settings` after any
 * separator (`/Users/`, `C:\Users\`, JSON-escaped `C:\\Users\\`, `/mnt/c/Users/`, `/cygdrive/c/Users/`,
 * `\\wsl$\Ubuntu\home\`, any case), or a home variable (`~/`, `$HOME/`, `%USERPROFILE%\`). The match starts where the path
 * does and runs to a quote, `<`, `>`, a backtick or the end of the line, spaces included (an apostrophe inside a name, as
 * in O'Brien, too). Names and folders can hold anything, so the rest of the line goes with them; a few words too many
 * hidden is the safe side.
 */
const HOME_REST = String.raw`(?:[^"'\x60<>\n\uE000\uE001]|(?<=\p{L})'(?=\p{L}))*`;
const HOME_ANY = new RegExp(
  String.raw`[^\s"'\x60<>\uE000\uE001]*?[\\/]{1,2}(?:Users|home|Documents and Settings)[\\/]{1,2}${HOME_REST}`,
  "giu",
);
/** `Users/<name>/…` and `home/<name>/…` without the leading slash (a path someone shortened). */
const RELATIVE_HOME = new RegExp(String.raw`(?<![\w.-])(?:Users|home)\/${HOME_REST}`, "gu");
const HOME_PATH = new RegExp(
  String.raw`(?<![\w.-])(?:~[\w.-]*|\$HOME|\$\{HOME\}|\$USERPROFILE|\$env:USERPROFILE|\$env:HOME|%(?:USERPROFILE|HOMEPATH|HOMEDRIVE|APPDATA|LOCALAPPDATA|TEMP|TMP|ONEDRIVE)%)(?=[/\\])${HOME_REST}`,
  "giu",
);
/**
 * Any other absolute path takes the rest of its line too (`/Volumes/Work/Acme Corp docs/plan.md`, `D:\Work\Acme Corp\x`,
 * `\\server\share\Team A\x`): folder names can hold spaces, and only this repository's own paths are kept. The back
 * office's own API routes (`/v1/…`) are left for the last stage.
 */
const ABSOLUTE_PATH = new RegExp(
  [
    String.raw`(?<![\w.:/\\<>-])\/(?!v1\/|oauth\/|\.well-known\/)[\w.$@+-]+\/${HOME_REST}`,
    String.raw`\b[A-Za-z]:[\\/]${HOME_REST}`,
    String.raw`\\\\[\w.$-]+\\${HOME_REST}`,
  ].join("|"),
  "gu",
);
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

/** Top-level domains that are file extensions too: a name with two labels or more before one is a host. */
const EXTENSION_TLDS: ReadonlySet<string> = new Set(["app", "md", "sh", "rs", "pl", "py", "so", "zip", "ps", "mov"]);

/**
 * Whether a dotted name is a host to hide: its last label is a country code or a common generic TLD and not a file
 * extension, or a TLD that is also an extension with two labels or more before it. This repository's own file names stay.
 */
function isHostName(labels: string, last: string): boolean {
  const host = `${labels}${last}`.toLowerCase();
  const tld = last.toLowerCase();
  if (allowedHost(host) || REPO_NAMES.has(`${labels}${last}`)) return false;
  if (FILE_EXTENSIONS.has(tld)) return EXTENSION_TLDS.has(tld) && labels.split(".").length > 2;
  return tld.length === 2 || GENERIC_TLDS.has(tld);
}

/** A long run that looks like base64 key material: padding, a `+` or `/`, or mixed case with digits. */
const looksLikeBase64 = (run: string) => /=$|\+/.test(run) || (/\d/.test(run) && /[a-z]/.test(run) && /[A-Z]/.test(run));

const sameRepository = (owner: string, name: string, repository: string) => `${owner}/${name}`.toLowerCase() === repository.toLowerCase();

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * One of this copy's hostnames anywhere: the leftmost match takes everything joined to its front (labels, dots,
 * `*`, percent escapes), and a dot may be written `%2E`, `[.]` or as a full-width or ideographic full stop.
 */
const privateHostPattern = (host: string) =>
  new RegExp(
    String.raw`[\w%.*\[\]\u3002\uFF0E\uFF61-]*` +
      escapeRegExp(host).replace(/\\\./g, String.raw`(?:[.\u3002\uFF0E\uFF61]|%2e|\[\.\])`) +
      String.raw`(?![\w-])`,
    "gi",
  );

/** The first label of the shortest of this copy's hostnames (its parent domain), when it is long enough to be a name. */
function ownLabel(privateHosts: readonly string[]): string | undefined {
  const parent = privateHosts.filter((host) => host.includes(".")).sort((a, b) => a.length - b.length)[0];
  const label = parent?.split(".")[0];
  return label && label.length >= 3 ? label : undefined;
}

/** Whether a kept link names nothing private: none of this copy's hosts, no home folder and no host-shaped segment. */
function privateFreeLink(link: string, privateHosts: readonly string[]): boolean {
  if (privateHosts.some((host) => host.includes(".") && privateHostPattern(host).test(link))) return false;
  const segments = link
    .replace(/^[^/]*\/\/[^/]*/, "")
    .split("/")
    .slice(3);
  return segments.every((segment) => {
    if (/^(?:users|home|documents and settings)$/i.test(segment)) return false;
    const parts = /^((?:[A-Za-z0-9-]+\.)+)([A-Za-z]{2,24})$/.exec(segment);
    return !parts || !isHostName(parts[1] ?? "", parts[2] ?? "");
  });
}

/** Whether a link holds nothing secret-looking: a long run in it is let through only as a 40-hex commit id. */
const cleanLink = (link: string) =>
  scrubSecrets(link) === link && (link.match(/[A-Za-z0-9_-]{32,}/g) ?? []).every((run) => /^[0-9a-f]{40}$/.test(run));

/**
 * Whether the path after github.com (`owner/name…`, with its query and fragment already dropped) is a kept link into
 * `repository`: this project's own repository, in one of KEPT_GITHUB_SHAPES or `blob|tree/<main, commit or tag>/<repo path>`.
 */
function keptGithubPath(path: string, repository: string): boolean {
  const parts = /^([^/]+)\/([^/]+?)(\.git)?(\/.*)?$/.exec(path);
  if (!parts) return false;
  const [, owner = "", name = "", dotGit, tail = ""] = parts;
  if (!sameRepository(owner, name, repository)) return false;
  const rest = tail.replace(/\/+$/, "");
  if (dotGit) return rest === "";
  if (KEPT_GITHUB_SHAPES.some((shape) => shape.test(rest))) return true;
  const tree = /^\/(?:blob|tree)\/([^/]+)(?:\/(.+))?$/.exec(rest);
  // The ref is main, a commit or a release tag; a branch name could be anything.
  if (!tree?.[1] || !/^(?:main|[0-9a-f]{7,40}|v\d{1,4}\.\d{1,4}\.\d{1,4})$/.test(tree[1])) return false;
  // A path in the tree is kept only as one of this repository's own paths that scrubbing would leave as it is.
  const sub = tree[2];
  return sub === undefined || (!/:\d/.test(sub) && repoPath(sub) && scrubText(sub, { repository }) === sub);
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
    .replace(CREDENTIAL_HEADER, (_m, key: string, sep: string) => `${key}${sep}<secret>`)
    .replace(KEY_VALUE_SECRET, (_m, key: string, sep: string) => `${key}${sep}<secret>`)
    .replace(BEARER, (_m, scheme: string) => `${scheme} <secret>`);
}

// ---------------------------------------------------------------------------
// The last stage denies by default. The rules above give what they find a
// helpful label; whatever they missed is caught here, a word at a time: any
// whitespace-separated token that isn't plainly safe becomes `<redacted>`.
// Safe means a plain word, a number, a version, a time or date, a path of this
// repository, punctuation, or a placeholder (with a key or a port beside it).

/** Every path this repository tracks (worker/src/models/repo-paths.ts, generated), its folders and its file names. */
const REPO_FILES: ReadonlySet<string> = new Set(REPO_PATHS);
const REPO_FOLDERS: ReadonlySet<string> = new Set(
  REPO_PATHS.flatMap((path) => {
    const parts = path.split("/");
    return parts.slice(0, -1).map((_part, index) => parts.slice(0, index + 1).join("/"));
  }),
);
const REPO_NAMES: ReadonlySet<string> = new Set(REPO_PATHS.map((path) => path.slice(path.lastIndexOf("/") + 1)));

/** A word that looks random: letters and digits mixed at length, a long run of digits, or any run of 20 or more. */
function randomLooking(word: string): boolean {
  const letters = /[A-Za-z]/.test(word);
  const digits = word.replace(/\D/g, "").length;
  return (letters && digits > 0 && word.length >= 16) || digits >= 9 || word.length >= 20;
}

/**
 * One of this repository's own paths (`desktop/src/main/main.ts:604`, `kit/lib`, `package.json`), with an optional
 * `:line:column`: a tracked file, a folder holding one, or a tracked file's name on its own. Nothing else is kept.
 */
function repoPath(text: string): boolean {
  const path = text
    .replace(/:\d{1,6}(?::\d{1,6})?$/, "")
    .replace(/^\.\//, "")
    .replace(/\/$/, "");
  return REPO_FILES.has(path) || REPO_FOLDERS.has(path) || (!path.includes("/") && REPO_NAMES.has(path));
}

/** Stands for a placeholder or a kept link while a token's shape is checked. */
const ATOM = "\u0001";
const ATOMS = new RegExp(`<(?:${PLACEHOLDERS.join("|")})>|${FENCE_OPEN}\\d+${FENCE_CLOSE}`, "g");
/** Punctuation around a word that belongs to the sentence or the Markdown, kept as it is. */
const EDGE_OPEN = /^[:("'\x60[{*_\u00AB\u2039\u201C\u2018\u00BF\u00A1]+/;
const EDGE_CLOSE = /[)"'\x60\]}*_.,;:!?\u00BB\u203A\u201D\u2019\u2026]+$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
/** The shapes of a safe token, with placeholders and kept links as ATOM. */
const SAFE_SHAPES: readonly RegExp[] = [
  /^\u0001(?:[,;:]?\u0001)*$/,
  /^\u0001['\u2019]s$/,
  /^\u0001(?::\d{1,5}|#\d{1,9})$/,
  /^#\d{1,9}$/,
  /^\\*["']?[A-Za-z_][\w-]{0,63}\\*["']?(?:=>|[:=])\u0001$/,
  /^[\w'\u2019-]*\]\(\u0001$/,
  /^v?\d{1,6}(?:\.\d{1,6}){1,2}(?:-[0-9A-Za-z]{1,20}(?:\.[0-9A-Za-z]{1,20})?)?$/,
  /^\d{1,2}:\d{2}(?::\d{2})?(?:am|pm)?$/i,
  /^[+-]?\d{1,12}(?:\.\d{1,6})?(?:%|[A-Za-z]{1,3})?$/,
  /^\d{1,3}(?:,\d{3}){1,4}$/,
  /^~\d{1,6}(?:\.\d{1,3})?(?:%|[A-Za-z]{1,3})?$/,
  /^(?:[A-Za-z]\.){1,3}[A-Za-z]?$/,
  /^\u0001?\/(?:v1|oauth|\.well-known)(?:\/(?:[a-z][a-z-]{0,40}|\u0001))*$/,
  /^(?:www\.)?github\.com$/i,
  /^-{1,2}[A-Za-z][\w-]{0,40}$/,
  /^[A-Za-z_][\w-]{0,63}\([\w-]{0,32}$/,
  /^\/(?:login|logout|mcp|history|consent|authorize|token|register)$/,
];
const ASCII_WORD = /^[A-Za-z0-9][A-Za-z0-9_'\u2019-]*$/;
const LETTER_WORD = /^[\p{L}\p{M}][\p{L}\p{M}'\u2019-]*$/u;

/** Whether one whitespace-separated token (its sentence punctuation already set aside) is plainly safe to publish. */
function safeCore(core: string): boolean {
  // Punctuation alone, or between placeholders, says nothing.
  if (!/[\p{L}\p{N}]/u.test(core.replace(ATOMS, ""))) return true;
  const shape = core.replace(ATOMS, ATOM);
  // A random-looking run of letters and digits anywhere in it (a key, a phone number) is never safe.
  if ((shape.match(/[A-Za-z0-9]+/g) ?? []).some(randomLooking)) return false;
  if (ISO_DATE.test(shape)) return true;
  // Nine digits or more however they're split (a phone or card number) aren't safe either.
  if (shape.replace(/\D/g, "").length >= 9) return false;
  if (ASCII_WORD.test(shape)) return true;
  if (LETTER_WORD.test(shape)) return true;
  if (SAFE_SHAPES.some((safe) => safe.test(shape))) return true;
  return !shape.includes(ATOM) && repoPath(shape);
}

/** A token, or `<path>` or `<redacted>` in its place (its sentence punctuation kept) when it isn't plainly safe. */
function denyUnsafeToken(token: string): string {
  const open = EDGE_OPEN.exec(token)?.[0] ?? "";
  const rest = token.slice(open.length);
  const close = EDGE_CLOSE.exec(rest)?.[0] ?? "";
  const core = rest.slice(0, rest.length - close.length);
  if (safeCore(core)) return token;
  // Something path-shaped that isn't one of this repository's paths is still called a path.
  const extension = /^[\w-]+(?:\.[\w-]+)*\.([A-Za-z0-9]{1,8})(?::\d+){0,2}$/.exec(core)?.[1]?.toLowerCase();
  const pathLike = /^[\w.-]*\/[\w./-]*$/.test(core) || (extension !== undefined && FILE_EXTENSIONS.has(extension));
  return `${open}${pathLike ? "<path>" : "<redacted>"}${close}`;
}

/** An IPv6-looking match that is really one (two colons in a row, or eight groups), not a word like "a::b". */
const realIpv6 = (match: string) => match.length >= 3 && /[0-9]/.test(match);

/**
 * Cleans text an agent wrote for a public issue: HTML is dropped, and paths, emails, `user@machine`, links (except
 * into this project's repository), hosts, IP addresses, ids, other repositories' references and secrets become
 * `<path>`, `<email>`, `<host>`, `<url>`, `<ip>`, `<id>`, `<repo>` and `<secret>`; then any word left that isn't plainly safe
 * (`@name` included) becomes `<redacted>`.
 * Pure; tests/feedback-model.test.ts covers each rule.
 */
export function scrubText(text: string, options: Partial<ScrubOptions> = {}): string {
  const { repository, privateHosts } = { ...DEFAULTS, ...options };
  const kept: string[] = [];
  const keep = (value: string) => `${FENCE_OPEN}${kept.push(value) - 1}${FENCE_CLOSE}`;
  let out = text.normalize("NFC").replace(/\r\n?/g, "\n").replace(CONTROL, "").replace(ESCAPED_DOT, ".");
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
    return `${keptGithubPath(path, repository) && cleanLink(link) && privateFreeLink(link, privateHosts) ? keep(link) : "<url>"}${trail}`;
  });
  out = out.replace(GITHUB_BARE, (match, host: string, tail: string | undefined) => {
    const here = /^(?:www\.)?github\.com$/i.test(host) && (!match.includes("@") || /^git@/i.test(match));
    const { link, trail } = splitLink(match);
    if (!tail || link.endsWith(host)) return here ? match : `<url>${trail}`;
    const path = link.slice(link.toLowerCase().indexOf(host.toLowerCase()) + host.length + 1);
    return `${here && keptGithubPath(path, repository) && cleanLink(link) && privateFreeLink(link, privateHosts) ? keep(link) : "<url>"}${trail}`;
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
  // The host and everything joined to its front (`api.`, `.`, `*.`, `see...`, `staging%2E`) become one `<host>`.
  for (const host of privateHosts.filter((h) => h.includes("."))) out = out.replace(privateHostPattern(host), "<host>");
  out = out.replace(UUID, "<id>").replace(DASHED_IP, "<ip>");
  out = out.replace(DIGIT_GROUPS, (match) => (match.replace(/\D/g, "").length >= 9 ? "<redacted>" : match));
  out = out
    .replace(HOME_ANY, "<path>")
    .replace(HOME_PATH, "<path>")
    .replace(ABSOLUTE_PATH, "<path>")
    .replace(UNIX_PATH, "<path>")
    .replace(RELATIVE_HOME, "<path>");
  out = out.replace(PRIVATE_HOST, "<host>");
  out = out.replace(HOSTNAME, (match, labels: string, tld: string) => (isHostName(labels, tld) ? "<host>" : match));
  out = out.replace(IPV4, "<ip>").replace(IPV6_FULL, "<ip>");
  out = out.replace(IPV6_SHORT, (match) => (realIpv6(match) ? "<ip>" : match));
  out = out.replace(LONG_RUN, "<secret>");
  out = out.replace(LONG_BASE64, (run) => (looksLikeBase64(run) ? "<secret>" : run));
  // The first label of the copy's parent domain on its own (an account name, as in `<name>.workers.dev`) goes too,
  // once the paths are done, so it can't split one.
  const label = ownLabel(privateHosts);
  if (label) out = out.replace(new RegExp(`(?<![\\w-])${escapeRegExp(label)}(?![\\w-])`, "gi"), "<host>");
  out = out.replace(/\S+/g, denyUnsafeToken);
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
