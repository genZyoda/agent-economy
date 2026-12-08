// The brief's blocks, drawn: a chart you click through like a trading
// terminal (symbols, ranges, compare, crosshair, scroll to zoom, drag to pan)
// and a context feed you filter by topic and by what you do with it (read,
// watch, posts, listen). The chart is TradingView's open-source Lightweight
// Charts, bundled with the app (no remote script); the feed opens each item in
// the browser through main's own link check. A chart's element is kept across
// the app's full redraws, so its zoom and crosshair never reset under you.
import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  type IChartApi,
  type ISeriesApi,
  type MouseEventParams,
  type SeriesMarker,
  type SeriesType,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import type { A2uiBlock } from "../../../worker/src/models/a2ui.ts";
import {
  barTimeValue,
  feedTopics,
  lastMove,
  type BriefBlock,
  type ChartBlock,
  type ChartPoint,
  type ChartRange,
  type FeedBlock,
  type FeedItem,
} from "../../../worker/src/models/brief-blocks.ts";
import {
  ago,
  changeOver,
  filterFeed,
  fmtPrice,
  fmtSigned,
  fmtVolume,
  groupsIn,
  hostOf,
  KIND_LABEL,
  lengthLabel,
  previewImage,
  sourceInitial,
  openingRange,
  percentFrom,
  rangesFor,
  rangeStart,
  styleOf,
  timeLabel,
  topicTone,
  type FeedFilter,
  type KindGroup,
} from "../shared/block-view.ts";
import { embeddedOf } from "../shared/a2ui-view.ts";
import { A2uiView, mediaSrc } from "./a2ui.ts";

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c] ?? c);

/** The chart library's own time type for Unix seconds: a whole, non-negative number of seconds. */
const isUtc = (n: number): n is UTCTimestamp => Number.isInteger(n) && n >= 0;
/** A bar's time for the chart library. The schema allows only days and whole seconds, so the fallback never draws a wrong bar: it is the epoch, which no brief's bars reach. */
function toTime(t: string | number): Time {
  if (typeof t === "string") return t;
  return isUtc(t) ? t : "1970-01-01";
}
function fromTime(t: Time): number {
  if (typeof t === "number") return t;
  if (typeof t === "string") return barTimeValue(t);
  return Date.UTC(t.year, t.month - 1, t.day) / 1000;
}

// ---------------------------------------------------------------- chart

const SPARK_W = 72,
  SPARK_H = 22;
/** A symbol's last stretch as a small line, drawn in SVG (no styles, so the CSP holds). */
function spark(points: readonly ChartPoint[]): string {
  const tail = points.slice(-40).map((p) => p.c);
  const lo = Math.min(...tail),
    hi = Math.max(...tail);
  const span = hi - lo || 1;
  const xy = tail.map(
    (c, i) => `${((i / Math.max(1, tail.length - 1)) * SPARK_W).toFixed(1)},${(SPARK_H - ((c - lo) / span) * SPARK_H).toFixed(1)}`,
  );
  return `<svg class="spark" viewBox="0 0 ${SPARK_W} ${SPARK_H}" preserveAspectRatio="none" aria-hidden="true"><polyline vector-effect="non-scaling-stroke" points="${xy.join(" ")}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>`;
}

const LINE_TONES = 6;

