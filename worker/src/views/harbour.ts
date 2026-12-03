// The harbour at the top of the front page: each department is a house on the
// quay, lit by its week and mirrored in the water. Inline SVG and CSS only, so
// the page keeps its no-script, no-image policy. Everything drawn here is
// decoration; the links and words carry the meaning.
import { HOUSE_WINDOWS, type House, type Sky } from "../models/approval.ts";
import { escapeHtml as e } from "./html.ts";

// Gables of an old canal street, each on a 100-wide wall whose eaves are at y=62.
const GABLES = [
  "M0 62 50 14 100 62Z",
  "M0 62V50H14V38H28V26H40V14H60V26H72V38H86V50H100V62Z",
  "M0 62C22 60 20 34 34 26Q36 12 50 12 64 12 66 26C80 34 78 60 100 62Z",
  "M0 62V32H100V62ZM-3 28H103V34H-3Z",
] as const;
const HEIGHTS = [262, 296, 244, 280, 310, 254, 290, 270] as const;
// The order windows light up in, so one or two lit ones don't sit in a row.
const LIGHT_ORDER = [4, 0, 8, 2, 6, 1, 5, 3, 7] as const;

/** One house. `lit` windows glow; the lantern hangs when the department asks the owner something. */
export function houseSvg({ hue, lit, asks }: Pick<House, "hue" | "lit" | "asks">) {
  const height = HEIGHTS[hue % HEIGHTS.length] ?? 262;
  const glowing = new Set<number>(LIGHT_ORDER.slice(0, lit));
  const gap = (height - 128) / 3;
  const windows = Array.from({ length: HOUSE_WINDOWS }, (_, i) => {
    const x = 12 + (i % 3) * 29;
    const y = 72 + Math.floor(i / 3) * gap;
    return `<g class="${glowing.has(i) ? "lit" : "dim"}"><rect x="${x}" y="${y}" width="18" height="${gap - 14}"/><path d="M${x + 9} ${y}v${gap - 14}M${x} ${y + (gap - 14) * 0.4}h18"/></g>`;
  }).join("");
  const door = height - 48;
  return `<svg class="hue-${hue}" viewBox="-3 0 106 ${height}" aria-hidden="true" focusable="false"><path class="wall" d="${GABLES[hue % GABLES.length]}"/><path class="wall" d="M0 61H100V${height}H0Z"/><path class="shade" d="M0 61H100V64H0ZM92 64H100V${height}H92Z"/><circle class="attic" cx="50" cy="46" r="4.5"/>${windows}<path class="door" d="M40 ${height}V${door + 8}Q50 ${door - 2} 60 ${door + 8}V${height}Z"/><path class="shop" d="M10 ${door + 8}H31V${height - 12}H10ZM69 ${door + 8}H90V${height - 12}H69Z"/>${
    asks ? `<g class="lantern"><circle class="halo" cx="50" cy="${door - 6}" r="30"/><circle cx="50" cy="${door - 6}" r="7"/></g>` : ""
  }</svg>`;
}

const houseLink = (house: House) =>
  `<li><a href="/departments/${encodeURIComponent(house.name)}">${houseSvg(house)}<span class="sign"><strong>${e(house.name)}</strong>${
    house.words ? `<span${house.asks ? ' class="asking"' : ""}>${e(house.words)}</span>` : ""
  }</span></a><div class="reflection" aria-hidden="true">${houseSvg(house)}</div></li>`;

// The far shore, the sun or moon, and two boats: the same for everyone.
const BACKDROP = `<svg class="far" viewBox="0 0 1440 220" preserveAspectRatio="none" aria-hidden="true" focusable="false"><path class="hill-2" d="M0 120Q180 40 380 96T760 70 1120 104 1440 50V220H0Z"/><path class="hill-1" d="M0 168Q220 104 470 150T930 136 1440 128V220H0Z"/></svg>`;
const BOAT = `<svg viewBox="0 0 120 130" aria-hidden="true" focusable="false"><path class="sail" d="M58 6V88H14Q44 56 58 6ZM64 20Q92 58 98 88H64Z"/><path class="hull" d="M4 94H116Q106 116 88 116H30Q12 116 4 94Z"/><circle class="light" cx="61" cy="5" r="4"/></svg>`;

/** The harbour's lighthouse: what stands for the owner, and for changes no department made. */
export const LIGHTHOUSE = `<svg class="tower" viewBox="0 0 120 300" aria-hidden="true" focusable="false"><path class="rock" d="M0 300Q8 268 34 262L88 260Q114 270 120 300Z"/><path class="pale" d="M42 78H78L90 264H30Z"/><path class="band" d="M39.4 118H80.6L83.5 164H36.5ZM33.4 211H86.6L90 264H30Z"/><path class="iron" d="M34 70H86V79H34ZM42 34 60 14 78 34ZM57 4H63V18H57Z"/><path class="lamp" d="M45 34H75V70H45Z"/><path class="pane" d="M55 34V70M65 34V70"/><path class="iron" d="M52 264V240Q60 228 68 240V264Z"/></svg>`;

/** The memory history's opening: the same water and sky, seen from the lighthouse end. `inside` is trusted HTML. */
export function lighthouseScene(sky: Sky, inside: string) {
  return `<div class="harbour point sky-${sky}"><div class="stars" aria-hidden="true"></div>${BACKDROP}
<div class="over">${inside}</div>
<div class="light-end" aria-hidden="true"><i class="beam"></i>${LIGHTHOUSE}</div>
<div class="water" aria-hidden="true"><i class="glint"></i><i class="glint two"></i><div class="boat small-boat">${BOAT}</div></div></div>`;
}

/** The whole scene. `inside` is trusted HTML laid over the sky. */
export function harbourScene(sky: Sky, houses: readonly House[], inside: string) {
  const town = houses.length
    ? `<nav class="town" aria-label="Departments on the harbour"><ul>${houses.map(houseLink).join("")}</ul></nav>`
    : `<div class="town"></div>`;
  return `<div class="harbour sky-${sky}"><div class="stars" aria-hidden="true"></div><div class="orb" aria-hidden="true"></div>${BACKDROP}
<div class="over">${inside}</div>
${town}
<div class="water" aria-hidden="true"><i class="glint"></i><i class="glint two"></i><div class="boat">${BOAT}</div><div class="boat small-boat">${BOAT}</div></div>
<svg class="defs" width="0" height="0" aria-hidden="true" focusable="false"><filter id="ripple" x="-10%" width="120%"><feTurbulence type="fractalNoise" baseFrequency=".008 .09" numOctaves="2" seed="4"/><feDisplacementMap in="SourceGraphic" scale="16" xChannelSelector="R" yChannelSelector="G"/></filter></svg></div>`;
}
