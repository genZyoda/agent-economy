// A brief, written to be read: the greeting, a short lead set large, its
// charts and feeds, then its sections as one editorial column, the way Life
// Journey's reader sets them. Every number, line and link comes worked out
// from the Worker (models/brief-view.ts); this draws them as elements and
// SVG, never as HTML.
import type { BriefView } from "../../worker/src/models/front-page.ts";
import { CHART_BOX, type Visual } from "../../worker/src/models/brief-view.ts";
import { Reactions } from "./cards.tsx";
import { Markdown } from "./markdown.tsx";
import { Anchor } from "./parts.tsx";

type Chart = Extract<Visual, { kind: "chart" }>;
type Feed = Extract<Visual, { kind: "feed" }>;

const anchorOf = (briefId: string, key: string) => `brief-${briefId}-${key.replace(/[^A-Za-z0-9_-]/g, "-")}`;

function ChartCard({ chart, id }: { chart: Chart; id: string }) {
  const { width, height } = CHART_BOX;
  const single = chart.series.length === 1 ? chart.series[0] : undefined;
  return (
    <section className="op-visual op-chart" id={id} aria-labelledby={`${id}-h`}>
      <header>
        <span className="op-visual-kind">Chart</span>
        <h3 id={`${id}-h`}>{chart.title}</h3>
        {chart.caption ? <p className="op-visual-cap">{chart.caption}</p> : null}
      </header>
      <ul className="op-syms">
        {chart.series.map((s) => (
          <li key={s.symbol} className={`c-${s.color}`}>
            <span className="op-sym">{s.symbol}</span>
            {s.name ? <span className="op-sym-name">{s.name}</span> : null}
            <span className="op-sym-last">{s.last}</span>
            <span className={`op-sym-move ${s.tone}`}>{s.change}</span>
          </li>
        ))}
      </ul>
      <figure className="op-plot">
        <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label={`${chart.title}: ${chart.range}`}>
          {single ? (
            <defs>
              <linearGradient id={`${id}-fill`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" className={`stop-${single.color}`} />
                <stop offset="1" className="stop-clear" />
              </linearGradient>
            </defs>
          ) : null}
          {[0.25, 0.5, 0.75].map((f) => (
            <line key={f} x1="0" x2={width} y1={height * f} y2={height * f} className="op-grid" />
          ))}
          {single ? (
            <polygon points={`0,${height} ${single.points} ${width},${height}`} fill={`url(#${id}-fill)`} className="op-area" />
          ) : null}
          {chart.series.map((s) => (
            <polyline key={s.symbol} points={s.points} className={`op-line ln-${s.color}`} vectorEffect="non-scaling-stroke" />
          ))}
        </svg>
        <span className="op-axis hi">{chart.high}</span>
        <span className="op-axis lo">{chart.low}</span>
        <figcaption>
          <span>{chart.range}</span>
          {chart.percent ? <span>Change from the first day shown</span> : null}
          {chart.sources ? <span>Source: {chart.sources}</span> : null}
        </figcaption>
      </figure>
    </section>
  );
}

function FeedCard({ feed, id }: { feed: Feed; id: string }) {
  return (
    <section className="op-visual op-feed" id={id} aria-labelledby={`${id}-h`}>
      <header>
        <span className="op-visual-kind">To read and watch</span>
        <h3 id={`${id}-h`}>{feed.title}</h3>
        {feed.caption ? <p className="op-visual-cap">{feed.caption}</p> : null}
      </header>
      <ol className="op-feed-list">
        {feed.items.map((it) => (
          <li key={it.key} className={`tone-${it.tone}`}>
            <span className="op-initial" aria-hidden="true">
              {it.kind.slice(0, 1)}
            </span>
            <div>
              <p className="op-feed-meta">
                <span className="op-feed-kind">{it.kind}</span>
                <span>{it.source}</span>
                {it.meta ? <span>{it.meta}</span> : null}
                <span className="op-topic">{it.topic}</span>
              </p>
              <h4>
                {it.href ? (
                  <a href={it.href} rel="noreferrer noopener">
                    {it.title}
                  </a>
                ) : (
                  it.title
                )}
              </h4>
              <p className="op-why">{it.why}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** One brief, whole: greeting, lead, visuals, sections, items, and the owner's reactions. */
export function BriefReader({ brief }: { brief: BriefView }) {
  const jumps = [
    ...brief.visuals.map((v) => ({ id: anchorOf(brief.id, v.key), label: v.title, visual: true })),
    ...brief.sections.map((s) => ({ id: anchorOf(brief.id, s.key), label: s.heading, visual: false })),
  ];
  return (
    <article className={`op-brief${brief.slot ? ` ${brief.slot}` : ""}`} id={`brief-${brief.id}`} aria-labelledby={`brief-${brief.id}-h`}>
      <header className="op-brief-head">
        <span className="kicker">{brief.kicker}</span>
        {brief.greeting ? <p className="op-greeting">{brief.greeting}</p> : null}
        <h3 id={`brief-${brief.id}-h`} className={brief.greeting ? "op-brief-title" : "op-greeting"}>
          {brief.title}
        </h3>
        <p className="op-brief-meta">
          <span>{brief.when}</span>
          <span>{brief.minutes}</span>
          {brief.thread ? <Anchor link={brief.thread} /> : null}
        </p>
        {jumps.length > 1 ? (
          <nav className="op-jumps" aria-label={`In ${brief.title}`}>
            {jumps.map((jump) => (
              <a key={jump.id} href={`#${jump.id}`} className={jump.visual ? "visual" : undefined}>
                {jump.label}
              </a>
            ))}
          </nav>
        ) : null}
      </header>
      <Markdown blocks={brief.lead} className="op-lead-text" />
      {brief.visuals.length ? (
        <div className="op-visuals">
          {brief.visuals.map((v) =>
            v.kind === "chart" ? (
              <ChartCard key={v.key} chart={v} id={anchorOf(brief.id, v.key)} />
            ) : (
              <FeedCard key={v.key} feed={v} id={anchorOf(brief.id, v.key)} />
            ),
          )}
        </div>
      ) : null}
      {brief.sections.map((section) => (
        <section key={section.key} className="op-bs" id={anchorOf(brief.id, section.key)} aria-label={section.heading}>
          <h4 className="op-bs-h">{section.heading}</h4>
          <Markdown blocks={section.body} className="op-reading" />
        </section>
      ))}
      {brief.items.length ? (
        <section className="op-bs" aria-label="Items">
          <h4 className="op-bs-h">Tell your agents what you want more of</h4>
          <ul className="plain items">
            {brief.items.map((item) => (
              <li key={item.key}>
                <strong>
                  {item.href ? (
                    <a href={item.href} rel="noreferrer noopener">
                      {item.title}
                    </a>
                  ) : (
                    item.title
                  )}
                </strong>
                {item.source ? <span className="meta-line"> · {item.source}</span> : null}
                <Markdown blocks={item.summary} className="small" />
                <Reactions briefId={brief.id} itemKey={item.key} about={item.title} reactions={["more", "less"]} stored={item.chosen} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <footer className="whole">
        <span className="label">The whole brief</span>
        <Reactions
          briefId={brief.id}
          itemKey={null}
          about={brief.title}
          reactions={["more", "less", "saved", "skipped"]}
          stored={brief.chosen}
        />
      </footer>
    </article>
  );
}