function chartShell(block: ChartBlock): string {
  const syms = block.series
    .map((s, i) => {
      const m = lastMove(s);
      const dir = !m ? "" : m.change >= 0 ? "up" : "down";
      return `<button class="ct-sym ${dir} lt-${i % LINE_TONES}" data-ct-sym="${i}" role="tab" aria-selected="false" title="Show ${esc(s.name ?? s.symbol)}">
        <span class="ct-sym-top"><b>${esc(s.symbol)}</b>${m ? `<em>${esc(fmtSigned(m.pct))}%</em>` : ""}</span>
        <span class="ct-sym-px">${m ? esc(fmtPrice(m.last)) : ""}<small>${esc(s.unit ?? "")}</small></span>
        <span class="ct-sym-name">${esc(s.name ?? "")}</span>
        ${spark(s.points)}
      </button>`;
    })
    .join("");
  const sources = [...new Set(block.series.map((s) => s.source.name))];
  const sourceLinks = block.series
    .filter((s, i, all) => s.source.url && all.findIndex((x) => x.source.name === s.source.name) === i)
    .map((s) => `<button class="lnk mini" data-open="${esc(s.source.url)}">${esc(s.source.name)} ↗</button>`)
    .join("");
  return `<header class="bk-h"><span class="bk-kind">Chart</span><h2>${esc(block.title)}</h2>${block.caption ? `<p class="bk-cap">${esc(block.caption)}</p>` : ""}</header>
    <div class="ct-syms" role="tablist" aria-label="Symbols">${syms}</div>
    <div class="ct-panel">
      <div class="ct-tools">
        <div class="ct-ranges" role="group" aria-label="Range"></div>
        <div class="ct-modes" role="group" aria-label="View">
          ${block.series.length > 1 ? `<button class="ct-mode" data-ct-compare="1" aria-pressed="false" title="Every symbol as its % change over the range">Compare all</button>` : ""}
          <button class="ct-mode" data-ct-style="candles" aria-pressed="false">Candles</button>
          <button class="ct-mode" data-ct-style="area" aria-pressed="false">Line</button>
          <button class="ct-mode" data-ct-fit="1" title="Show the whole range again">Reset zoom</button>
          <button class="ct-mode" data-ct-tall="1" aria-pressed="false" title="A taller chart">Expand</button>
        </div>
      </div>
      <div class="ct-legend" aria-live="off"></div>
      <div class="ct-host" role="img" aria-label="${esc(`Chart: ${block.series.map((s) => s.symbol).join(", ")}`)}"></div>
      <p class="ct-hint">Scroll to zoom · drag to pan · hover for the bar</p>
    </div>
    <footer class="ct-foot"><span>Data: ${esc(sources.join(", "))} · as of ${esc(new Date(block.asOf).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }))}</span>${sourceLinks}<button class="lnk mini" data-open="https://www.tradingview.com/">Charts: TradingView Lightweight Charts™ ↗</button></footer>`;
}

interface ChartState {
  sym: number;
  range: ChartRange;
  compare: boolean;
  style: "candles" | "line" | "area";
  tall: boolean;
}

