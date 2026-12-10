// How setup looks on a colour terminal: the wordmark that opens it, the step
// rail, the operator who keeps you company while the Worker deploys, the engine
// tiles, the owner-key box and the welcome. Everything here is pure: it takes
// the colour level and the terminal's width and returns lines, so the widths
// and the plain fallbacks are tested without a terminal. Raw ANSI escapes, no
// dependencies.
//
// The art is original: the GENZYODA wordmark is drawn from its own 5×5 pixel
// letters, and the operator is the project's own hooded character.

/** What the terminal can show: 24-bit colour, the 256-colour palette, or no colour at all. */
export type ColorLevel = "truecolor" | "256" | "none";

type Env = Readonly<Record<string, string | undefined>>;

/** Whether an environment variable is set to something that means "on". */
const isOn = (value: string | undefined) => value !== undefined && value !== "" && value !== "0" && value.toLowerCase() !== "false";

/**
 * The colour level for this output. No colour when it isn't a terminal (piped, redirected, captured by an agent), or
 * with NO_COLOR, CI or TERM=dumb. Truecolor where COLORTERM says so, else 256 colours where TERM says so, else none.
 */
export function colorLevel(env: Env, isTTY: boolean): ColorLevel {
  if (!isTTY) return "none";
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return "none";
  if (isOn(env.CI)) return "none";
  const term = env.TERM ?? "";
  if (term === "dumb") return "none";
  const colorterm = (env.COLORTERM ?? "").toLowerCase();
  if (colorterm === "truecolor" || colorterm === "24bit") return "truecolor";
  if (/256(col)?/.test(term) || term === "xterm-ghostty" || term === "xterm-kitty") return "256";
  return "none";
}

/** The narrowest terminal the drawn look is used on; anything narrower gets the plain lines. */
export const MIN_COLUMNS = 40;
/** At or above this width the wordmark is drawn at full size, tiles side by side, the operator beside his words. */
export const WIDE = 80;

// The palette, from the mockups.
export const COLORS = {
  lime: "#c6ff00",
  teal: "#3cf0c8",
  violet: "#7c6cff",
  hot: "#ff4fd8",
  dim: "#6e6e7a",
  green: "#4ade80",
  cyan: "#67e8f9",
  yellow: "#facc15",
  red: "#f87171",
  orange: "#e8925f",
  cream: "#f1ebe2",
} as const;

type Rgb = readonly [number, number, number];

