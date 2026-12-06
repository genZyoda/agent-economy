// The harbour at the top of the front page: each department is a house on the
// quay, lit by its week and mirrored in the water, with a lantern when it asks
// the owner something. The same shapes the server-rendered pages draw
// (worker/src/views/harbour-shape.ts). Decoration: the links and words carry the meaning.
import type { ReactNode } from "react";
import type { FrontPageView } from "../../worker/src/models/front-page.ts";
import { BOAT, HILLS, houseShape, LIGHTHOUSE_PARTS, RIPPLE } from "../../worker/src/views/harbour-shape.ts";

type House = FrontPageView["houses"][number];

export function HouseSvg({ hue, lit, asks }: Pick<House, "hue" | "lit" | "asks">) {
  const shape = houseShape({ hue, lit, asks });
  return (
    <svg className={`hue-${hue}`} viewBox={`-3 0 106 ${shape.height}`} aria-hidden="true" focusable="false">
      <path className="wall" d={shape.gable} />
      <path className="wall" d={shape.wall} />
      <path className="shade" d={shape.shade} />
      <circle className="attic" cx="50" cy="46" r="4.5" />
      {shape.windows.map((w, i) => (
        <g key={i} className={w.lit ? "lit" : "dim"}>
          <rect x={w.x} y={w.y} width="18" height={w.height} />
          <path d={w.panes} />
        </g>
      ))}
      <path className="door" d={shape.door} />
      <path className="shop" d={shape.shop} />
      {shape.lantern ? (
        <g className="lantern">
          <circle className="halo" cx={shape.lantern.cx} cy={shape.lantern.cy} r="30" />
          <circle cx={shape.lantern.cx} cy={shape.lantern.cy} r="7" />
        </g>
      ) : null}
    </svg>
  );
}

export const Lighthouse = () => (
  <svg className="tower" viewBox="0 0 120 300" aria-hidden="true" focusable="false">
    {LIGHTHOUSE_PARTS.map((p, i) => (
      <path key={i} className={p.part} d={p.d} />
    ))}
  </svg>
);

const Boat = () => (
  <svg viewBox="0 0 120 130" aria-hidden="true" focusable="false">
    <path className="sail" d={BOAT.sail} />
    <path className="hull" d={BOAT.hull} />
    <circle className="light" cx={BOAT.light.cx} cy={BOAT.light.cy} r={BOAT.light.r} />
  </svg>
);

function HouseLink({ house }: { house: House }) {
  return (
    <li>
      <a href={`/departments/${encodeURIComponent(house.name)}`}>
        <HouseSvg {...house} />
        <span className="sign">
          <strong>{house.name}</strong>
          {house.words ? <span className={house.asks ? "asking" : undefined}>{house.words}</span> : null}
        </span>
      </a>
      <div className="reflection" aria-hidden="true">
        <HouseSvg {...house} />
      </div>
    </li>
  );
}

/** The whole scene, with the masthead and the lead laid over the sky. */
export function Harbour({ sky, houses, children }: { sky: FrontPageView["sky"]; houses: readonly House[]; children: ReactNode }) {
  return (
    <div className={`harbour sky-${sky}`}>
      <div className="stars" aria-hidden="true" />
      <div className="orb" aria-hidden="true" />
      <svg className="far" viewBox="0 0 1440 220" preserveAspectRatio="none" aria-hidden="true" focusable="false">
        <path className="hill-2" d={HILLS.far} />
        <path className="hill-1" d={HILLS.near} />
      </svg>
      <div className="over">{children}</div>
      {houses.length ? (
        <nav className="town" aria-label="Departments on the harbour">
          <ul>
            {houses.map((house) => (
              <HouseLink key={house.name} house={house} />
            ))}
          </ul>
        </nav>
      ) : (
        <div className="town" />
      )}
      <div className="water" aria-hidden="true">
        <i className="glint" />
        <i className="glint two" />
        <div className="boat">
          <Boat />
        </div>
        <div className="boat small-boat">
          <Boat />
        </div>
      </div>
      <svg className="defs" width="0" height="0" aria-hidden="true" focusable="false">
        <filter id="ripple" x="-10%" width="120%">
          <feTurbulence type="fractalNoise" baseFrequency={RIPPLE.baseFrequency} numOctaves={RIPPLE.numOctaves} seed={RIPPLE.seed} />
          <feDisplacementMap in="SourceGraphic" scale={RIPPLE.scale} xChannelSelector="R" yChannelSelector="G" />
        </filter>
      </svg>
    </div>
  );
}