const css = (name: string, fallback: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

class ChartView {
  readonly el: HTMLElement;
  readonly block: ChartBlock;
  private chart: IChartApi | undefined;
  private series: { api: ISeriesApi<SeriesType>; idx: number }[] = [];
  private st: ChartState;
  private offered: ChartRange[];

  constructor(block: ChartBlock, id: string) {
    this.block = block;
    this.el = document.createElement("section");
    this.el.className = "bk chart";
    this.el.id = id;
    this.el.innerHTML = chartShell(block);
    const first = block.series[0];
    this.offered = first ? rangesFor(first.points) : [];
    this.st = {
      sym: 0,
      range: openingRange(block, this.offered),
      compare: false,
      style: first ? styleOf(block, first) : "area",
      tall: false,
    };
    const ranges = this.el.querySelector(".ct-ranges");
    if (ranges)
      ranges.innerHTML = this.offered
        .map((r) => `<button class="ct-range" data-ct-range="${r}" aria-pressed="false">${r}</button>`)
        .join("");
    this.el.addEventListener("click", (e) => this.onClick(e));
  }

  /** Creates the chart once the element is in the document, so it can size itself. */
  mount(): void {
    if (this.chart) return;
    const host = this.el.querySelector<HTMLElement>(".ct-host");
    if (!host) return;
    const intraday = typeof this.block.series[0]?.points[0]?.t === "number";
    this.chart = createChart(host, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: css("--chart-bg", "#121110") },
        textColor: css("--fg-2", "#a8a39b"),
        fontFamily: css("--font-ui", "system-ui"),
        fontSize: 11,
        attributionLogo: false,
      },
      grid: { vertLines: { color: css("--chart-grid", "#ffffff0a") }, horzLines: { color: css("--chart-grid", "#ffffff0a") } },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: css("--chart-cross", "#ffffff55"), labelBackgroundColor: css("--surface-hi", "#292725") },
        horzLine: { color: css("--chart-cross", "#ffffff55"), labelBackgroundColor: css("--surface-hi", "#292725") },
      },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.12, bottom: 0.18 } },
      timeScale: { borderVisible: false, timeVisible: intraday, rightOffset: 4, minBarSpacing: 0.5 },
      handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true },
      handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
    });
    this.chart.subscribeCrosshairMove((p) => this.legend(p));
    this.draw();
  }

  dispose(): void {
    this.chart?.remove();
    this.chart = undefined;
  }

  /** Shows one symbol, as a click on its tile or a feed item's ticker does. */
  showSymbol(symbol: string): boolean {
    const i = this.block.series.findIndex((s) => s.symbol.toLowerCase() === symbol.toLowerCase());
    if (i < 0) return false;
    this.st.sym = i;
    this.st.compare = false;
    this.draw();
    return true;
  }

  private onClick(e: Event): void {
    const t = e.target;
    if (!(t instanceof Element)) return;
    const b = t.closest<HTMLElement>("[data-ct-sym],[data-ct-range],[data-ct-compare],[data-ct-style],[data-ct-fit],[data-ct-tall]");
    if (!b) return;
    const d = b.dataset;
    if (d.ctSym !== undefined) {
      this.st.sym = Number(d.ctSym);
      this.st.compare = false;
      const s = this.block.series[this.st.sym];
      if (s) this.st.style = styleOf(this.block, s);
    } else if (d.ctRange) {
      const r = this.offered.find((x) => x === d.ctRange);
      if (r) this.st.range = r;
    } else if (d.ctCompare) this.st.compare = !this.st.compare;
    else if (d.ctStyle === "candles" || d.ctStyle === "area") {
      this.st.style = d.ctStyle;
      this.st.compare = false;
    } else if (d.ctTall) this.st.tall = !this.st.tall;
    else if (d.ctFit) return this.applyRange();
    this.draw();
  }

  private colors() {
    return {
      up: css("--up", "#3fbf7f"),
      down: css("--down", "#ef6a5a"),
      line: css("--chart-line", "#e9b38f"),
      tones: Array.from({ length: LINE_TONES }, (_, i) => css(`--line-${i}`, "#8ab4f8")),
    };
  }

  private from(): number {
    const pts = this.block.series[this.st.sym]?.points ?? [];
    const last = pts.at(-1);
    return last ? rangeStart(this.st.range, barTimeValue(last.t)) : -Infinity;
  }

  private draw(): void {
    this.syncControls();
    const chart = this.chart;
    if (!chart) return;
    for (const s of this.series) chart.removeSeries(s.api);
    this.series = [];
    const c = this.colors();
    if (this.st.compare) {
      const from = this.from();
      this.block.series.forEach((s, idx) => {
        const api = chart.addSeries(LineSeries, {
          color: c.tones[idx % LINE_TONES],
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: true,
          priceFormat: { type: "custom", formatter: (v: number) => `${fmtSigned(v)}%`, minMove: 0.01 },
        });
        api.setData(percentFrom(s.points, from).map((p) => ({ time: toTime(this.originalTime(s.points, p.t)), value: p.v })));
        this.series.push({ api, idx });
      });
    } else {
      const s = this.block.series[this.st.sym];
      if (!s) return;
      const style = this.st.style === "candles" && s.points.every((p) => p.o !== undefined) ? "candles" : "area";
      let api: ISeriesApi<SeriesType>;
      if (style === "candles") {
        api = chart.addSeries(CandlestickSeries, {
          upColor: c.up,
          downColor: c.down,
          borderVisible: false,
          wickUpColor: c.up,
          wickDownColor: c.down,
          priceFormat: { type: "custom", formatter: fmtPrice, minMove: 0.0001 },
        });
        api.setData(s.points.map((p) => ({ time: toTime(p.t), open: p.o ?? p.c, high: p.h ?? p.c, low: p.l ?? p.c, close: p.c })));
      } else {
        const m = changeOver(s.points, this.from());
        const tone = !m || m.change >= 0 ? c.up : c.down;
        api = chart.addSeries(AreaSeries, {
          lineColor: tone,
          topColor: `${tone}55`,
          bottomColor: `${tone}05`,
          lineWidth: 2,
          priceFormat: { type: "custom", formatter: fmtPrice, minMove: 0.0001 },
        });
        api.setData(s.points.map((p) => ({ time: toTime(p.t), value: p.c })));
      }
      this.series.push({ api, idx: this.st.sym });
      if (s.points.some((p) => p.v !== undefined)) {
        const vol = chart.addSeries(HistogramSeries, {
          priceScaleId: "vol",
          priceFormat: { type: "volume" },
          lastValueVisible: false,
          priceLineVisible: false,
        });
        chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
        vol.setData(
          s.points.map((p, i) => ({
            time: toTime(p.t),
            value: p.v ?? 0,
            color: `${p.c >= (s.points[i - 1]?.c ?? p.c) ? c.up : c.down}40`,
          })),
        );
        this.series.push({ api: vol, idx: -1 });
      }
      const markers: SeriesMarker<Time>[] = this.block.annotations
        .filter((a) => (a.symbol ?? this.block.series[0]?.symbol) === s.symbol)
        .map((a) => ({
          time: toTime(a.t),
          position: a.tone === "down" ? "aboveBar" : "belowBar",
          shape: a.tone === "up" ? "arrowUp" : a.tone === "down" ? "arrowDown" : "circle",
          color: a.tone === "up" ? c.up : a.tone === "down" ? c.down : c.line,
          text: a.label,
        }));
      if (markers.length) createSeriesMarkers(api, markers);
    }
    this.applyRange();
    this.legend();
  }

  /** The bar's own time (a day string or seconds) for a time compare mode computed in seconds. */
  private originalTime(points: readonly ChartPoint[], t: number): string | number {
    return points.find((p) => barTimeValue(p.t) === t)?.t ?? t;
  }

  private applyRange(): void {
    const chart = this.chart;
    const pts = this.block.series[this.st.sym]?.points ?? [];
    if (!chart || !pts.length) return;
    if (this.st.compare) return chart.timeScale().fitContent();
    const from = this.from();
    const start = Math.max(
      0,
      pts.findIndex((p) => barTimeValue(p.t) >= from),
    );
    chart.timeScale().setVisibleLogicalRange({ from: start - 0.5, to: pts.length - 1 + 3 });
  }

  private legend(p?: MouseEventParams<Time>): void {
    const box = this.el.querySelector(".ct-legend");
    if (!box) return;
    const at = p?.time === undefined ? undefined : fromTime(p.time);
    if (this.st.compare) {
      const from = this.from();
      box.innerHTML = this.block.series
        .map((s, i) => {
          const pts = percentFrom(s.points, from);
          const v = (at === undefined ? pts.at(-1) : [...pts].reverse().find((x) => x.t <= at))?.v;
          return `<span class="ct-lg lt-${i % LINE_TONES}"><i></i><b>${esc(s.symbol)}</b> ${v === undefined ? "–" : `<em class="${v >= 0 ? "up" : "down"}">${esc(fmtSigned(v))}%</em>`}</span>`;
        })
        .join("");
      return;
    }
    const s = this.block.series[this.st.sym];
    if (!s) return;
    const bar = at === undefined ? s.points.at(-1) : (s.points.find((x) => barTimeValue(x.t) === at) ?? s.points.at(-1));
    if (!bar) return;
    const i = s.points.indexOf(bar);
    const prev = s.points[i - 1]?.c;
    const chg = prev === undefined ? undefined : bar.c - prev;
    const dir = chg === undefined || chg >= 0 ? "up" : "down";
    const ohlc =
      bar.o !== undefined
        ? `<span>O <b>${esc(fmtPrice(bar.o))}</b></span><span>H <b>${esc(fmtPrice(bar.h ?? bar.c))}</b></span><span>L <b>${esc(fmtPrice(bar.l ?? bar.c))}</b></span>`
        : "";
    const range = changeOver(s.points, this.from());
    box.innerHTML = `<span class="ct-lg-sym"><b>${esc(s.symbol)}</b> ${esc(s.name ?? "")}</span><span class="ct-lg-t">${esc(timeLabel(bar.t))}</span>${ohlc}<span>C <b class="${dir}">${esc(fmtPrice(bar.c))}</b></span>${
      chg === undefined || prev === undefined
        ? ""
        : `<span class="${dir}">${esc(fmtSigned(chg, Math.abs(chg) < 1 ? 4 : 2))} (${esc(fmtSigned((chg / Math.abs(prev || 1)) * 100))}%)</span>`
    }${bar.v !== undefined ? `<span>Vol <b>${esc(fmtVolume(bar.v))}</b></span>` : ""}${range ? `<span class="ct-lg-range">${esc(this.st.range)} <b class="${range.change >= 0 ? "up" : "down"}">${esc(fmtSigned(range.pct))}%</b></span>` : ""}`;
  }

  private syncControls(): void {
    const press = (sel: string, on: (el: HTMLElement) => boolean, attr = "aria-pressed") => {
      for (const el of this.el.querySelectorAll<HTMLElement>(sel)) el.setAttribute(attr, String(on(el)));
    };
    press("[data-ct-sym]", (el) => !this.st.compare && Number(el.dataset.ctSym) === this.st.sym, "aria-selected");
    press("[data-ct-range]", (el) => el.dataset.ctRange === this.st.range);
    press("[data-ct-compare]", () => this.st.compare);
    press(
      "[data-ct-style]",
      (el) => !this.st.compare && (el.dataset.ctStyle === this.st.style || (el.dataset.ctStyle === "area" && this.st.style === "line")),
    );
    press("[data-ct-tall]", () => this.st.tall);
    this.el.classList.toggle("is-compare", this.st.compare);
    this.el.classList.toggle("is-tall", this.st.tall);
    const s = this.block.series[this.st.sym];
    const candles = this.el.querySelector<HTMLButtonElement>('[data-ct-style="candles"]');
    if (candles) candles.disabled = !s?.points.every((p) => p.o !== undefined);
  }
}

