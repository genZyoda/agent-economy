// The More page at /more: everything the owner page moved off its front,
// one click away. Proposals still waiting for a yes or no, the memory
// setting, the departments, this week's runs and health, spend, the memory
// log, exchanges and connections. Every word comes from the Worker
// (models/more-page.ts); this only lays it out.
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { logFilter } from "../../worker/src/models/approval.ts";
import type { MorePageView } from "../../worker/src/models/more-page.ts";
import { MORE_PAGE, SettleContext } from "./actions.ts";
import { readMorePage, type ActionError } from "./api.ts";
import { ConnectionCard, InboxCard } from "./cards.tsx";
import { Markdown } from "./markdown.tsx";
import { Anchor, LoadProblem, Masthead, Section, TextBlock } from "./parts.tsx";
import { keepSettled, markSettled } from "./settled.ts";
import { HoldContext, useStayPut } from "./stay-put.ts";

type Loaded<T> = { ok: true; value: readonly T[] } | { ok: false; message: string };

/** A list as it was last shown, with what the owner settled kept in its place after the data moves on. */
function useKept<T extends { id: string }>(list: Loaded<T>, settled: ReadonlySet<string>): Loaded<T> {
  const shown = useRef<readonly T[]>([]);
  const kept = useMemo<Loaded<T>>(
    () => (list.ok ? { ok: true, value: keepSettled(shown.current, list.value, settled) } : list),
    [list, settled],
  );
  useEffect(() => {
    if (kept.ok) shown.current = kept.value;
  }, [kept]);
  return kept;
}

export function MorePage() {
  const search = useSearch({ from: "/more" });
  const log = logFilter(search.log);
  const page = useQuery<MorePageView, ActionError>({
    queryKey: [...MORE_PAGE, log ?? ""],
    queryFn: ({ signal }) => readMorePage(log, signal),
    placeholderData: keepPreviousData,
  });
  const navigate = useNavigate({ from: "/more" });
  const chooseLog = useCallback(
    (value: string) => void navigate({ search: { log: logFilter(value) }, replace: true, resetScroll: false, hashScrollIntoView: false }),
    [navigate],
  );
  const [settled, setSettled] = useState<ReadonlySet<string>>(() => new Set());
  const settle = useCallback((id: string, kept = true) => setSettled((before) => markSettled(before, id, kept)), []);
  const hold = useStayPut();

  // Opened with a link to one of its sections (from the owner page, say): go there once, when it is first drawn.
  const arrived = useRef(false);
  useEffect(() => {
    if (arrived.current || !page.data) return;
    arrived.current = true;
    const anchor = window.location.hash.slice(1);
    if (anchor) document.getElementById(anchor)?.scrollIntoView();
  }, [page.data]);

  if (page.isPending) return <p className="loading">Loading…</p>;
  if (page.isError)
    return (
      <header className="top">
        <h1>More</h1>
        <p className="notice bad" role="alert">
          <strong>Problem:</strong> {page.error.message} {page.error.signedOut ? <a href="/login">Sign in</a> : null}
        </p>
      </header>
    );
  return (
    <HoldContext.Provider value={hold}>
      <SettleContext.Provider value={settle}>
        <MoreEdition view={page.data} settled={settled} chooseLog={chooseLog} logChosen={log ?? ""} logLoading={page.isPlaceholderData} />
      </SettleContext.Provider>
    </HoldContext.Provider>
  );
}

