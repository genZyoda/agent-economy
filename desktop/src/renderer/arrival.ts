// The card that slides out of the menu bar when a morning or night brief
// arrives. Three takes, picked in Connections: a slide-out card, a receipt
// that prints the brief's sections, and one big number. Every string is
// escaped; the counts come from main, which takes them from real data.
import type { Arrival } from "../shared/arrival.ts";
import type { ArrivalStyle, LifeJourneyApi } from "../shared/ipc.ts";

declare global {
  interface Window {
    lifeJourney: LifeJourneyApi;
  }
}

const api = window.lifeJourney;
const el = document.getElementById("card");
const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c] ?? c);

const sun = `<svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="8" fill="currentColor"/>${Array.from({ length: 8 }, (_, i) => `<rect x="19" y="2" width="2" height="7" rx="1" fill="currentColor" transform="rotate(${i * 45} 20 20)"/>`).join("")}</svg>`;
const moon = `<svg viewBox="0 0 40 40" aria-hidden="true"><path d="M26 6a14 14 0 1 0 8 22A12 12 0 0 1 26 6z" fill="currentColor"/><circle cx="31" cy="9" r="1.4" fill="currentColor"/><circle cx="35" cy="16" r="1" fill="currentColor"/></svg>`;

function buttons(a: Arrival): string {
  return `<div class="ab"><button class="go" data-open="${esc(a.digestId)}">Read the brief</button><button class="later" data-close="1">Later</button></div>`;
}

function card(a: Arrival): string {
  return `<div class="tail"></div><div class="c ${a.slot}">
    <div class="glow"></div>
    <div class="k"><span class="ico">${a.slot === "morning" ? sun : moon}</span>${esc(a.kicker)}</div>
    <h1>${esc(a.headline)}</h1>
    <div class="stats">${a.stats
      .slice(0, 3)
      .map((s) => `<span><b>${s.n}</b>${esc(s.label)}</span>`)
      .join("")}</div>
    <div class="sub">${esc(a.sub)}</div>
    ${buttons(a)}
  </div>`;
}

function receipt(a: Arrival): string {
  const lines = a.stats.map((s) => `<div class="rl"><span>${esc(s.label)}</span><span class="dots"></span><b>${s.n}</b></div>`).join("");
  return `<div class="r ${a.slot}">
    <div class="rt">LIFE JOURNEY</div>
    <div class="rk">${esc(a.kicker.toUpperCase())}</div>
    <div class="rd">${esc(new Date().toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }))}</div>
    <div class="rule"></div>
    <div class="rh">${esc(a.headline)}</div>
    <div class="rule"></div>
    ${lines}
    <div class="rule"></div>
    <div class="rs">${a.sections.map((s, i) => `<div>${String(i + 1).padStart(2, "0")} ${esc(s)}</div>`).join("")}</div>
    <div class="rule"></div>
    <div class="rl total"><span>READING TIME</span><span class="dots"></span><b>${a.minutes} MIN</b></div>
    ${buttons(a)}
    <div class="zig"></div>
  </div>`;
}

function number(a: Arrival): string {
  const big = a.stats[0];
  return `<div class="nb ${a.slot}">
    <div class="nk">${esc(a.kicker)}</div>
    <div class="nn"><b>${big ? big.n : "0"}</b><span>${esc(big ? big.label : "things need you")}</span></div>
    <div class="nh">${esc(a.headline)}</div>
    ${buttons(a)}
  </div>`;
}

const RENDER: Record<Exclude<ArrivalStyle, "off">, (a: Arrival) => string> = { card, receipt, number };

void api.getArrival().then((got) => {
  if (!el || !got || got.style === "off") return;
  document.body.className = `take-${got.style}`;
  el.innerHTML = RENDER[got.style](got.arrival);
  requestAnimationFrame(() => el.classList.add("in"));
});

el?.addEventListener("click", (e) => {
  const t = e.target;
  if (!(t instanceof Element)) return;
  const open = t.closest<HTMLElement>("[data-open]");
  if (open?.dataset.open) return void api.openBrief(open.dataset.open);
  if (t.closest("[data-close]")) {
    el.classList.remove("in");
    window.setTimeout(() => void api.dismissArrival(), 260);
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") void api.dismissArrival();
});
