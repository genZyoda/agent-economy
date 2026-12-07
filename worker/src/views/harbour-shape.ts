// The harbour's drawings as plain shapes: each house's outline, windows, door
// and lantern, the far shore and the boats. views/harbour.ts turns them into
// SVG strings for the server-rendered pages; the front page (web/) draws the
// same shapes with React. Decoration only: the links and words carry the meaning.
import { HOUSE_WINDOWS, type House } from "../models/approval.ts";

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

export interface HouseShape {
  height: number;
  gable: string;
  wall: string;
  shade: string;
  windows: { lit: boolean; x: number; y: number; height: number; panes: string }[];
  door: string;
  shop: string;
  /** Where the lantern hangs when the department asks the owner something; null otherwise. */
  lantern: { cx: number; cy: number } | null;
}

/** One house. `lit` windows glow; the lantern hangs when the department asks the owner something. */
export function houseShape({ hue, lit, asks }: Pick<House, "hue" | "lit" | "asks">): HouseShape {
  const height = HEIGHTS[hue % HEIGHTS.length] ?? 262;
  const glowing = new Set<number>(LIGHT_ORDER.slice(0, lit));
  const gap = (height - 128) / 3;
  const door = height - 48;
  return {
    height,
    gable: GABLES[hue % GABLES.length] ?? GABLES[0],
    wall: `M0 61H100V${height}H0Z`,
    shade: `M0 61H100V64H0ZM92 64H100V${height}H92Z`,
    windows: Array.from({ length: HOUSE_WINDOWS }, (_, i) => {
      const x = 12 + (i % 3) * 29;
      const y = 72 + Math.floor(i / 3) * gap;
      return { lit: glowing.has(i), x, y, height: gap - 14, panes: `M${x + 9} ${y}v${gap - 14}M${x} ${y + (gap - 14) * 0.4}h18` };
    }),
    door: `M40 ${height}V${door + 8}Q50 ${door - 2} 60 ${door + 8}V${height}Z`,
    shop: `M10 ${door + 8}H31V${height - 12}H10ZM69 ${door + 8}H90V${height - 12}H69Z`,
    lantern: asks ? { cx: 50, cy: door - 6 } : null,
  };
}

/** The far shore's two hills, on a 1440×220 box. */
export const HILLS = {
  far: "M0 120Q180 40 380 96T760 70 1120 104 1440 50V220H0Z",
  near: "M0 168Q220 104 470 150T930 136 1440 128V220H0Z",
} as const;

/** A sailing boat, on a 120×130 box. */
export const BOAT = {
  sail: "M58 6V88H14Q44 56 58 6ZM64 20Q92 58 98 88H64Z",
  hull: "M4 94H116Q106 116 88 116H30Q12 116 4 94Z",
  light: { cx: 61, cy: 5, r: 4 },
} as const;

/** The lighthouse, on a 120×300 box: each part's class and outline. */
export const LIGHTHOUSE_PARTS = [
  { part: "rock", d: "M0 300Q8 268 34 262L88 260Q114 270 120 300Z" },
  { part: "pale", d: "M42 78H78L90 264H30Z" },
  { part: "band", d: "M39.4 118H80.6L83.5 164H36.5ZM33.4 211H86.6L90 264H30Z" },
  { part: "iron", d: "M34 70H86V79H34ZM42 34 60 14 78 34ZM57 4H63V18H57Z" },
  { part: "lamp", d: "M45 34H75V70H45Z" },
  { part: "pane", d: "M55 34V70M65 34V70" },
  { part: "iron", d: "M52 264V240Q60 228 68 240V264Z" },
] as const;

/** The ripple filter the houses' reflections use. */
export const RIPPLE = { baseFrequency: ".008 .09", numOctaves: 2, seed: 4, scale: 16 } as const;
