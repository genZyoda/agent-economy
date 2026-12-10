// What setup shows as it runs. `runSetup` reports what happens (a step starts, a
// line of news, the deploy is under way, the owner key, the end) and a view
// turns it into output:
//
// - `plainView` writes the same lines setup always wrote, through `log`. It is
//   what agents (`--agent`), CI, pipes, NO_COLOR and TERM=dumb get, and what the
//   tests read: those lines are setup's machine-friendly interface.
// - `terminalView` draws them on a colour terminal (scripts/setup/look.ts): the
//   wordmark, a step rail whose current step spins with its time, the operator
//   during the deploy, engine tiles, the owner-key box and the welcome. The
//   spinner redraws only the few lines at the bottom (the live region) while the
//   real work runs; it never waits for anything.
import {
  COLORS,
  MIN_COLUMNS,
  duration,
  spinnerFrame,
  engineTiles,
  keyReveal,
  opening,
  operator,
  paint,
  rail,
  welcome,
  wrap,
  type ColorLevel,
  type Paint,
} from "./look.ts";

export interface StopReport {
  step: number;
  total: number;
  title: string;
  message: string;
  hint: string;
}

export interface SetupView {
  /** The run starts (not for --dry-run, which prints its plan as plain lines). */
  open(heading: string): void;
  /** A line outside any step, as written (the stale-checkout guard's report). */
  note(line: string): void;
  /** A step starts. */
  step(index: number, total: number, title: string): void;
  /** A line of news, in a step or before the first. */
  say(line: string): void;
  /** A low-importance line (one file the kit wrote): the terminal view counts them instead of listing each. */
  detail(line: string): void;
  /** An empty line. */
  blank(): void;
  /** The current step finished. */
  stepDone(): void;
  /** Slow work under way (the Worker's deploy): the terminal view shows the operator until it settles. */
  busy<T>(status: string, work: Promise<T>): Promise<T>;
  /** The engines being connected, and then connected. */
  engines(engines: readonly string[], state: "linking" | "connected"): void;
  /** A new owner key, shown once. */
  ownerKey(key: string): void;
  /** Setup stopped: what happened and what to do. */
  stopped(report: StopReport): void;
  /** Something else is about to use the terminal (a question, `wrangler login`): stop redrawing over it. */
  interrupt(): void;
  /** Every step finished: the welcome. */
  /** `app`: the desktop app setup signed in, which opens next. `todo`: steps left for the owner by hand (Codex's /hooks). */
  done(api: string, app?: string, todo?: readonly string[]): void;
  /** The run ends without the welcome (`npm run deploy`): done, or stopped. */
  close(ok: boolean): void;
}

/** The lines setup has always written. */
export function plainView(log: (line: string) => void): SetupView {
  const say = (line: string) => log(`  ${line}`);
  return {
    open: (heading) => log(heading),
    note: log,
    step: (index, total, title) => {
      log("");
      log(`[${index}/${total}] ${title}`);
    },
    say,
    detail: say,
    blank: () => log(""),
    stepDone: () => undefined,
    busy: (_status, work) => work,
    engines: () => undefined,
    ownerKey: (key) => {
      log("");
      log("  ┌─ Your owner key ─ shown once: save this in your password manager now ─");
      log("  │");
      log(`  │   ${key}`);
      log("  │");
      log("  │ It signs you in to the approval page and approves what your agents propose.");
      log("  │ Setup did not save it anywhere: agents on this machine can read files,");
      log("  │ and a key on disk would let them approve their own proposals.");
      log("  │ Lost it? Run `npm run setup -- --reset-owner-key` for a new one.");
      log("  └─");
    },
    stopped: ({ step, total, title, message, hint }) => {
      log("");
      log(`Setup stopped at step ${step} of ${total} (${title}).`);
      log(`  What happened: ${message.split("\n").join("\n    ")}`);
      if (hint) log(`  What to do:    ${hint}`);
      log("  Rerunning is safe: setup reuses everything it already made.");
    },
    interrupt: () => undefined,
    // The plain lines end with what's left to do by hand, so it is the last thing read, not lost mid-log.
    done: (_api, _app, todo = []) => {
      if (!todo.length) return;
      log("");
      log(todo.length === 1 ? "One step left:" : "Steps left:");
      for (const line of todo) say(line);
    },
    close: () => undefined,
  };
}

export interface TerminalOutput {
  write(text: string): void;
  /** The terminal's width now (it can change while setup runs). */
  columns(): number;
  /** The terminal's height now. */
  rows(): number;
}

