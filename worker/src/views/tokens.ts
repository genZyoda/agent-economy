// The design tokens every screen shares: the back office's pages (style.ts,
// inlined into the server-rendered pages and built into the front page's
// stylesheet) and Life Journey's main window and quick add (desktop/, whose
// build writes these into tokens.css ahead of its own styles.css). One look:
// dark only, warm near-black layers (no blue, no navy), ivory text, one muted
// clay accent for what needs the owner, status colours used sparingly and
// always with words, Inter for the interface and Newsreader for headings and
// reading. Pure strings.

/** Every shared colour, font and radius, by its custom property name (without the leading dashes). */
export const TOKENS = {
  bg: "#161514",
  "bg-1": "#1a1918",
  "bg-2": "#181716",
  surface: "#201f1d",
  "surface-hi": "#292725",
  pane: "#191817",
  line: "#ffffff12",
  "line-strong": "#ffffff26",
  fill: "#ffffff0b",
  "fill-hi": "#ffffff17",
  "fill-top": "#ffffff24",
  inset: "#00000033",
  fg: "#ede9e3",
  "fg-2": "#a8a39b",
  "fg-3": "#75706a",
  accent: "#d9825b",
  "accent-fg": "#1a0f0a",
  "accent-soft": "#d9825b1f",
  "primary-bg": "#ede9e3",
  "primary-fg": "#161514",
  link: "#8ab4f8",
  "link-hi": "#aecbfa",
  ok: "#9db58a",
  "ok-soft": "#9db58a1f",
  warn: "#d4b06a",
  "warn-soft": "#d4b06a1f",
  bad: "#d9735f",
  "bad-soft": "#d9735f1f",
  /* Markets up and down, and a brief's chart: its ground, grid and line colours, shared by both clients' charts. */
  up: "#3fbf7f",
  down: "#ef6a5a",
  "chart-bg": "#100f0e",
  "chart-grid": "#ffffff0a",
  "line-0": "#e9b38f",
  "line-1": "#8ab4f8",
  "line-2": "#c58af9",
  "line-3": "#5fd4c4",
  "line-4": "#f2c45a",
  "line-5": "#f28bb0",
  /* Topic colours for a feed, one per topic (block-view.ts topicTone). */
  "tone-0": "#e9b38f",
  "tone-1": "#8ab4f8",
  "tone-2": "#c58af9",
  "tone-3": "#5fd4c4",
  "tone-4": "#f2c45a",
  "tone-5": "#f28bb0",
  "tone-6": "#9fd67a",
  "tone-7": "#f0956b",
  "font-ui": 'Inter,-apple-system,system-ui,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif',
  "font-display": 'Newsreader,"New York",ui-serif,Georgia,serif',
  "font-reading": 'Newsreader,"New York",ui-serif,Georgia,serif',
  "font-mono": 'ui-monospace,"SF Mono",Menlo,Consolas,monospace',
  "display-weight": "500",
  "display-tracking": "-0.012em",
} as const;

/** The tokens as one `:root` rule, the first thing in each client's stylesheet. */
export const TOKENS_CSS = `:root{color-scheme:dark;${Object.entries(TOKENS)
  .map(([name, value]) => `--${name}:${value}`)
  .join(";")}}`;

/**
 * The light layer, for a screen drawn inside a light host (the owner page's views in a chat client, whose host says
 * which theme it shows). The same token names, warm paper instead of near-black; anything left out keeps its dark value.
 */
export const LIGHT_TOKENS: Readonly<Partial<Record<keyof typeof TOKENS, string>>> = {
  bg: "#faf8f5",
  "bg-1": "#f4f1ec",
  "bg-2": "#f7f4f0",
  surface: "#ffffff",
  "surface-hi": "#f1ede7",
  pane: "#f6f3ee",
  line: "#1a191814",
  "line-strong": "#1a191829",
  fill: "#1a19180a",
  "fill-hi": "#1a191814",
  "fill-top": "#1a19181f",
  inset: "#1a19180a",
  fg: "#1f1d1a",
  "fg-2": "#5f5a53",
  "fg-3": "#8a847b",
  accent: "#b4572f",
  "accent-fg": "#fff8f3",
  "accent-soft": "#b4572f1a",
  "primary-bg": "#1f1d1a",
  "primary-fg": "#faf8f5",
  link: "#1f5fbf",
  "link-hi": "#174a96",
  ok: "#4f7a3a",
  "ok-soft": "#4f7a3a1a",
  warn: "#8a6514",
  "warn-soft": "#8a65141a",
  bad: "#b0442f",
  "bad-soft": "#b0442f1a",
  "chart-bg": "#f4f1ec",
  "chart-grid": "#1a19180f",
};

/** The light layer as one rule, applied where the page sets `data-theme="light"`. */
export const LIGHT_TOKENS_CSS = `:root[data-theme=light]{color-scheme:light;${Object.entries(LIGHT_TOKENS)
  .map(([name, value]) => `--${name}:${value}`)
  .join(";")}}`;