/** Chart views by brief and block, kept across the app's redraws. */
const charts = new Map<string, ChartView>();
/** A2UI views by brief and block, kept the same way: a playing sound or a running timer survives a redraw. */
const views = new Map<string, A2uiView>();
/** A block's id in the maps below: its brief and its key, which can't hold a newline. */
const chartId = (digestId: string, key: string) => `${digestId}\n${key}`;
export const blockAnchor = (key: string) => `s-blk-${key.replace(/[^A-Za-z0-9_-]/g, "-")}`;

/** The key a chart or feed inside an A2UI view goes by: its block's key and its component's id. */
const embedKey = (blockKey: string, compId: string) => `${blockKey}--${compId}`;

/**
 * A brief's blocks with the charts and feeds inside its A2UI views lifted out
 * as blocks of their own, so the same chart and feed views draw them, keep
 * their state and find each other (a ticker jumping to its chart).
 */
export function flatBlocks(blocks: readonly BriefBlock[]): (ChartBlock | FeedBlock)[] {
  return blocks.flatMap((b): (ChartBlock | FeedBlock)[] => {
    if (b.type !== "a2ui") return [b];
    return embeddedOf(b.surface.createSurface).map((comp): ChartBlock | FeedBlock =>
      comp.component === "Chart"
        ? {
            type: "chart",
            key: embedKey(b.key, comp.id),
            title: comp.title ?? "",
            ...(comp.caption ? { caption: comp.caption } : {}),
            ...(comp.style ? { style: comp.style } : {}),
            range: comp.range ?? "3M",
            series: comp.series,
            annotations: comp.annotations ?? [],
            asOf: comp.asOf,
          }
        : {
            type: "feed",
            key: embedKey(b.key, comp.id),
            title: comp.title ?? "",
            ...(comp.caption ? { caption: comp.caption } : {}),
            items: comp.items,
          },
    );
  });
}