function rgb(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const CUBE = [0, 95, 135, 175, 215, 255];
const nearestLevel = (value: number) => {
  let best = 0;
  for (let i = 1; i < CUBE.length; i++) if (Math.abs((CUBE[i] ?? 0) - value) < Math.abs((CUBE[best] ?? 0) - value)) best = i;
  return best;
};

/** The nearest colour in the 256-colour palette's 6×6×6 cube. */
export function to256([r, g, b]: Rgb) {
  return 16 + 36 * nearestLevel(r) + 6 * nearestLevel(g) + nearestLevel(b);
}

const ESC = "\u001b[";
// Each style closes only itself, so styles nest (bold around a gradient stays bold).
const FG_OFF = `${ESC}39m`;

/** Text styling for a colour level. At "none" every function returns its text unchanged. */
export interface Paint {
  level: ColorLevel;
  fg(color: string | Rgb, text: string): string;
  bg(color: string, ink: string, text: string): string;
  bold(text: string): string;
  underline(text: string): string;
  /** Each character in its own colour along a lime → teal → violet → hot-pink gradient. */
  gradient(text: string, from?: number, span?: number): string;
}

function code(level: ColorLevel, color: Rgb, layer: 38 | 48) {
  return level === "truecolor" ? `${layer};2;${color[0]};${color[1]};${color[2]}` : `${layer};5;${to256(color)}`;
}

const STOPS: ReadonlyArray<readonly [number, Rgb]> = [
  [0, rgb(COLORS.lime)],
  [0.35, rgb(COLORS.teal)],
  [0.7, rgb(COLORS.violet)],
  [1, rgb(COLORS.hot)],
];

/** The gradient's colour at t (0 to 1). */
export function gradientAt(t: number): Rgb {
  const x = Math.min(1, Math.max(0, t));
  for (let i = 1; i < STOPS.length; i++) {
    const [end, to] = STOPS[i] ?? [1, rgb(COLORS.hot)];
    const [start, from] = STOPS[i - 1] ?? [0, rgb(COLORS.lime)];
    if (x <= end) {
      const k = (x - start) / (end - start || 1);
      const mix = (a: number, b: number) => Math.round(a + (b - a) * k);
      return [mix(from[0], to[0]), mix(from[1], to[1]), mix(from[2], to[2])];
    }
  }
  return rgb(COLORS.hot);
}

export function paint(level: ColorLevel): Paint {
  const plain = level === "none";
  const asRgb = (color: string | Rgb): Rgb => (typeof color === "string" ? rgb(color) : color);
  const fg = (color: string | Rgb, text: string) => (plain || !text ? text : `${ESC}${code(level, asRgb(color), 38)}m${text}${FG_OFF}`);
  return {
    level,
    fg,
    bg: (color, ink, text) => (plain ? text : `${ESC}1;${code(level, rgb(color), 48)};${code(level, rgb(ink), 38)}m${text}${ESC}22;39;49m`),
    bold: (text) => (plain || !text ? text : `${ESC}1m${text}${ESC}22m`),
    underline: (text) => (plain || !text ? text : `${ESC}4m${text}${ESC}24m`),
    gradient: (text, from = 0, span) => {
      if (plain) return text;
      const chars = [...text];
      const width = span ?? chars.length;
      return chars.map((char, i) => (char === " " ? char : fg(gradientAt((from + i) / Math.max(1, width - 1)), char))).join("");
    },
  };
}

/** Removes ANSI escapes. */
export const stripAnsi = (text: string) => text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");
/** Columns a line takes on screen (every character here is one column wide). */
export const visibleWidth = (text: string) => [...stripAnsi(text)].length;

/** Wraps plain text to `width` columns at spaces, breaking words longer than a line. */
export function wrap(text: string, width: number): string[] {
  const max = Math.max(8, width);
  const out: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(" ")) {
      let rest = word;
      while ([...rest].length > max) {
        if (line) {
          out.push(line);
          line = "";
        }
        out.push([...rest].slice(0, max).join(""));
        rest = [...rest].slice(max).join("");
      }
      if (!line) line = rest;
      else if ([...line].length + 1 + [...rest].length <= max) line += ` ${rest}`;
      else {
        out.push(line);
        line = rest;
      }
    }
    out.push(line);
  }
  return out;
}

// The wordmark's letters, 5×5 pixels each.
const LETTERS: Readonly<Record<string, readonly string[]>> = {
  G: [".XXX.", "X....", "X.XX.", "X...X", ".XXX."],
  E: ["XXXX.", "X....", "XXX..", "X....", "XXXX."],
  N: ["X...X", "XX..X", "X.X.X", "X..XX", "X...X"],
  Z: ["XXXXX", "...X.", "..X..", ".X...", "XXXXX"],
  Y: ["X...X", ".X.X.", "..X..", "..X..", "..X.."],
  O: [".XXX.", "X...X", "X...X", "X...X", ".XXX."],
  D: ["XXXX.", "X...X", "X...X", "X...X", "XXXX."],
  A: [".XXX.", "X...X", "XXXXX", "X...X", "X...X"],
};

/** The maintainer's credit, as the opening wordmark and the welcome's sign-off show it. */
export const BRAND = { name: "genZyoda", handle: "@genZyoda_" } as const;

/** The GENZYODA wordmark: two columns per pixel when it fits, one when narrower, a single line when narrower still. */
export function wordmark(p: Paint, columns: number): string[] {
  const word = BRAND.name.toUpperCase();
  const lines = (scale: number) => {
    const rows: string[] = [];
    for (let row = 0; row < 5; row++) {
      rows.push(
        [...word]
          .map((letter) => [...(LETTERS[letter]?.[row] ?? ".....")].map((pixel) => (pixel === "X" ? "█" : " ").repeat(scale)).join(""))
          .join(" "),
      );
    }
    return rows;
  };
  const fits = (scale: number) => 2 + (lines(scale)[0]?.length ?? 0) <= columns;
  const scale = fits(2) ? 2 : fits(1) ? 1 : 0;
  if (scale === 0) return [`  ${p.bold(p.gradient(BRAND.name))}`];
  return lines(scale).map((line) => `  ${p.gradient(line)}`);
}

