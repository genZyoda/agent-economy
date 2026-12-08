// An A2UI view in the brief reader: the surface an agent composed, drawn with
// the app's own components (shared/a2ui-view.ts) and kept as one element
// across the app's full redraws, like a chart, so a playing sound, a running
// timer, the open tab and what the owner typed never reset under them.
//
// Interactions stay inside the view: tabs, Switch values, filters, inputs,
// table sorts and timers change only its local state, which is never sent
// anywhere. Links (data-open) bubble up to the app, which opens them through
// main's own check. Pictures and sound load through main's media path.
import type { A2uiBlock } from "../../../worker/src/models/a2ui.ts";
import { readPath, writePath } from "../../../worker/src/models/a2ui.ts";
import { clock, esc, initialState, surfaceHtml, type A2uiContext, type A2uiState, type TimerView } from "../shared/a2ui-view.ts";

/** The app's own scheme for pictures and sound: main fetches the https address after its checks (desktop/src/main/media.ts). */
export const MEDIA_SCHEME = "lj-media";
export const mediaSrc = (url: string): string => (url.startsWith("data:") ? url : `${MEDIA_SCHEME}://m/?u=${encodeURIComponent(url)}`);

interface Timer {
  seconds: number;
  /** Milliseconds left when it was last paused or reset. */
  left: number;
  /** When it was started, while running. */
  since?: number;
}