/** Where a chart goes in the brief; mountBlocks puts the kept (or a new) chart there after each redraw. */
export function chartSlot(digestId: string, block: ChartBlock): string {
  return `<div class="bk-slot" data-chart-slot data-digest="${esc(digestId)}" data-block="${esc(block.key)}"></div>`;
}

/** Where an A2UI view goes in the brief; mountBlocks puts the kept (or a new) view there. */
export function a2uiSlot(digestId: string, block: A2uiBlock): string {
  return `<div class="bk-slot" data-a2-slot data-digest="${esc(digestId)}" data-block="${esc(block.key)}"></div>`;
}

function placeCharts(root: ParentNode, blocksOf: (digestId: string) => readonly BriefBlock[], placed: Set<string>): void {
  for (const slot of root.querySelectorAll<HTMLElement>("[data-chart-slot]")) {
    const digestId = slot.dataset.digest ?? "",
      key = slot.dataset.block ?? "";
    const id = chartId(digestId, key);
    let view = charts.get(id);
    if (!view) {
      const block = flatBlocks(blocksOf(digestId)).find((b): b is ChartBlock => b.type === "chart" && b.key === key);
      if (!block) continue;
      view = new ChartView(block, blockAnchor(key));
      charts.set(id, view);
    }
    slot.replaceWith(view.el);
    view.mount();
    placed.add(id);
  }
}

