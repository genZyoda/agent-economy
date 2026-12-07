// The harbour's drawings for the server-rendered pages (department pages and
// the memory history): houses, the lighthouse and the water. Inline SVG and
// CSS only, so those pages keep their no-script, no-image policy. The front
// page draws the same shapes (harbour-shape.ts) with React. Everything drawn here is
// decoration; the links and words carry the meaning.
import type { House, Sky } from "../models/approval.ts";
import { BOAT as BOAT_SHAPE, HILLS, houseShape, LIGHTHOUSE_PARTS } from "./harbour-shape.ts";

/** One house, as SVG. */
export function houseSvg(house: Pick<House, "hue" | "lit" | "asks">) {
  const shape = houseShape(house);
  const windows = shape.windows
    .map(
      (w) => `<g class="${w.lit ? "lit" : "dim"}"><rect x="${w.x}" y="${w.y}" width="18" height="${w.height}"/><path d="${w.panes}"/></g>`,
    )
    .join("");
  return `<svg class="hue-${house.hue}" viewBox="-3 0 106 ${shape.height}" aria-hidden="true" focusable="false"><path class="wall" d="${shape.gable}"/><path class="wall" d="${shape.wall}"/><path class="shade" d="${shape.shade}"/><circle class="attic" cx="50" cy="46" r="4.5"/>${windows}<path class="door" d="${shape.door}"/><path class="shop" d="${shape.shop}"/>${
    shape.lantern
      ? `<g class="lantern"><circle class="halo" cx="${shape.lantern.cx}" cy="${shape.lantern.cy}" r="30"/><circle cx="${shape.lantern.cx}" cy="${shape.lantern.cy}" r="7"/></g>`
      : ""
  }</svg>`;
}

// The far shore, the sun or moon, and two boats: the same for everyone.
const BACKDROP = `<svg class="far" viewBox="0 0 1440 220" preserveAspectRatio="none" aria-hidden="true" focusable="false"><path class="hill-2" d="${HILLS.far}"/><path class="hill-1" d="${HILLS.near}"/></svg>`;
const BOAT = `<svg viewBox="0 0 120 130" aria-hidden="true" focusable="false"><path class="sail" d="${BOAT_SHAPE.sail}"/><path class="hull" d="${BOAT_SHAPE.hull}"/><circle class="light" cx="${BOAT_SHAPE.light.cx}" cy="${BOAT_SHAPE.light.cy}" r="${BOAT_SHAPE.light.r}"/></svg>`;

/** The harbour's lighthouse: what stands for the owner, and for changes no department made. */
export const LIGHTHOUSE = `<svg class="tower" viewBox="0 0 120 300" aria-hidden="true" focusable="false">${LIGHTHOUSE_PARTS.map((p) => `<path class="${p.part}" d="${p.d}"/>`).join("")}</svg>`;

/** The memory history's opening: the same water and sky, seen from the lighthouse end. `inside` is trusted HTML. */
export function lighthouseScene(sky: Sky, inside: string) {
  return `<div class="harbour point sky-${sky}"><div class="stars" aria-hidden="true"></div>${BACKDROP}
<div class="over">${inside}</div>
<div class="light-end" aria-hidden="true"><i class="beam"></i>${LIGHTHOUSE}</div>
<div class="water" aria-hidden="true"><i class="glint"></i><i class="glint two"></i><div class="boat small-boat">${BOAT}</div></div></div>`;
}