export interface A2uiHooks {
  /** A Chart or Feed component, as the blocks' own views draw it. */
  embed: A2uiContext["embed"];
  /** Puts kept charts back into their slots after the view redraws itself. */
  remount: (el: HTMLElement) => void;
  chartSymbols: () => ReadonlySet<string>;
}

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export class A2uiView {
  readonly el: HTMLElement;
  private readonly block: A2uiBlock;
  private readonly hooks: A2uiHooks;
  private st: A2uiState;
  private timers = new Map<string, Timer>();
  private tick: ReturnType<typeof setInterval> | undefined;

  constructor(block: A2uiBlock, anchor: string, digestId: string, hooks: A2uiHooks) {
    this.block = block;
    this.hooks = hooks;
    this.st = initialState(block.surface.createSurface);
    this.el = document.createElement("section");
    this.el.className = "bk a2";
    this.el.id = anchor;
    this.el.dataset.a2 = "";
    this.el.dataset.digest = digestId;
    this.el.dataset.block = block.key;
    this.el.addEventListener("click", (e) => this.onClick(e));
    this.el.addEventListener("input", (e) => this.onInput(e, false));
    this.el.addEventListener("change", (e) => this.onInput(e, true));
    this.draw();
  }

  dispose(): void {
    if (this.tick) clearInterval(this.tick);
    this.tick = undefined;
    for (const media of this.el.querySelectorAll<HTMLMediaElement>("audio, video")) media.pause();
  }

  private timerView = (id: string, seconds: number): TimerView => {
    const t = this.timers.get(id) ?? { seconds, left: seconds * 1000 };
    const left = t.since === undefined ? t.left : t.left - (Date.now() - t.since);
    return { remaining: Math.max(0, left / 1000), running: t.since !== undefined && left > 0 };
  };

  private draw(): void {
    const b = this.block;
    const ctx: A2uiContext = {
      now: new Date(),
      mediaSrc,
      embed: this.hooks.embed,
      timer: this.timerView,
      chartSymbols: this.hooks.chartSymbols(),
    };
    // Media elements that are playing are kept: a redraw of the view (a tab, a filter) never stops a sound mid-way.
    const playing = new Map<string, HTMLMediaElement>();
    for (const m of this.el.querySelectorAll<HTMLMediaElement>("audio, video")) if (!m.paused) playing.set(m.currentSrc || m.src, m);
    const active = document.activeElement;
    const focusId = active instanceof HTMLElement && this.el.contains(active) ? active.dataset.a2Input : undefined;
    const caret = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? active.selectionStart : null;
    this.el.innerHTML = `<header class="bk-h"><span class="bk-kind">View</span><h2>${esc(b.title)}</h2>${b.caption ? `<p class="bk-cap">${esc(b.caption)}</p>` : ""}</header><div class="a2-surface">${surfaceHtml(b.surface.createSurface, this.st, ctx)}</div>`;
    for (const m of this.el.querySelectorAll<HTMLMediaElement>("audio, video")) {
      const kept = playing.get(m.src);
      if (kept) m.replaceWith(kept);
    }
    // A sound or video the redraw left out (another tab, a filtered-out item) stops: nothing would show it playing.
    for (const m of playing.values()) if (!this.el.contains(m)) m.pause();
    this.hooks.remount(this.el);
    if (focusId) {
      const el = this.el.querySelector<HTMLElement>(`[data-a2-input="${CSS.escape(focusId)}"]`);
      el?.focus({ preventScroll: true });
      if ((el instanceof HTMLInputElement && el.type === "text") || el instanceof HTMLTextAreaElement)
        if (caret !== null) el.setSelectionRange(caret, caret);
    }
    this.syncTicker();
  }

  private set(path: string, value: unknown): void {
    this.st = { ...this.st, data: writePath(this.st.data, path, value) };
  }

  private onClick(e: Event): void {
    const t = e.target;
    if (!(t instanceof Element)) return;
    const el = t.closest<HTMLElement>("[data-a2-tab],[data-a2-set],[data-a2-choice],[data-a2-modal],[data-a2-sort],[data-a2-timer-act]");
    if (!el || !this.el.contains(el)) return;
    const d = el.dataset;
    if (d.a2Tab !== undefined) this.st = { ...this.st, tabs: { ...this.st.tabs, [d.a2Tab]: Number(d.a2Idx ?? 0) } };
    else if (d.a2Set !== undefined) {
      const parsed: unknown = JSON.parse(d.a2Val ?? "null");
      this.set(d.a2Set, parsed);
    } else if (d.a2Choice !== undefined) {
      const path = d.a2Choice,
        value = d.a2Val ?? "";
      const cur = this.readList(path);
      const next =
        d.a2Multi === "true" ? (cur.includes(value) ? cur.filter((x) => x !== value) : [...cur, value]) : cur[0] === value ? [] : [value];
      this.set(path, next);
    } else if (d.a2Modal !== undefined) this.st = { ...this.st, open: { ...this.st.open, [d.a2Modal]: !this.st.open[d.a2Modal] } };
    else if (d.a2Sort !== undefined) {
      const key = d.a2Col ?? "";
      const cur = this.st.sort[d.a2Sort];
      const dir: 1 | -1 = cur?.key === key && cur.dir === 1 ? -1 : 1;
      this.st = { ...this.st, sort: { ...this.st.sort, [d.a2Sort]: { key, dir } } };
    } else if (d.a2TimerAct !== undefined) this.timer(d.a2TimerId ?? "", Number(d.a2Secs ?? 0), d.a2TimerAct);
    e.stopPropagation();
    this.draw();
  }

  private readList(path: string): string[] {
    const cur = readPath(this.st.data, path);
    return Array.isArray(cur) ? cur.map(String) : typeof cur === "string" && cur ? [cur] : [];
  }

  private onInput(e: Event, committed: boolean): void {
    const t = e.target;
    if (!(t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement)) return;
    const path = t.dataset.a2Path;
    if (!path || !this.el.contains(t)) return;
    if (t instanceof HTMLInputElement && t.type === "checkbox") {
      if (!committed) return;
      this.set(path, t.checked);
    } else if (t instanceof HTMLInputElement && (t.type === "range" || t.type === "number")) {
      // A field being cleared or begun with "-" isn't a number yet: it holds no value, and it is left as typed.
      if (t.value.trim() === "") {
        this.set(path, undefined);
        // What shows the value follows at once; a lone "-" being typed is left alone until it is a number.
        if (!t.validity.badInput) this.draw();
        return;
      }
      const n = Number(t.value);
      if (!Number.isFinite(n)) return;
      this.set(path, n);
      // While a slider is dragged, redrawing would drop the thumb: show the number in place, redraw on release.
      if (t.type === "range" && !committed) {
        const shown = t.closest(".a2-slider")?.querySelector("b");
        if (shown) shown.textContent = String(n);
        return;
      }
    } else {
      // Text redraws as the owner types (a bound filter follows), dates once they're chosen.
      if (t instanceof HTMLInputElement && t.type !== "text" && t.type !== "password" && !committed) return;
      this.set(path, t.value.slice(0, 2000));
    }
    this.draw();
  }

  private timer(id: string, seconds: number, act: string): void {
    if (!id || !(seconds > 0)) return;
    const t = this.timers.get(id) ?? { seconds, left: seconds * 1000 };
    const now = Date.now();
    if (act === "start") {
      if (t.left <= 0) t.left = seconds * 1000;
      t.since = now;
    } else if (act === "pause" && t.since !== undefined) {
      t.left = Math.max(0, t.left - (now - t.since));
      t.since = undefined;
    } else if (act === "reset") {
      t.left = seconds * 1000;
      t.since = undefined;
    }
    this.timers.set(id, t);
  }

  /** While a timer runs, its clock and ring update in place a few times a second; when it ends, the view redraws once. */
  private syncTicker(): void {
    const running = [...this.timers.entries()].filter(([, t]) => t.since !== undefined);
    if (!running.length) {
      if (this.tick) clearInterval(this.tick);
      this.tick = undefined;
      return;
    }
    if (this.tick) return;
    this.tick = setInterval(
      () => {
        let ended = false;
        for (const [id, t] of this.timers) {
          if (t.since === undefined) continue;
          const v = this.timerView(id, t.seconds);
          const box = this.el.querySelector<HTMLElement>(`[data-a2-timer="${CSS.escape(id)}"]`);
          if (v.remaining <= 0) {
            t.left = 0;
            t.since = undefined;
            ended = true;
            continue;
          }
          const clockEl = box?.querySelector(".a2-timer-t");
          if (clockEl) clockEl.textContent = clock(v.remaining);
          const ring = box?.querySelector(".a2-timer-ring");
          if (ring) ring.className = `a2-timer-ring a2-p${Math.min(100, Math.round(((1 - v.remaining / t.seconds) * 100) / 5) * 5)}`;
        }
        if (ended) this.draw();
      },
      reduced() ? 1000 : 250,
    );
  }
}