/** The More page itself, from what the Worker sent. `chooseLog` filters the memory log. */
export function MoreEdition({
  view,
  settled,
  chooseLog,
  logChosen,
  logLoading = false,
}: {
  view: MorePageView;
  settled: ReadonlySet<string>;
  chooseLog: (op: string) => void;
  /** The memory-log filter the owner chose, ahead of the data for it; left out, the one the data was read with. */
  logChosen?: string;
  /** True while the entries for a newly chosen filter load: the old ones are shown faded. */
  logLoading?: boolean;
}) {
  const inbox = useKept(view.inbox.list, settled);
  const connections = useKept(view.connections, settled);
  return (
    // The same column as the owner page, so the heading lines up with the sections under it.
    <div className="op op-page-more">
      <Masthead back />
      <header className="op-lead">
        <span className="kicker quiet">More</span>
        <h2 className="op-headline">Everything else your back office keeps</h2>
      </header>
      <Section
        id="inbox"
        title="Inbox"
        description={view.inbox.description}
        loaded={inbox}
        count={view.inbox.list.ok ? String(view.inbox.list.value.length) : ""}
        empty={view.inbox.empty}
        lead={
          view.inbox.warning ? (
            <p className="notice warn">
              <strong>Note:</strong> {view.inbox.warning}
            </p>
          ) : null
        }
      >
        {(items) => items.map((item) => <InboxCard key={item.id} card={item} />)}
      </Section>
      <section aria-labelledby="memory-setting">
        <h2 id="memory-setting">{view.sections.memory.title}</h2>
        <p className="muted">{view.memory.words}</p>
        <p className="jump look">
          <Anchor link={view.memory.link} /> <a href="/history?days=7">The memory history</a>
        </p>
      </section>
      <div className="columns">
        <Section
          id="departments"
          title={view.sections.departments.title}
          description={view.sections.departments.description}
          loaded={view.departments}
          empty={view.sections.departments.empty}
        >
          {(items) => (
            <ul className="plain roster">
              {items.map((d) => (
                <li key={d.name} className={`hue-${d.hue}`}>
                  <h3>
                    <a href={`/departments/${encodeURIComponent(d.name)}`}>{d.name}</a>
                  </h3>
                  <Markdown blocks={d.description} className="small muted" />
                  <p className="meta-line">
                    {d.status ? (
                      <span className={`tag${d.status.tone === "running" ? "" : ` ${d.status.tone}`}`}>{d.status.words}</span>
                    ) : null}
                    {d.status ? " " : null}
                    {d.latest}
                  </p>
                  <details className="more">
                    <summary>How it runs</summary>
                    <div className="tags muted small">
                      {d.facts.map((f, i) => (
                        <span key={i}>{f}</span>
                      ))}
                    </div>
                  </details>
                </li>
              ))}
            </ul>
          )}
        </Section>
        <Section
          id="this-week"
          title={view.sections.week.title}
          description={view.sections.week.description}
          loaded={view.week.list}
          empty={view.sections.week.empty}
        >
          {(items) => (
            <>
              <ul className="plain small log">
                {items.map((run) => (
                  <li key={run.id} className={`hue-${run.hue}`}>
                    <span className={`tag${run.status.tone === "running" ? "" : ` ${run.status.tone}`}`}>{run.status.words}</span>{" "}
                    <a href={`/departments/${encodeURIComponent(run.agent)}`}>{run.agent}</a> · {run.job}
                    <div className="meta-line">
                      {run.when}
                      {run.thread ? (
                        <>
                          {" · "}
                          <Anchor link={run.thread} />
                        </>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
              {view.week.more ? <p className="muted small">{view.week.more}</p> : null}
            </>
          )}
        </Section>
        <Health health={view.health} words={view.sections.health} />
        {view.spend ? <Spend spend={view.spend} words={view.sections.spend} /> : null}
      </div>
      <MemoryLog log={view.log} words={view.sections.log} choose={chooseLog} chosen={logChosen ?? view.log.op ?? ""} loading={logLoading} />
      <Section
        id="exchanges"
        title={view.sections.exchanges.title}
        description={view.sections.exchanges.description}
        loaded={view.exchanges}
        empty={view.sections.exchanges.empty}
      >
        {(items) =>
          items.map((x) => (
            <article key={x.id} aria-labelledby={`exchange-${x.id}`}>
              <div className="tags">
                <span className={`tag ${x.answered ? "done" : "attention"}`}>{x.state}</span>
                <h3 id={`exchange-${x.id}`}>{x.title}</h3>
                <span className="muted small">{x.when}</span>
              </div>
              <TextBlock label="Question" md={x.question} />
              {x.answered ? <TextBlock label={x.answerLabel} md={x.answer} /> : null}
              {x.thread ? (
                <p className="small">
                  <Anchor link={x.thread} />
                </p>
              ) : null}
            </article>
          ))
        }
      </Section>
      <Section
        id="connections"
        title={view.sections.connections.title}
        description={view.sections.connections.description}
        loaded={connections}
        count={view.connections.ok ? String(view.connections.value.length) : ""}
        empty={view.sections.connections.empty}
      >
        {(items) => items.map((c) => <ConnectionCard key={c.id} card={c} />)}
      </Section>
      <footer className="colophon">Served by your own back office: every button shows its result where you clicked it.</footer>
    </div>
  );
}

type SectionWords = MorePageView["sections"]["health"];

function Health({ health, words }: { health: MorePageView["health"]; words: SectionWords }) {
  if (!health.ok)
    return (
      <section aria-labelledby="health">
        <h2 id="health">{words.title}</h2>
        <LoadProblem message={`Couldn't load the numbers. ${health.message}`} />
      </section>
    );
  const { flagged, onSchedule, stats } = health.value;
  return (
    <section aria-labelledby="health">
      <h2 id="health">{words.title}</h2>
      <p className="muted">{words.description}</p>
      {flagged.length ? (
        <ul className="plain small" aria-label="Departments off schedule">
          {flagged.map((h) => (
            <li key={h.name}>
              <span className={`tag${h.overdue ? " attention" : ""}`}>{h.label}</span> <strong>{h.name}</strong>{" "}
              <span className="muted small">{h.when}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="small">
          <span className="tag done">On schedule</span> {onSchedule}
        </p>
      )}
      <dl className="stats">
        {stats.map((s) => (
          <div key={s.name}>
            <dt>{s.name}</dt>
            <dd>{s.value}</dd>
            <dd className="hint">{s.hint}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** This month's spend so far: out of pocket and covered by plans, with the way to the spend page. */
function Spend({ spend, words }: { spend: NonNullable<MorePageView["spend"]>; words: SectionWords }) {
  if (!spend.ok)
    return (
      <section aria-labelledby="spend">
        <h2 id="spend">{words.title}</h2>
        <p className="notice bad" role="alert">
          <strong>Problem:</strong> {spend.message} <a href="/spend">Open the spend page</a>
        </p>
      </section>
    );
  const s = spend.value;
  return (
    <section aria-labelledby="spend">
      <h2 id="spend">{words.title}</h2>
      <p className="muted">{s.month}</p>
      <dl className="stats">
        {s.stats.map((stat) => (
          <div key={stat.name}>
            <dt>{stat.name}</dt>
            <dd>{stat.value}</dd>
            <dd className="hint">{stat.hint}</dd>
          </div>
        ))}
      </dl>
      {s.cloudflare ? (
        <p className="small muted">
          {s.cloudflare} <a href="/spend">Check the spend page</a>
        </p>
      ) : null}
      {s.missing ? (
        <p className="small">
          <span className="tag attention">Missing</span> {s.missing}
        </p>
      ) : null}
      {s.dek ? <p className="muted small">{s.dek}</p> : null}
      <p>
        <a href="/spend">See where it goes →</a>
      </p>
    </section>
  );
}

/** The memory log, filtered in place: choosing a kind reloads only the data, in the background, and keeps the reader where they are. */
function MemoryLog({
  log,
  words,
  choose,
  chosen,
  loading,
}: {
  log: MorePageView["log"];
  words: SectionWords;
  choose: (op: string) => void;
  chosen: string;
  loading: boolean;
}) {
  return (
    <Section
      className={loading ? "loading-list" : undefined}
      id="memory-log"
      title={words.title}
      description={words.description}
      loaded={log.list}
      count=""
      empty={log.empty}
      lead={
        <form className="actions" onSubmit={(event) => event.preventDefault()}>
          <label className="field">
            Show
            <select name="log" value={chosen} aria-busy={loading} onChange={(event) => choose(event.target.value)}>
              {log.options.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        </form>
      }
    >
      {(entries) => (
        <ul className="plain">
          {entries.map((entry) => (
            <li key={entry.id}>
              <span className={`tag${entry.attention ? " attention" : ""}`}>{entry.label}</span>{" "}
              <span className="muted small">{entry.when}</span>
              <div className="small pre">{entry.line}</div>
              <Markdown blocks={entry.reason} className="muted small" />
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