/**
 * Puts each A2UI view and chart in its slot after a redraw: the same elements
 * as before, so zoom, tabs, timers and sound stay. Views and charts no longer
 * on screen are disposed.
 */
export function mountBlocks(root: ParentNode, blocksOf: (digestId: string) => readonly BriefBlock[]): void {
  const placed = new Set<string>();
  for (const slot of root.querySelectorAll<HTMLElement>("[data-a2-slot]")) {
    const digestId = slot.dataset.digest ?? "",
      key = slot.dataset.block ?? "";
    const id = chartId(digestId, key);
    let view = views.get(id);
    if (!view) {
      const blocks = blocksOf(digestId);
      const block = blocks.find((b): b is A2uiBlock => b.type === "a2ui" && b.key === key);
      if (!block) continue;
      view = new A2uiView(block, blockAnchor(key), digestId, {
        embed: (comp) => {
          const flat = flatBlocks(blocksOf(digestId)).find((b) => b.key === embedKey(key, comp.id));
          if (!flat) return "";
          return flat.type === "chart" ? chartSlot(digestId, flat) : feedHtml(digestId, flat, new Date(), symbolsIn(blocksOf(digestId)));
        },
        remount: (el) => placeCharts(el, blocksOf, new Set()),
        chartSymbols: () => symbolsIn(blocksOf(digestId)),
      });
      views.set(id, view);
    }
    slot.replaceWith(view.el);
    placed.add(id);
  }
  placeCharts(root, blocksOf, placed);
  // A chart inside a kept view has no slot on later redraws: it counts as placed while its element is on screen.
  for (const [id, view] of charts)
    if (!placed.has(id) && !view.el.isConnected) {
      view.dispose();
      charts.delete(id);
    }
  for (const [id, view] of views)
    if (!placed.has(id)) {
      view.dispose();
      views.delete(id);
    }
}

