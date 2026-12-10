// How setup looks: the colour level and its fallbacks to plain text, the drawn
// pieces fitting every width, and the drawn view keeping the owner key to one
// showing.
import test from "node:test";
import assert from "node:assert/strict";
import {
  MIN_COLUMNS,
  colorLevel,
  engineTiles,
  keyReveal,
  opening,
  operator,
  paint,
  stripAnsi,
  to256,
  visibleWidth,
  welcome,
  wrap,
} from "../../scripts/setup/look.ts";
import { plainView, terminalView, wantsTerminalView } from "../../scripts/setup/view.ts";
import { runSetup } from "../../scripts/setup/run.ts";
import { CODEX_TRUST_TODO } from "../lib/install.ts";
import { OPTIONS, fakeBackOffice, fakeRunner, newCloud, scriptedPrompter, setupDeps, tempRepo, type Cloud } from "./setup-fakes.ts";

const KEY = "Synthetic_owner-key_for_tests_0123456789abc";
const WIDTHS = [40, 45, 52, 60, 64, 72, 79, 80, 90, 100, 140];

test("colour only on a terminal, and never with NO_COLOR, CI or TERM=dumb", () => {
  const truecolor = { TERM: "xterm-256color", COLORTERM: "truecolor" };
  assert.equal(colorLevel(truecolor, true), "truecolor");
  assert.equal(colorLevel({ TERM: "xterm-256color" }, true), "256");
  assert.equal(colorLevel({ TERM: "xterm-ghostty" }, true), "256");
  assert.equal(colorLevel({ TERM: "xterm" }, true), "none", "neither truecolor nor 256 colours: plain");
  assert.equal(colorLevel(truecolor, false), "none", "piped or redirected output");
  assert.equal(colorLevel({ ...truecolor, NO_COLOR: "1" }, true), "none");
  assert.equal(colorLevel({ ...truecolor, NO_COLOR: "" }, true), "truecolor", "an empty NO_COLOR is unset (no-color.org)");
  assert.equal(colorLevel({ ...truecolor, CI: "true" }, true), "none");
  assert.equal(colorLevel({ ...truecolor, CI: "false" }, true), "truecolor");
  assert.equal(colorLevel({ ...truecolor, TERM: "dumb" }, true), "none");
});

test("the drawn view is only for a person at a colour terminal wide enough; agents get the plain lines", () => {
  assert.equal(wantsTerminalView({ level: "truecolor", columns: 100, agent: false }), true);
  assert.equal(wantsTerminalView({ level: "truecolor", columns: 100, agent: true }), false);
  assert.equal(wantsTerminalView({ level: "none", columns: 100, agent: false }), false);
  assert.equal(wantsTerminalView({ level: "256", columns: MIN_COLUMNS - 1, agent: false }), false);
});