/** The opening: the wordmark, then what this is. */
export function opening(p: Paint, columns: number, version: string | undefined): string[] {
  const rule = "─".repeat(Math.min(57, columns - 4));
  const tagline =
    columns >= 72
      ? `  ${p.fg(COLORS.dim, "presents")}  ${p.bold(p.fg(COLORS.cream, "agent-economy"))}  ${p.fg(COLORS.dim, `· a back office for your agents${version ? ` · v${version}` : ""}`)}`
      : `  ${p.fg(COLORS.dim, "presents")} ${p.bold(p.fg(COLORS.cream, "agent-economy"))}`;
  return ["", ...wordmark(p, columns), "", tagline, `  ${p.fg(COLORS.dim, rule)}`];
}

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
export const spinnerFrame = (tick: number) => SPINNER[tick % SPINNER.length] ?? "⠋";

/** Seconds, as the rail shows them: 0.4s, 12s, 1m 05s. */
export function duration(ms: number) {
  if (ms < 10_000) return `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

/** The rail's pieces. */
export const rail = {
  top: (p: Paint, heading: string) =>
    `${p.fg(COLORS.dim, "┌")}  ${p.bg(COLORS.orange, "#1c0d05", " agent-economy ")} ${p.fg(COLORS.dim, heading)}`,
  bar: (p: Paint, active = false) => p.fg(active ? COLORS.orange : COLORS.dim, "│"),
  active: (p: Paint, title: string, tick: number, ms: number) =>
    `${p.fg(COLORS.orange, "◆")}  ${p.bold(title)} ${p.fg(COLORS.orange, spinnerFrame(tick))} ${p.fg(COLORS.dim, duration(ms))}`,
  done: (p: Paint, title: string, ms: number) => `${p.fg(COLORS.green, "◇")}  ${title}  ${p.fg(COLORS.dim, `· ${duration(ms)}`)}`,
  failed: (p: Paint, title: string) => `${p.fg(COLORS.red, "■")}  ${p.bold(p.fg(COLORS.red, title))}`,
  bottom: (p: Paint, text: string) => p.fg(COLORS.dim, `└  ${text}`),
  /** A line of a step's output under its header, wrapped to fit. */
  detail: (p: Paint, text: string, columns: number, active: boolean, tone?: string) =>
    wrap(text, columns - 6).map(
      (line, index) => `${rail.bar(p, active)}  ${index === 0 ? p.fg(COLORS.dim, "▸") : " "} ${tone ? p.fg(tone, line) : line}`,
    ),
};

// The operator: an original hooded character with glowing eyes and headphones, over a laptop.
const OPERATOR = [
  "      ▄▄██████▄▄      ",
  "    ▄██▀▀▀▀▀▀▀▀██▄    ",
  "   ██▀  E    E  ▀██   ",
  "   ██     M      ██   ",
  "  H█▀██▄▄▄▄▄▄▄▄██▀█H  ",
  "     ▄██████████▄     ",
  "   ██ [SSSSSSSS] ██   ",
  "  ~    ~    ~    ~    ",
];
export const OPERATOR_WIDTH = 22;
export const OPERATOR_LINE = "your agents just got an office.";

/**
 * The operator, for the slow deploy: he bobs, his eyes glow, his laptop's screen fills, and beside him (on a wide
 * terminal) his one-liner and the spinner. Always the same number of lines, so the live region redraws in place.
 */
export function operator(p: Paint, columns: number, tick: number, status: string): string[] {
  const glow = tick % 8 < 6;
  const fill = tick % 9;
  const art = OPERATOR.map((row) => {
    let out = "";
    for (const char of row) {
      if (char === "E") out += p.fg(glow ? COLORS.lime : "#5a7a00", "◉");
      else if (char === "M") out += p.fg(COLORS.hot, "‿");
      // Headphones: a cup on each side of the hood.
      else if (char === "H") out += p.fg(COLORS.lime, out === "" || stripAnsi(out).trim() === "" ? "▐" : "▌");
      else if (char === "S") out += p.fg(COLORS.lime, "▓");
      else if (char === "~") out += p.fg(COLORS.dim, "~");
      else if (char === "[" || char === "]") out += p.fg(COLORS.dim, char);
      else if (char === " ") out += " ";
      else out += p.fg(COLORS.violet, char);
    }
    return out;
  });
  // The laptop screen fills from the left as the deploy goes on, then starts again.
  const screen = [...(OPERATOR[6] ?? "")];
  const start = screen.indexOf("[") + 1;
  art[6] =
    p.fg(COLORS.violet, screen.slice(0, start - 1).join("")) +
    p.fg(COLORS.dim, "[") +
    p.fg(COLORS.lime, "▓".repeat(fill)) +
    p.fg(COLORS.dim, "░".repeat(8 - fill)) +
    p.fg(COLORS.dim, "]") +
    p.fg(COLORS.violet, screen.slice(start + 9).join(""));
  const spin = `${p.fg(COLORS.hot, spinnerFrame(tick))} ${p.fg(COLORS.hot, status)}`;
  const bob = Math.floor(tick / 6) % 2 === 0;
  const lines = bob ? ["", ...art] : [...art, ""];
  if (columns >= OPERATOR_WIDTH + 6 + OPERATOR_LINE.length + 4) {
    const beside: Record<number, string> = {
      2: p.fg(COLORS.dim, "// the operator"),
      4: p.bold(p.fg(COLORS.cream, `"${OPERATOR_LINE}"`)),
      7: spin,
    };
    return lines.map((line, index) => {
      const right = beside[index];
      return right ? `${line}${" ".repeat(OPERATOR_WIDTH + 2 - visibleWidth(line))}    ${right}` : line;
    });
  }
  if (columns >= OPERATOR_WIDTH + 2) return [...lines, `   ${spin}`];
  return [`   ${spin}`];
}

/** The engines setup installs into, as their tiles name them. */
export const ENGINE_NAMES: Readonly<Record<string, string>> = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode" };
const TILE_COLORS = [COLORS.orange, COLORS.green, COLORS.cyan];

/** One tile per engine, lit as each links; one line per engine on a narrow terminal. */
export function engineTiles(p: Paint, columns: number, engines: readonly string[], state: "linking" | "connected", tick = 0): string[] {
  const names = engines.map((engine) => ENGINE_NAMES[engine] ?? engine);
  const statusOf = (color: string) =>
    state === "connected" ? p.fg(COLORS.green, "✓ connected") : `${p.fg(color, spinnerFrame(tick))} ${p.fg(color, "linking")}`;
  const inner = 15;
  const perRow = Math.max(1, Math.min(engines.length, Math.floor((columns - 2) / (inner + 4))));
  if (columns < 40 || perRow < Math.min(engines.length, 2)) {
    return names.map((name, i) => `  ${statusOf(TILE_COLORS[i % TILE_COLORS.length] ?? COLORS.cyan)}  ${p.bold(name)}`);
  }
  const out: string[] = [];
  for (let first = 0; first < names.length; first += perRow) {
    const row = names.slice(first, first + perRow).map((name, k) => {
      const color = TILE_COLORS[(first + k) % TILE_COLORS.length] ?? COLORS.cyan;
      const status = statusOf(color);
      return [
        p.fg(color, `╭${"─".repeat(inner)}╮`),
        `${p.fg(color, "│")} ${p.bold(p.fg(COLORS.cream, name))}${" ".repeat(Math.max(0, inner - 1 - name.length))}${p.fg(color, "│")}`,
        `${p.fg(color, "│")} ${status}${" ".repeat(Math.max(0, inner - 1 - visibleWidth(status)))}${p.fg(color, "│")}`,
        p.fg(color, `╰${"─".repeat(inner)}╯`),
      ];
    });
    for (let line = 0; line < 4; line++) out.push(`  ${row.map((tile) => tile[line] ?? "").join("  ")}`);
  }
  return out;
}

/** The owner key, once, in a box you can't miss (no box on a narrow terminal, so the key is never broken up). */
export function keyReveal(p: Paint, columns: number, key: string): string[] {
  const inner = Math.max(66, key.length + 8);
  const after = [
    "It signs you in to the approval page and approves what your agents propose.",
    "Setup did not save it anywhere: agents on this machine can read files,",
    "and a key on disk would let them approve their own proposals.",
    "Lost it? Run `npm run setup -- --reset-owner-key` for a new one.",
  ].flatMap((line) => wrap(line, columns - 4).map((part) => `  ${p.fg(COLORS.dim, part)}`));
  if (columns < inner + 4) {
    return [
      "",
      `  ${p.bold(p.fg(COLORS.yellow, "OWNER KEY"))} ${p.fg(COLORS.dim, "· shown once · save it now")}`,
      "",
      `  ${p.bold(p.fg(COLORS.cream, key))}`,
      "",
      ...after,
    ];
  }
  const edge = (text: string) =>
    `  ${p.fg(COLORS.yellow, "║")}${text}${" ".repeat(Math.max(0, inner - visibleWidth(text)))}${p.fg(COLORS.yellow, "║")}`;
  return [
    "",
    `  ${p.fg(COLORS.yellow, `╔${"═".repeat(inner)}╗`)}`,
    edge(`  ${p.bold(p.fg(COLORS.yellow, "OWNER KEY"))}  ${p.fg(COLORS.dim, "· shown once · save it in your password manager now")}`),
    edge(""),
    edge(`   ${p.bold(p.fg(COLORS.cream, key))}`),
    edge(""),
    `  ${p.fg(COLORS.yellow, `╚${"═".repeat(inner)}╝`)}`,
    "",
    ...after,
  ];
}

/** The last screen: you're in, where to go next, and who built it. */
/** The end of setup. `app`, when given, is the desktop app setup signed in and is opening now. */
export function welcome(p: Paint, columns: number, api: string, app?: string, todo: readonly string[] = []): string[] {
  const host = api.replace(/^https?:\/\//, "");
  const stars = (pattern: string) => `   ${p.fg(COLORS.dim, pattern.slice(0, Math.max(0, columns - 4)))}`;
  const arrow = p.fg(COLORS.lime, "→");
  const wide = columns >= 64;
  const row = (label: string, value: string) => (wide ? `   ${arrow} ${label.padEnd(16)} ${value}` : `   ${arrow} ${value}`);
  // What the owner still has to do by hand (Codex's /hooks), first and in full: wrapped, never cut.
  const indent = wide ? 22 : 5;
  const todoRows = todo.flatMap((text) =>
    wrap(text, columns - indent - 1).map((line, i) =>
      i === 0
        ? wide
          ? `   ${p.fg(COLORS.yellow, "!")} ${p.fg(COLORS.yellow, "one step left".padEnd(16))} ${line}`
          : `   ${p.fg(COLORS.yellow, "!")} ${line}`
        : `${" ".repeat(indent)}${line}`,
    ),
  );
  return [
    "",
    stars("·    ✦        ·       ✧      ·        ✦     ·"),
    wide
      ? `       ${p.bold(p.gradient("you're in."))}  ${p.fg(COLORS.cream, "your agents have a back office now.")}`
      : `   ${p.bold(p.gradient("you're in."))}`,
    stars("✧        ·      ✦       ·        ✧          ·"),
    "",
    ...(todoRows.length ? [...todoRows, ""] : []),
    ...(app
      ? [row(app.toLowerCase(), `${p.fg(COLORS.cream, "signed in · nothing to copy or paste")} ${p.fg(COLORS.dim, "· opening it now")}`)]
      : []),
    ...(host ? [row("approve things", p.underline(p.fg(COLORS.cyan, host)))] : []),
    row("next machine", p.fg(COLORS.cream, "npm run setup -- --join")),
    row("new drops", `${p.bold(p.fg(COLORS.hot, BRAND.handle))} ${p.fg(COLORS.dim, "on X")}`),
    "",
    wide
      ? `   ${p.fg(COLORS.dim, "built by")} ${p.bold(p.gradient(BRAND.name))}  ${p.fg(COLORS.dim, "· open source · runs on your own account")}`
      : `   ${p.fg(COLORS.dim, "built by")} ${p.bold(p.gradient(BRAND.name))}`,
    "",
  ];
}