/** A feed item's ticker, clicked: the chart in the same brief shows that symbol and scrolls into view. */
function jumpToSymbol(root: ParentNode, symbol: string): boolean {
  for (const view of charts.values()) {
    if (!root.contains(view.el) || !view.showSymbol(symbol)) continue;
    view.el.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    return true;
  }
  return false;
}

// ----------------------------------------------------------------- feed

/** Each feed's filter, by brief and block, for as long as the window is open. */
const filters = new Map<string, FeedFilter>();

const GLYPH: Record<FeedItem["kind"], string> = {
  article: "¶",
  blog: "✎",
  video: "▶",
  post: "❝",
  podcast: "◉",
  paper: "§",
  filing: "≡",
  newsletter: "✉",
  other: "↗",
};

/** A card's picture, fetched by main through the app's own scheme (desktop/src/main/media.ts); the CSP names no remote origin. */

// A picture that doesn't load leaves the card's own tile showing underneath.
document.addEventListener(
  "error",
  (e) => {
    if (e.target instanceof HTMLImageElement && e.target.classList.contains("fd-img")) e.target.remove();
  },
  true,
);

function feedCard(it: FeedItem, now: Date, lead: boolean, chartSymbols: ReadonlySet<string>): string {
  const plays = it.kind === "video" || it.kind === "podcast";
  const meta = [it.author, ago(it.publishedAt, now), !plays && it.minutes ? `${it.minutes} min read` : ""]
    .filter(Boolean)
    .map((m) => `<span>${esc(m)}</span>`)
    .join("");
  const tickers = (it.symbols ?? [])
    .map((s) =>
      chartSymbols.has(s.toLowerCase())
        ? `<button class="fd-sym" data-ct-jump="${esc(s)}" title="Show ${esc(s)} on the chart">$${esc(s)}</button>`
        : `<span class="fd-sym off">$${esc(s)}</span>`,
    )
    .join("");
  const image = previewImage(it);
  const length = plays ? lengthLabel(it.minutes) : "";
  const media = `<span class="fd-media" aria-hidden="true">
        <span class="fd-tile"><span class="fd-initial">${esc(sourceInitial(it.source))}</span><span class="fd-glyph">${GLYPH[it.kind]}</span></span>
        ${image ? `<img class="fd-img" src="${esc(mediaSrc(image))}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" draggable="false" />` : ""}
        <span class="fd-kind">${esc(KIND_LABEL[it.kind])}</span>
        ${plays ? `<span class="fd-play">${it.kind === "video" ? "▶" : "◉"}</span>` : ""}
        ${length ? `<span class="fd-len">${esc(length)}</span>` : ""}
      </span>`;
  return `<article class="fd-card k-${esc(it.kind)} ${lead ? "lead" : ""} ${image ? "has-img" : ""}">
    <button class="fd-open" data-open="${esc(it.url)}" aria-label="${esc(`Open ${KIND_LABEL[it.kind].toLowerCase()}: ${it.title}`)}">
      ${media}
      <span class="fd-body">
        <span class="fd-src"><b>${esc(it.source)}</b><span>${esc(hostOf(it.url))}</span></span>
        <span class="fd-title">${esc(it.title)}</span>
        <span class="fd-why">${esc(it.why)}</span>
        <span class="fd-meta"><span class="fd-topic tone-${topicTone(it.topic)}">${esc(it.topic)}</span>${meta}<span class="fd-go">Open ${it.kind === "video" ? "video" : it.kind === "post" ? "post" : it.kind === "podcast" ? "episode" : "in browser"} ↗</span></span>
      </span>
    </button>
    ${tickers ? `<div class="fd-syms">${tickers}</div>` : ""}
  </article>`;
}