test("no colour means no escapes at all; truecolor and 256 colours use their own codes", () => {
  const none = paint("none");
  for (const line of [
    ...opening(none, 100, "1.2.3"),
    ...operator(none, 100, 3, "deploying · 4s"),
    ...welcome(none, 100, "https://x.example"),
  ])
    assert.doesNotMatch(line, /\u001b/);
  assert.match(paint("truecolor").fg("#c6ff00", "x"), /\u001b\[38;2;198;255;0mx/);
  assert.match(paint("256").fg("#c6ff00", "x"), new RegExp(`\\u001b\\[38;5;${to256([198, 255, 0])}mx`));
  assert.equal(to256([0, 0, 0]), 16);
  assert.equal(to256([255, 255, 255]), 231);
  // Styles close only themselves, so a bold gradient stays bold to its last letter.
  const bold = paint("truecolor").bold(paint("truecolor").gradient("ab"));
  assert.doesNotMatch(bold, /\u001b\[0m/);
});

test("every drawn piece fits the terminal's width, from compact to wide", () => {
  for (const level of ["truecolor", "none"] as const) {
    const p = paint(level);
    for (const columns of WIDTHS) {
      const pieces = {
        opening: opening(p, columns, "0.1.0"),
        operator: [0, 5, 11].flatMap((tick) => operator(p, columns, tick, "deploying · 12s")),
        tiles: engineTiles(p, columns, ["claude", "codex", "opencode"], "linking"),
        key: keyReveal(p, columns, KEY),
        welcome: welcome(p, columns, "https://agent-economy.example.workers.dev"),
        welcomeWithTodo: welcome(p, columns, "https://agent-economy.example.workers.dev", undefined, [CODEX_TRUST_TODO]),
      };
      for (const [name, lines] of Object.entries(pieces))
        for (const line of lines)
          // The key is never broken up: on a terminal narrower than the key itself, the terminal wraps it.
          if (!(name === "key" && line.includes(KEY) && columns < KEY.length + 2))
            assert.ok(visibleWidth(line) <= columns, `${name} at ${columns} columns: "${stripAnsi(line)}"`);
    }
  }
  for (const line of wrap("a ".repeat(60) + "x".repeat(70), 30)) assert.ok(line.length <= 30);
});

test("the welcome leads with what's left to do by hand, in full at every width", () => {
  const p = paint("none");
  for (const columns of WIDTHS) {
    const lines = welcome(p, columns, "https://x.example", undefined, [CODEX_TRUST_TODO]).map((l) => l.trim());
    const words = lines.join(" ").replace(/\s+/g, " ");
    assert.ok(words.includes(CODEX_TRUST_TODO), `the whole step at ${columns} columns`);
  }
  assert.ok(!welcome(p, 100, "https://x.example").some((l) => l.includes("one step left")));
});

test("compact layouts under 80 columns: a smaller wordmark, stacked tiles, the key without its box", () => {
  const p = paint("none");
  const widest = (lines: readonly string[]) => Math.max(...lines.map(visibleWidth));
  assert.ok(widest(opening(p, 100, undefined)) > 85, "the wordmark at two columns a pixel");
  assert.ok(widest(opening(p, 70, undefined)) < 60, "one column a pixel under 89 columns");
  assert.ok(
    opening(p, 40, undefined).some((line) => line.trim() === "genZyoda"),
    "a single line when even that won't fit",
  );
  assert.equal(engineTiles(p, 100, ["claude", "codex", "opencode"], "connected").length, 4, "side by side");
  assert.equal(engineTiles(p, 38, ["claude", "codex", "opencode"], "connected").length, 3, "one line each");
  assert.ok(keyReveal(p, 100, KEY).some((line) => line.includes("╔")));
  assert.ok(!keyReveal(p, 60, KEY).some((line) => line.includes("╔")));
  // The operator keeps the same height as he animates, so the live region redraws in place.
  const heights = new Set([0, 1, 5, 6, 7, 12].map((tick) => operator(p, 100, tick, "x").length));
  assert.equal(heights.size, 1);
});

test("the key reveal shows the key whole, once", () => {
  for (const columns of WIDTHS) {
    const text = keyReveal(paint("truecolor"), columns, KEY).map(stripAnsi).join("\n");
    assert.equal(text.split(KEY).length - 1, 1, `at ${columns} columns`);
  }
});

test("the plain view writes the lines setup always wrote", () => {
  const lines: string[] = [];
  const view = plainView((line) => lines.push(line));
  view.open("agent-economy setup: heading");
  view.step(1, 2, "First");
  view.say("news");
  view.detail("Created ~/file");
  view.ownerKey(KEY);
  view.stopped({ step: 2, total: 2, title: "Second", message: "broke\nbadly", hint: "fix it" });
  assert.deepEqual(lines.slice(0, 5), ["agent-economy setup: heading", "", "[1/2] First", "  news", "  Created ~/file"]);
  assert.ok(lines.includes(`  │   ${KEY}`));
  assert.ok(lines.includes("Setup stopped at step 2 of 2 (Second)."));
  assert.ok(lines.includes("  What happened: broke\n    badly"));
});

/** A terminal that records what is written and checks the live region never outgrows the screen. */
function fakeTerminal(columns: number, rows: number) {
  const writes: string[] = [];
  return {
    writes,
    text: () => stripAnsi(writes.join("")),
    out: {
      write: (text: string) => {
        writes.push(text);
        // A redraw goes up to the live region's first line, clears, and draws it again: never more than the screen holds.
        // Lines written for good may wrap like any output; the live region's lines must not, or the redraw would miscount.
        if (/^(\u001b\[\d+F|\r)\u001b\[J/.test(text)) {
          const drawn = stripAnsi(text.replace(/^(\u001b\[\d+F|\r)\u001b\[J/, ""));
          assert.ok(
            drawn.split("\n").length - 1 <= rows - 2,
            `live region of ${drawn.split("\n").length - 1} rows on a ${rows}-row screen`,
          );
          for (const line of drawn.split("\n")) assert.ok([...line].length <= columns, `live line wider than ${columns}: ${line}`);
        }
      },
      columns: () => columns,
      rows: () => rows,
    },
  };
}

test("a full setup drawn on a terminal shows the owner key exactly once and writes nothing to the plain log", async (t) => {
  for (const [columns, rows] of [
    [100, 40],
    [60, 14],
  ] as const) {
    const deployed: { cloud?: Cloud } = {};
    const api = await fakeBackOffice(t, () => deployed.cloud);
    const cloud = newCloud(api.url);
    deployed.cloud = cloud;
    const runner = fakeRunner(cloud);
    const { deps, output } = setupDeps(t, { runner, prompt: scriptedPrompter().prompt, repo: tempRepo(t) });
    const terminal = fakeTerminal(columns, rows);
    const view = terminalView({ out: terminal.out, level: "truecolor", frameMs: 0 });
    assert.equal(await runSetup({ ...OPTIONS, engines: ["claude", "codex", "opencode"] }, { ...deps, view }), true, terminal.text());
    const key = /([A-Za-z0-9_-]{43})/.exec(terminal.text().split("OWNER KEY")[1] ?? "")?.[1];
    assert.ok(key, "the key is shown");
    assert.equal(terminal.text().split(key).length - 1, 1, "and only once");
    assert.deepEqual(output, [], "nothing went to the plain log");
    assert.match(terminal.text(), /you're in\./);
    assert.match(terminal.text(), /Claude Code[\s\S]*Codex[\s\S]*OpenCode/);
  }
});

test("a stopped setup drawn on a terminal still says what happened and what to do", async (t) => {
  const deployed: { cloud?: Cloud } = {};
  const api = await fakeBackOffice(t, () => deployed.cloud);
  const cloud = { ...newCloud(api.url), failOn: "d1 list" };
  deployed.cloud = cloud;
  const { deps } = setupDeps(t, { runner: fakeRunner(cloud), prompt: scriptedPrompter().prompt, repo: tempRepo(t) });
  const terminal = fakeTerminal(90, 30);
  const view = terminalView({ out: terminal.out, level: "256", frameMs: 0 });
  assert.equal(await runSetup({ ...OPTIONS, engines: ["claude"] }, { ...deps, view }), false);
  assert.match(terminal.text(), /Setup stopped at step 3 of \d+ \(Create or reuse the database and key-value store\)/);
  assert.match(terminal.text(), /What happened: `npx wrangler d1 list --json` failed/);
  assert.match(terminal.text(), /Rerunning is safe/);
});

test("a deploy that fails ends the drawn rail as stopped, never done", () => {
  for (const ok of [true, false]) {
    const terminal = fakeTerminal(90, 30);
    const view = terminalView({ out: terminal.out, level: "truecolor", frameMs: 0 });
    view.step(1, 1, "Apply database migrations and deploy the back office");
    view.say(ok ? "Deployed." : "Deploy failed: wrangler exited 1");
    view.close(ok);
    const text = terminal.text();
    if (ok) assert.match(text, /◇ {2}Apply[\s\S]*└ {2}done/);
    else {
      assert.match(text, /■ {2}Apply[\s\S]*└ {2}stopped/);
      assert.doesNotMatch(text, /◇|└ {2}done/);
    }
  }
});

test("on a very short screen the live region still fits", () => {
  const terminal = fakeTerminal(50, 8);
  const view = terminalView({ out: terminal.out, level: "256", frameMs: 0 });
  view.step(1, 1, "Install into your coding agents");
  view.engines(["claude", "codex", "opencode"], "linking");
  void view.busy("deploying", Promise.resolve());
  view.engines(["claude", "codex", "opencode"], "connected");
  view.close(true);
});

test("the engine tiles and their summary fit a narrow terminal's live region", () => {
  for (const columns of [40, 44, 50, 58]) {
    const terminal = fakeTerminal(columns, 40);
    const view = terminalView({ out: terminal.out, level: "truecolor", frameMs: 0 });
    view.step(1, 1, "Install into your coding agents");
    view.engines(["claude", "codex", "opencode"], "linking");
    view.engines(["claude", "codex", "opencode"], "connected");
    view.say("one more line, so the region redraws");
    view.close(true);
  }
});