export interface TerminalViewOptions {
  out: TerminalOutput;
  level: Exclude<ColorLevel, "none">;
  version?: string | undefined;
  now?: () => number;
  /** How often the spinner redraws; 0 draws only on news (tests). */
  frameMs?: number;
}

/** Whether to draw: a colour terminal wide enough, and nobody (an agent) reading the output as text. */
export function wantsTerminalView({ level, columns, agent }: { level: ColorLevel; columns: number; agent: boolean }) {
  return level !== "none" && !agent && columns >= MIN_COLUMNS;
}

const ERASE_UP = (rows: number) => (rows > 0 ? `\u001b[${rows}F\u001b[J` : "\r\u001b[J");

/** Setup drawn on a colour terminal. */
export function terminalView({ out, level, version, now = Date.now, frameMs = 80 }: TerminalViewOptions): SetupView {
  const p: Paint = paint(level);
  const cols = () => Math.max(MIN_COLUMNS, out.columns());

  // The live region: the lines at the bottom that are redrawn in place. Each ends with a newline, so the cursor sits at
  // the start of the line below it.
  let liveRows = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  let tick = 0;

  interface Current {
    index: number;
    total: number;
    title: string;
    started: number;
    /** The step's header and lines are still in the live region, so the header can turn from ◆ to ◇. */
    held: string[] | undefined;
    files: number;
    engines: { names: readonly string[]; state: "linking" | "connected" } | undefined;
    busy: { status: string; started: number } | undefined;
  }
  let current: Current | undefined;
  let finished = false;

  const commit = (lines: readonly string[]) => {
    if (lines.length) out.write(`${lines.join("\n")}\n`);
  };

  /** A step's title, cut to leave room for the marker, spinner and time on one line. */
  const clip = (title: string) => {
    const room = cols() - 16;
    return title.length <= room ? title : `${title.slice(0, Math.max(1, room - 1))}…`;
  };

  const liveLines = (compact = false): string[] => {
    if (!current) return [];
    const c = current;
    const elapsed = now() - c.started;
    const lines: string[] = [];
    if (c.held) lines.push(rail.active(p, clip(c.title), tick, elapsed), ...c.held);
    if (c.engines)
      lines.push(
        ...engineTiles(p, compact ? 0 : cols() - 1, c.engines.names, c.engines.state, tick).map((line) => `${rail.bar(p, true)}${line}`),
      );
    if (c.busy) {
      const seconds = Math.floor((now() - c.busy.started) / 1000);
      // Compact: the spinner without the operator, when the screen is too short for him.
      lines.push(
        ...operator(p, compact ? 0 : cols() - 3, tick, `${c.busy.status} · ${seconds}s`).map((line) => `${rail.bar(p, true)} ${line}`),
      );
    }
    if (!c.held && !c.engines && !c.busy)
      lines.push(`${rail.bar(p, true)}  ${p.fg(COLORS.orange, spinnerFrame(tick))} ${p.fg(COLORS.dim, duration(elapsed))}`);
    lines.push(rail.bar(p), rail.bottom(p, `step ${c.index} of ${c.total}`));
    return lines;
  };

  const draw = () => {
    if (finished) return;
    const room = Math.max(1, out.rows() - 2);
    let lines = liveLines();
    // Never redraw more lines than the screen holds: the cursor can't go back above its top.
    if (lines.length > room && current?.held) {
      release();
      lines = liveLines();
    }
    if (lines.length > room) lines = liveLines(true);
    // A very short screen: keep the bottom of the region (the spinner and the step count).
    if (lines.length > room) lines = lines.slice(-room);
    out.write(ERASE_UP(liveRows) + (lines.length ? `${lines.join("\n")}\n` : ""));
    liveRows = lines.length;
  };

  /** Clears the live region (the cursor goes back to where it started). */
  const clearLive = () => {
    if (liveRows) out.write(ERASE_UP(liveRows));
    liveRows = 0;
  };

  const startTimer = () => {
    if (timer || frameMs <= 0) return;
    timer = setInterval(() => {
      tick++;
      draw();
    }, frameMs);
    // A spinner never keeps setup running.
    timer.unref?.();
  };
  const stopTimer = () => {
    if (timer) clearInterval(timer);
    timer = undefined;
  };

  /** Stops holding the step's header in the live region: what's there is written for good. */
  const release = () => {
    if (!current?.held) return;
    const held = current.held;
    current.held = undefined;
    clearLive();
    commit([`${p.fg(COLORS.orange, "◆")}  ${p.bold(current.title)}`, ...held]);
  };

  /** Adds lines under the current step (or, outside a step, on the rail). */
  const add = (lines: readonly string[]) => {
    if (!current) {
      commit(lines);
      return;
    }
    if (current.held) {
      current.held.push(...lines);
      // A step with a lot to say would outgrow the screen; let its header go and keep only the spinner live.
      if (current.held.length + 6 > Math.max(8, out.rows() - 4)) release();
      draw();
      startTimer();
      return;
    }
    clearLive();
    commit(lines);
    draw();
    startTimer();
  };

  const news = (text: string, tone?: string) => rail.detail(p, text, cols(), current !== undefined, tone);

  const closeStep = (ok: boolean) => {
    const c = current;
    if (!c) return;
    const elapsed = now() - c.started;
    const files = c.files ? news(`${c.files} file${c.files === 1 ? "" : "s"} written`, COLORS.dim) : [];
    clearLive();
    if (ok) {
      if (c.held) commit([rail.done(p, c.title, elapsed), ...c.held.map((line) => dimRail(line)), ...files.map(dimRail)]);
      else commit([...files.map(dimRail), `${rail.bar(p)}  ${p.fg(COLORS.green, "◇")} ${p.fg(COLORS.dim, `done · ${duration(elapsed)}`)}`]);
    } else if (c.held) commit([rail.failed(p, c.title), ...c.held]);
    else commit([rail.failed(p, c.title)]);
    current = undefined;
    stopTimer();
  };

  /** A finished step's lines keep their text and lose the accent on the bar. */
  const dimRail = (line: string) => line.replace(rail.bar(p, true), rail.bar(p));

  return {
    open: (heading) => {
      commit(opening(p, cols(), version));
      commit(["", rail.top(p, cols() >= 72 ? heading.replace(/^agent-economy setup: /, "") : "")]);
    },
    note: (line) => add(line ? news(line) : [rail.bar(p)]),
    step: (index, total, title) => {
      if (current) closeStep(true);
      commit([rail.bar(p)]);
      current = { index, total, title, started: now(), held: [], files: 0, engines: undefined, busy: undefined };
      draw();
      startTimer();
    },
    say: (line) => add(news(line, COLORS.dim)),
    detail: (line) => {
      if (current) {
        current.files++;
        draw();
      } else add(news(line, COLORS.dim));
    },
    blank: () => add([rail.bar(p, current !== undefined)]),
    stepDone: () => closeStep(true),
    busy: async (status, work) => {
      if (!current) return work;
      current.busy = { status, started: now() };
      draw();
      startTimer();
      try {
        return await work;
      } finally {
        if (current) current.busy = undefined;
        draw();
      }
    },
    engines: (names, state) => {
      if (!current) return;
      current.engines = { names, state };
      draw();
      if (state === "connected") {
        // The lit tiles stay on screen: written for good under the step.
        const tiles = engineTiles(p, cols() - 1, names, "connected").map((line) => `${rail.bar(p, true)}${line}`);
        current.engines = undefined;
        // Wrapped like every other line in the live region, so the redraw's count stays right on a narrow terminal.
        const summary = wrap("memory · persona · hooks installed in each engine", cols() - 4).map(
          (line) => `${rail.bar(p, true)}  ${p.fg(COLORS.dim, line)}`,
        );
        add([...tiles, ...summary]);
      }
    },
    ownerKey: (key) => {
      release();
      clearLive();
      // Written once, outside the live region, so no redraw ever writes it again.
      commit(keyReveal(p, cols(), key));
      draw();
    },
    stopped: ({ step, total, title, message, hint }) => {
      closeStep(false);
      const red = (text: string) => p.fg(COLORS.red, text);
      commit([
        "",
        `  ${p.bold(red(`Setup stopped at step ${step} of ${total} (${title}).`))}`,
        `  ${red("What happened:")} ${message.split("\n").join("\n    ")}`,
        ...(hint ? [`  ${p.fg(COLORS.yellow, "What to do:   ")} ${hint}`] : []),
        `  ${p.fg(COLORS.dim, "Rerunning is safe: setup reuses everything it already made.")}`,
      ]);
    },
    interrupt: () => {
      release();
      stopTimer();
      clearLive();
    },
    done: (api, app, todo = []) => {
      closeStep(true);
      commit([rail.bar(p), rail.bottom(p, "all done"), ...welcome(p, cols(), api, app, todo)]);
      finished = true;
    },
    close: (ok) => {
      closeStep(ok);
      commit([rail.bar(p), ok ? rail.bottom(p, "done") : p.fg(COLORS.red, "└  stopped")]);
      finished = true;
    },
  };
}
