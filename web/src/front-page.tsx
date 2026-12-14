// The owner page: what needs the owner, what was done in the last 24 hours,
// and the briefs to read, in that order (the shared screens, models/screens.ts),
// with the way to the More page at the foot. Every word comes from the
// Worker (models/front-page.ts); this only lays it out.
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SECTION_WORDS, type FrontPageView, type NeedsRow } from "../../worker/src/models/front-page.ts";
import { FRONT_PAGE, SettleContext } from "./actions.ts";
import { readFrontPage, type ActionError } from "./api.ts";
import { BriefReader } from "./brief.tsx";
import { DoneItem, InboxCard, ProposalsRow, QueueRow, RunCard } from "./cards.tsx";
import { LoadProblem, Masthead } from "./parts.tsx";
import { keepSettled, markSettled } from "./settled.ts";
import { HoldContext, useStayPut } from "./stay-put.ts";

export function FrontPage() {
  const page = useQuery<FrontPageView, ActionError>({ queryKey: FRONT_PAGE, queryFn: ({ signal }) => readFrontPage(signal) });
  const [settled, setSettled] = useState<ReadonlySet<string>>(() => new Set());
  const settle = useCallback((id: string, kept = true) => setSettled((before) => markSettled(before, id, kept)), []);
  const hold = useStayPut();

  // Opened with a link to one of its parts (a brief, say): go there once, when it is first drawn.
  const arrived = useRef(false);
  useEffect(() => {
    if (arrived.current || !page.data) return;
    arrived.current = true;
    const anchor = window.location.hash.slice(1);
    if (anchor) document.getElementById(anchor)?.scrollIntoView();
  }, [page.data]);

  if (page.isPending) return <p className="loading">Loading what your agents need from you…</p>;
  if (page.isError)
    return (
      <header className="top">
        <h1>The Mirror</h1>
        <p className="notice bad" role="alert">
          <strong>Problem:</strong> {page.error.message} {page.error.signedOut ? <a href="/login">Sign in</a> : null}
        </p>
      </header>
    );
  return (
    <HoldContext.Provider value={hold}>
      <SettleContext.Provider value={settle}>
        <Edition view={page.data} settled={settled} />
      </SettleContext.Provider>
    </HoldContext.Provider>
  );
}

/** The rows as last shown, with what the owner settled kept in its place after the data moves on. */
function useKept(rows: readonly NeedsRow[], settled: ReadonlySet<string>): readonly NeedsRow[] {
  const shown = useRef<readonly NeedsRow[]>([]);
  const kept = useMemo(() => keepSettled(shown.current, rows, settled), [rows, settled]);
  useEffect(() => {
    shown.current = kept;
  }, [kept]);
  return kept;
}

function NeedsItem({ row }: { row: NeedsRow }) {
  switch (row.kind) {
    case "run":
      // Keyed by the run (below), so a live read never rebuilds it mid-answer; RunCard follows the run's versions itself.
      return <RunCard card={row} />;
    case "item":
      return <InboxCard card={row.card} holdsUp={row.holdsUp} />;
    case "queue":
      return <QueueRow row={row} />;
    case "proposals":
      return <ProposalsRow row={row} />;
    default: {
      const _exhaustive: never = row;
      return _exhaustive;
    }
  }
}

const Problems = ({ problems }: { problems: readonly string[] }) => problems.map((message, i) => <LoadProblem key={i} message={message} />);

/** The owner page itself, from what the Worker sent. */
export function Edition({ view, settled }: { view: FrontPageView; settled: ReadonlySet<string> }) {
  const needs = useKept(view.needsYou.list, settled);
  const { needsYou, done, briefs } = SECTION_WORDS;
  return (
    <div className={`op sky-${view.masthead.sky}`}>
      <Masthead dateline={view.masthead.dateline} />
      <header className="op-lead">
        <span className={`kicker${view.needsYou.count || view.needsYou.problems.length ? "" : " quiet"}`}>
          {view.needsYou.count ? "Needs you" : view.needsYou.problems.length ? "Couldn't load all of it" : "All quiet"}
        </span>
        <h2 className="op-headline">{view.masthead.headline}</h2>
        <nav className="op-index" aria-label="On this page">
          <a href="#needs-you">
            {needsYou.title} <span>{view.needsYou.count}</span>
          </a>
          <a href="#done">
            Last 24 hours <span>{view.done.count}</span>
          </a>
          <a href="#briefs">
            {briefs.title} <span>{view.briefs.list.ok ? view.briefs.list.value.length : "–"}</span>
          </a>
          <a href="/more">More</a>
        </nav>
      </header>
      <div className="op-top">
        <section className="op-section op-needs" aria-labelledby="needs-you">
          <h2 id="needs-you">{needsYou.title}</h2>
          <p className="muted">{needsYou.dek}</p>
          <Problems problems={view.needsYou.problems} />
          {needs.length ? (
            <div className="op-needs-list">
              {needs.map((row) => (
                <NeedsItem key={row.id} row={row} />
              ))}
            </div>
          ) : view.needsYou.problems.length ? null : (
            <p className="op-empty">{needsYou.empty}</p>
          )}
          {view.needsYou.note ? <p className="muted small">{view.needsYou.note}</p> : null}
        </section>
        <section className="op-section op-done-section" aria-labelledby="done">
          <h2 id="done">
            {done.title}
            {view.done.count !== "0" ? <span className="muted"> ({view.done.count})</span> : null}
          </h2>
          <p className="muted">{done.dek}</p>
          <Problems problems={view.done.problems} />
          {view.done.list.length ? (
            <ul className="op-done-list">
              {view.done.list.map((row) => (
                <DoneItem key={row.id} row={row} />
              ))}
            </ul>
          ) : view.done.problems.length ? null : (
            <p className="op-empty">{done.empty}</p>
          )}
          <p className="small">
            <a href={view.done.more.href}>{view.done.more.label}</a>
          </p>
        </section>
      </div>
      <section className="op-section op-briefs" aria-labelledby="briefs">
        <h2 id="briefs">{briefs.title}</h2>
        <p className="muted">{briefs.dek}</p>
        {view.briefs.note ? <p className="muted small">{view.briefs.note}</p> : null}
        {!view.briefs.list.ok ? (
          <LoadProblem message={view.briefs.list.message} />
        ) : view.briefs.list.value.length ? (
          view.briefs.list.value.map((brief) => <BriefReader key={brief.id} brief={brief} />)
        ) : (
          <p className="op-empty">{briefs.empty}</p>
        )}
      </section>
      <footer className="op-more" aria-label="More">
        <h2>More</h2>
        <ul>
          {view.more.links.map((link) => (
            <li key={link.href} className={link.attention ? "attention" : undefined}>
              <a href={link.href}>{link.label}</a>
              {link.count ? <span className="tag attention">{link.count}</span> : null}
            </li>
          ))}
        </ul>
      </footer>
    </div>
  );
}
