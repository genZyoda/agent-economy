// The Agents board and the mission-control scene a brief opens with. The
// board is a string of escaped HTML the window draws like everything else
// (in the Agents view, and at the top of a brief); the scene is its own
// layer over the window, built and animated here, and it dissolves into the
// board. What either shows is decided in ../shared/standup.ts from the back
// office's view. Plain DOM; positions and sizes go through the CSSOM (the
// CSP allows no inline styles); every motion respects reduced motion, and
// Skip (or Esc, or a click) ends the scene at any point.
import {
  LIGHT_NAMES,
  ringPositions,
  type BoardItem,
  type BoardLane,
  type BoardModel,
  type StandupData,
  type StationView,
} from "../shared/standup.ts";
import type { LifeJourneyApi } from "../shared/ipc.ts";

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c] ?? c);

export const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// ------------------------------------------------------------------ data

export interface StandupState {
  data?: StandupData;
  message?: string;
  loading: boolean;
  /** When the data on hand was read (ms). */
  at: number;
}

export const standup: StandupState = { loading: false, at: 0 };
let inFlight: Promise<StandupData | undefined> | null = null;

/** Reads the board's data unless what's on hand is fresher than `maxAgeMs`; the window redraws when it lands. */
export function loadStandup(api: LifeJourneyApi, onChange: () => void, maxAgeMs = 60_000): Promise<StandupData | undefined> {
  if (standup.data && Date.now() - standup.at < maxAgeMs) return Promise.resolve(standup.data);
  if (inFlight) return inFlight;
  standup.loading = true;
  onChange();
  inFlight = api
    .standup()
    .then((r) => {
      if (r.ok) {
        standup.data = r.data;
        standup.message = undefined;
        standup.at = Date.now();
      } else standup.message = r.message;
      return standup.data;
    })
    .catch(() => {
      standup.message = "Couldn't load your agents. Try again in a moment.";
      return standup.data;
    })
    .finally(() => {
      standup.loading = false;
      inFlight = null;
      onChange();
    });
  return inFlight;
}

// ------------------------------------------------------------------ board

const face = (src: string, cls = "") => `<img class="${cls}" src="${esc(src)}" alt="" draggable="false">`;

/** Where a press on an item, an avatar or a station goes: the queue item to select, or a link to open. */
function target(a: { focus?: string; url?: string } | null | undefined): string {
  if (!a) return "";
  if (a.focus) return `data-sb-focus="${esc(a.focus)}"`;
  if (a.url) return `data-open="${esc(a.url)}"`;
  return "";
}

function itemHtml(it: BoardItem, lane: BoardLane, i: number): string {
  const act = it.action;
  const inner = `${face(it.portrait, "sb-face")}<span class="sb-t">${esc(it.title)}</span><span class="sb-who">${esc(it.who)}</span>${
    act ? `<span class="sb-go">${esc(act.label)} ▸</span>` : ""
  }`;
  const label = `${it.who}: ${it.title}`;
  return act
    ? `<button class="sb-it ${lane.key}" ${target(act)} data-i="${i}" title="${esc(label)}">${inner}</button>`
    : `<div class="sb-it ${lane.key}" data-i="${i}" title="${esc(label)}">${inner}</div>`;
}

function laneHtml(lane: BoardLane): string {
  const items = lane.items.map((it, i) => itemHtml(it, lane, i)).join("");
  return `<div class="sb-lane ${lane.key}" title="${esc(lane.hint)}">
    <h3><span>${esc(lane.title)}</span><em>${lane.total}</em></h3>
    ${items || `<div class="sb-empty">${esc(lane.key === "blocked" ? "Nothing is waiting on you." : lane.hint)}</div>`}
    ${lane.more ? `<div class="sb-more">+${lane.more} more</div>` : ""}
  </div>`;
}

function avatarHtml(s: StationView): string {
  const title = `${s.who} · ${LIGHT_NAMES[s.light]} · ${s.line}`;
  const inner = `${face(s.portrait)}<i class="sb-led ${s.light}"></i>`;
  return s.url
    ? `<button class="sb-av" data-open="${esc(s.url)}" title="${esc(title)}" aria-label="${esc(title)}">${inner}</button>`
    : `<span class="sb-av" title="${esc(title)}">${inner}</span>`;
}