function feedInner(id: string, block: FeedBlock, now: Date, chartSymbols: ReadonlySet<string>): string {
  const f = filters.get(id) ?? {};
  const topics = feedTopics(block.items);
  const groups = groupsIn(block.items);
  const shown = filterFeed(block.items, f);
  const chip = (attr: string, value: string, label: string, count: number, on: boolean, cls = "") =>
    `<button class="fd-chip ${cls}" ${attr}="${esc(value)}" aria-pressed="${on}">${esc(label)}<small>${count}</small></button>`;
  const topicChips = [
    chip("data-fd-topic", "", "All topics", block.items.length, !f.topic),
    ...topics.map((t) =>
      chip("data-fd-topic", t.topic, t.topic, t.count, f.topic?.toLowerCase() === t.topic.toLowerCase(), `tone-${topicTone(t.topic)}`),
    ),
  ].join("");
  const groupChips =
    groups.length > 1
      ? [
          chip("data-fd-group", "", "Everything", block.items.length, !f.group),
          ...groups.map((g) => chip("data-fd-group", g.id, g.label, g.count, f.group === g.id)),
        ].join("")
      : "";
  const cards = shown.length
    ? shown.map((it, i) => feedCard(it, now, i === 0 && shown.length > 2, chartSymbols)).join("")
    : `<p class="fd-empty">Nothing here with these filters. <button class="lnk mini" data-fd-topic="" data-fd-group="">Show everything</button></p>`;
  return `<header class="bk-h"><span class="bk-kind">Feed · ${block.items.length}</span><h2>${esc(block.title)}</h2>${block.caption ? `<p class="bk-cap">${esc(block.caption)}</p>` : ""}</header>
    <div class="fd-filters"><div class="fd-row" role="group" aria-label="Topic">${topicChips}</div>${groupChips ? `<div class="fd-row" role="group" aria-label="Kind">${groupChips}</div>` : ""}</div>
    <div class="fd-grid">${cards}</div>`;
}

export function feedHtml(digestId: string, block: FeedBlock, now: Date, chartSymbols: ReadonlySet<string>): string {
  const id = chartId(digestId, block.key);
  return `<section class="bk feed" id="${esc(blockAnchor(block.key))}" data-feed data-digest="${esc(digestId)}" data-block="${esc(block.key)}">${feedInner(id, block, now, chartSymbols)}</section>`;
}

/**
 * A click inside a block that the blocks handle themselves: a feed filter
 * (redrawn in place) or a ticker that jumps to the chart. True when handled.
 */
export function blockClick(root: ParentNode, t: Element, blocksOf: (digestId: string) => readonly BriefBlock[], now: Date): boolean {
  const jump = t.closest<HTMLElement>("[data-ct-jump]");
  if (jump?.dataset.ctJump) return jumpToSymbol(root, jump.dataset.ctJump);
  const chip = t.closest<HTMLElement>("[data-fd-topic],[data-fd-group]");
  const section = chip?.closest<HTMLElement>("[data-feed]");
  if (!chip || !section) return false;
  const digestId = section.dataset.digest ?? "",
    key = section.dataset.block ?? "";
  const id = chartId(digestId, key);
  const blocks = blocksOf(digestId);
  const block = flatBlocks(blocks).find((b): b is FeedBlock => b.type === "feed" && b.key === key);
  if (!block) return false;
  const f = { ...(filters.get(id) ?? {}) };
  if (chip.dataset.fdTopic !== undefined) f.topic = chip.dataset.fdTopic || undefined;
  if (chip.dataset.fdGroup !== undefined) {
    const g = groupsIn(block.items).find((x) => x.id === chip.dataset.fdGroup);
    f.group = g ? (g.id satisfies KindGroup) : undefined;
  }
  filters.set(id, f);
  section.innerHTML = feedInner(id, block, now, symbolsIn(blocks));
  return true;
}

/** The symbols a brief's charts carry, lower-cased, so a feed knows which tickers can jump. */
export function symbolsIn(blocks: readonly BriefBlock[]): Set<string> {
  return new Set(flatBlocks(blocks).flatMap((b) => (b.type === "chart" ? b.series.map((s) => s.symbol.toLowerCase()) : [])));
}
