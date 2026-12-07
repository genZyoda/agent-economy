// The header of the front page: each department is a house on the quay, lit
// by its week, with a lantern when it asks the owner something. The same shapes the server-rendered pages draw
// (worker/src/views/harbour-shape.ts). Decoration: the links and words carry the meaning.
import type { ReactNode } from "react";
import type { FrontPageView } from "../../worker/src/models/front-page.ts";
import { houseShape, LIGHTHOUSE_PARTS } from "../../worker/src/views/harbour-shape.ts";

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
    </li>
  );
}

/** The page's header: the masthead and the lead, then each department's house on the quay. */
export function Harbour({ sky, houses, children }: { sky: FrontPageView["sky"]; houses: readonly House[]; children: ReactNode }) {
  return (
    <div className={`harbour sky-${sky}`}>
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
    </div>
  );
}