function weekHtml(m: BoardModel): string {
  const px = (n: number) => Math.round((n / m.chartMax) * 84);
  const hasShipped = m.chart.some((d) => d.shipped !== null);
  const cols = m.chart
    .map((d) => {
      const tip = `${d.label}: ${d.done} runs done${d.shipped !== null ? `, ${d.shipped} shipped` : ""}${d.asked ? `, asked you ${d.asked}` : ""}`;
      return `<div class="sb-col ${d.today ? "today" : ""}" title="${esc(tip)}" aria-label="${esc(tip)}">
        <span class="sb-dots">${"●".repeat(Math.min(d.asked, 5))}</span><span class="sb-n">${d.done}</span>
        <div class="sb-barbox"><div class="sb-tot" data-h="${Math.max(d.done ? 4 : 2, px(d.done))}"></div>${
          d.shipped ? `<div class="sb-shp" data-h="${Math.max(3, px(d.shipped))}"></div>` : ""
        }</div><span class="sb-day">${esc(d.label)}</span></div>`;
    })
    .join("");
  return `<div class="sb-week"><h3><span>Last ${m.chart.length} days</span><span class="sb-leg"><span><i class="k-done"></i>Runs done</span>${
    hasShipped ? `<span><i class="k-shp"></i>Shipped</span>` : ""
  }<span><b>●</b> Asked you</span></span></h3><div class="sb-bars">${cols}</div></div>`;
}

/** The board. `arriving` plays its entrance (once, as the scene dissolves into it). */
export function boardHtml(m: BoardModel, opts: { arriving: boolean; replay: boolean }): string {
  // A brief keeps its own sky; the Agents view follows the clock (sunrise by day, the night sky after dark).
  const hour = new Date().getHours();
  const tone = m.slot === "night" ? "n" : m.slot === "morning" ? "m" : hour >= 18 || hour < 6 ? "n" : "m";
  const stats = m.stats.map((s) => `<div class="sb-stat ${s.tone}"><b>${esc(s.value)}</b><span>${esc(s.label)}</span></div>`).join("");
  return `<section class="sboard ${tone} ${opts.arriving ? "arrive" : ""}" aria-label="Agents board">
    <div class="sb-orb" aria-hidden="true"></div>
    <div class="sb-head">${face(m.center.portrait, "sb-me")}<div class="sb-hl"><h2>${esc(m.headline)}</h2><div class="sb-sub">${esc(m.sub)}</div></div>${
      opts.replay && m.stations.length
        ? `<button class="sb-replay" data-sb="replay" title="Play the standup again">▶ Replay standup</button>`
        : ""
    }</div>
    <div class="sb-strip">${[m.center, ...m.stations].map(avatarHtml).join("")}</div>
    <div class="sb-stats">${stats}</div>
    <div class="sb-lanes">${m.lanes.map(laneHtml).join("")}</div>
    ${weekHtml(m)}
  </section>`;
}

/** The Agents view: the board on its own, reachable any time. */
export function agentsViewHtml(model: BoardModel | undefined, state: StandupState, asOf: string, arriving: boolean): string {
  const body = model
    ? boardHtml(model, { arriving, replay: true })
    : `<div class="av-empty">${esc(state.loading ? "Loading your agents…" : (state.message ?? "Nothing to show yet."))}</div>`;
  return `<div class="agentsview" role="dialog" aria-label="Agents">
    <div class="av-bar"><b>Agents</b><span class="quiet">${esc(state.loading ? "Updating…" : asOf ? `Updated ${asOf}` : "")}${
      model && state.message ? ` · ${esc(state.message)}` : ""
    }</span><button class="tool" data-sb="refresh" title="Refresh">↻</button><button class="x" data-act="closeagents">Close (Esc)</button></div>
    <div class="av-page">${body}</div>
  </div>`;
}

// ------------------------------------------------------------------ scene

let scene: { el: HTMLElement; skip: () => void } | null = null;
export const scenePlaying = () => scene !== null;

/** Ends the scene now, wherever it is. */
export function skipScene(): void {
  scene?.skip();
}

const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

/** The scene's frame: the grid, Employee 0 at the centre, the caption and Skip. Stations come when the data does. */
function frameHtml(slot: "morning" | "night" | "now"): string {
  return `<div class="mc-grid" aria-hidden="true"></div><div class="mc-sweep" aria-hidden="true"></div>
    <svg class="mc-lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"></svg>
    <div class="mc-core">${face("characters/employee-0.webp")}<span class="mc-lab">Employee 0</span></div>
    <div class="mc-bub" aria-live="polite"></div>
    <div class="mc-cap">${esc(slot === "night" ? "Night standup" : slot === "morning" ? "Morning standup" : "Standup")}</div>
    <button class="mc-skip" type="button">Skip ⏭</button>`;
}

/** Each department's station around the centre, and the lines between them. */
function stationsHtml(m: BoardModel): { lines: string; stations: string } {
  const pos = ringPositions(m.stations.length);
  return {
    lines: pos.map((p, i) => `<line x1="50" y1="50" x2="${p.x}" y2="${p.y}" data-i="${i}"></line>`).join(""),
    stations: m.stations
      .map(
        (s, i) =>
          `<div class="mc-stn" data-i="${i}" data-x="${pos[i]?.x ?? 50}" data-y="${pos[i]?.y ?? 50}"><span class="mc-led ${s.light}"></span>${face(
            s.portrait,
          )}<span class="mc-lab">${esc(s.who)}</span></div>`,
      )
      .join(""),
  };
}

function centreOf(el: Element, box: DOMRect): [number, number] {
  const r = el.getBoundingClientRect();
  return [r.left + r.width / 2 - box.left, r.top + r.height / 2 - box.top];
}

/**
 * Plays the scene over the window, then dissolves it, calling `onDissolve`
 * as it starts to fade (draw the board then) and `onDone` once it's gone.
 * The board's data may still be on its way: the scene starts with the
 * centre and adds the stations when it lands (or fades out without them).
 */
export async function playScene(opts: {
  data: Promise<BoardModel | undefined>;
  mode: "full" | "quick";
  slot: "morning" | "night" | "now";
  onDissolve: () => void;
  onDone: () => void;
}): Promise<void> {
  skipScene();
  const el = document.createElement("div");
  el.className = `mc ${opts.slot === "night" ? "n" : "m"} ${opts.mode}`;
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", "Standup");
  let skipped = false;
  let finished = false;
  const running: Animation[] = [];
  const anim = (target: Element, frames: Keyframe[], o: KeyframeAnimationOptions) => {
    const a = target.animate(frames, o);
    running.push(a);
    return a;
  };
  const finish = () => {
    if (finished) return;
    finished = true;
    scene = null;
    el.remove();
    document.removeEventListener("keydown", onKey, true);
    opts.onDone();
  };
  const dissolve = async (ms: number) => {
    opts.onDissolve();
    const a = el.animate(
      [
        { opacity: 1, filter: "blur(0px)", transform: "scale(1)" },
        { opacity: 0, filter: "blur(12px)", transform: "scale(1.05)" },
      ],
      { duration: ms, easing: "ease-in", fill: "forwards" },
    );
    await a.finished.catch(() => undefined);
    finish();
  };
  const skip = () => {
    if (skipped || finished) return;
    skipped = true;
    for (const a of running) a.cancel();
    void dissolve(reducedMotion() ? 0 : 180);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" || e.key === " " || e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      skip();
    }
  };
  scene = { el, skip };
  el.innerHTML = frameHtml(opts.slot);
  document.body.appendChild(el);
  el.addEventListener("click", skip);
  document.addEventListener("keydown", onKey, true);
  el.querySelector<HTMLButtonElement>(".mc-skip")?.focus({ preventScroll: true });

  const f = opts.mode === "quick" ? 0.35 : 1;
  const wait = async (ms: number) => {
    if (!skipped) await sleep(ms * f);
  };
  const core = el.querySelector(".mc-core");
  if (core)
    anim(
      core,
      [
        { transform: "translate(-50%,-50%) scale(.6)", opacity: 0 },
        { transform: "translate(-50%,-50%) scale(1)", opacity: 1 },
      ],
      { duration: 500 * f, easing: "cubic-bezier(.2,.9,.3,1.2)", fill: "both" },
    );
  const model = await Promise.race([opts.data, sleep(2500).then(() => undefined)]);
  if (skipped) return;
  if (!model || !model.stations.length) {
    await wait(600);
    if (!skipped) await dissolve(500);
    return;
  }
  // The stations arrive: drawn now, with their lines.
  const drawn = stationsHtml(model);
  const svg = el.querySelector(".mc-lines");
  if (svg) svg.innerHTML = drawn.lines;
  el.querySelector(".mc-bub")?.insertAdjacentHTML("beforebegin", drawn.stations);
  const stations = [...el.querySelectorAll<HTMLElement>(".mc-stn")];
  for (const s of stations) {
    s.style.left = `${s.dataset.x}%`;
    s.style.top = `${s.dataset.y}%`;
  }
  stations.forEach((s, i) =>
    anim(
      s,
      [
        { opacity: 0, transform: "translate(-50%,-50%) scale(.4)" },
        { opacity: 1, transform: "translate(-50%,-50%) scale(1)" },
      ],
      {
        duration: 420 * f,
        delay: i * 70 * f,
        easing: "cubic-bezier(.2,.9,.3,1.25)",
        fill: "both",
      },
    ),
  );
  for (const line of el.querySelectorAll<SVGLineElement>(".mc-lines line"))
    anim(line, [{ strokeDashoffset: "60" }, { strokeDashoffset: "0" }], {
      duration: 700 * f,
      delay: Number(line.dataset.i) * 60 * f,
      fill: "both",
    });
  await wait(450 + stations.length * 70);

  // Each station reports: a packet flies to the centre, its light comes on, its line shows.
  const box = el.getBoundingClientRect();
  const centre = core ? centreOf(core, box) : [box.width / 2, box.height / 2];
  const bubble = el.querySelector<HTMLElement>(".mc-bub");
  const order = model.stations.map((s, i) => ({ s, i })).filter(({ s }) => s.light !== "idle");
  const quiet = model.stations.map((s, i) => ({ s, i })).filter(({ s }) => s.light === "idle");
  for (const { i } of quiet) stations[i]?.classList.add("on");
  const fly = (i: number) => {
    const st = stations[i];
    if (!st) return;
    const from = centreOf(st, box);
    const p = document.createElement("span");
    p.className = `mc-pkt ${model.stations[i]?.light ?? "idle"}`;
    el.appendChild(p);
    const a = anim(
      p,
      [
        { transform: `translate(${from[0]}px,${from[1]}px) scale(.6)`, opacity: 0 },
        { transform: `translate(${from[0]}px,${from[1]}px) scale(1)`, opacity: 1, offset: 0.15 },
        { transform: `translate(${centre[0]}px,${centre[1]}px) scale(.5)`, opacity: 0.2 },
      ],
      { duration: 650 * Math.max(f, 0.6), easing: "ease-in-out", fill: "forwards" },
    );
    void a.finished.then(() => p.remove()).catch(() => p.remove());
    st.classList.add("on");
  };
  if (opts.mode === "quick") {
    for (const { i } of order) fly(i);
    await wait(900);
  } else {
    for (const { s, i } of order.slice(0, 8)) {
      if (skipped) return;
      fly(i);
      stations[i]?.classList.add("talk");
      if (bubble) {
        bubble.innerHTML = `<small>${esc(s.who)}</small>${esc(s.line)}`;
        bubble.classList.add("on");
      }
      await wait(560);
      stations[i]?.classList.remove("talk");
    }
    for (const { i } of order.slice(8)) fly(i);
    if (bubble && !skipped) {
      bubble.innerHTML = `<small>${esc(model.center.who)}</small>${esc(model.headline)}`;
      bubble.classList.add("on", "core");
    }
    await wait(1100);
  }
  if (!skipped) await dissolve(opts.mode === "quick" ? 450 : 750);
}
