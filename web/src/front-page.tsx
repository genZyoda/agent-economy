// The front page: the harbour with the date and what needs the owner over the
// sky, the way around, today's briefs, the questions runs are waiting on, the
// inbox, what changed in memory, then the departments, this week's runs and
// health as columns, the memory log, exchanges and connections. Every word
// comes from the Worker (models/front-page.ts); this only lays it out.
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { logFilter } from "../../worker/src/models/approval.ts";
import { PICTURE_KEY, type FrontPageView } from "../../worker/src/models/front-page.ts";
import { FRONT_PAGE, SettleContext } from "./actions.ts";
import { readFrontPage, type ActionError } from "./api.ts";
import { BriefCard, ChangeCard, ConnectionCard, InboxCard, RunCard } from "./cards.tsx";
import { Harbour } from "./harbour.tsx";
import { Markdown } from "./markdown.tsx";
import { Anchor, LoadProblem, Section, TextBlock } from "./parts.tsx";
import { keepSettled } from "./settled.ts";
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

export function FrontPage() {
  const search = useSearch({ from: "/" });
  const log = logFilter(search.log);
  const page = useQuery<FrontPageView, ActionError>({
    queryKey: [...FRONT_PAGE, log ?? ""],
    queryFn: ({ signal }) => readFrontPage(log, signal),
    placeholderData: keepPreviousData,
  });
  const navigate = useNavigate({ from: "/" });
  const chooseLog = useCallback(
    (value: string) => void navigate({ search: { log: logFilter(value) }, replace: true, resetScroll: false, hashScrollIntoView: false }),
    [navigate],
  );
  const [settled, setSettled] = useState<ReadonlySet<string>>(() => new Set());
  const settle = useCallback((id: string) => setSettled((before) => new Set(before).add(id)), []);
  const hold = useStayPut();

  // Opened with a link to one of its sections (from the history page, say): go there once, when it is first drawn.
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
        <Edition view={page.data} settled={settled} chooseLog={chooseLog} logChosen={log ?? ""} logLoading={page.isPlaceholderData} />
      </SettleContext.Provider>
    </HoldContext.Provider>
  );
}

/** The page itself, from what the Worker sent. `chooseLog` filters the memory log. */
export function Edition({
  view,
  settled,
  chooseLog,
  logChosen,
  logLoading = false,
}: {
  view: FrontPageView;
  settled: ReadonlySet<string>;
  chooseLog: (op: string) => void;
  /** The memory-log filter the owner chose, ahead of the data for it; left out, the one the data was read with. */
  logChosen?: string;
  /** True while the entries for a newly chosen filter load: the old ones are shown faded. */
  logLoading?: boolean;
}) {
  const runs = useKept(view.runs, settled);
  const inbox = useKept(view.inbox.list, settled);
  const connections = useKept(view.connections, settled);
  return (
    <>
      <Harbour sky={view.sky} houses={view.houses}>
        <header className="masthead">
          <h1 className="nameplate">The Mirror</h1>
          <div className="ears">
            <span className="dateline">{view.dateline}</span>
            <form method="post" action="/logout">
              <button type="submit">Sign out</button>
            </form>
          </div>
        </header>
        <article className="lead" aria-labelledby="lead">
          <span className={`kicker${view.lead.quiet ? " quiet" : ""}`}>{view.lead.kicker}</span>
          <h2 id="lead" className="headline">
            {view.lead.headline}
          </h2>
          {view.lead.dek ? <p className="dek">{view.lead.dek}</p> : null}
          {view.lead.jumps.length ? (
            <p className="jump">
              {view.lead.jumps.map((jump) => (
                <a key={jump.href} href={jump.href}>
                  {jump.label}
                </a>
              ))}
            </p>
          ) : null}
        </article>
      </Harbour>
      <nav className="index" aria-label="On this page">
        <ol>
          {view.index.map((row) => (
            <li key={row.anchor}>
              <a href={`#${row.anchor}`}>{row.label}</a>
              <span className="muted">{row.count}</span>
            </li>
          ))}
        </ol>
      </nav>
      {view.briefs.shown ? (
        <section className="briefs" aria-labelledby="briefs">
          <h2 id="briefs">Today's briefs</h2>
          {view.briefs.note ? <p className="muted small">{view.briefs.note}</p> : null}
          {view.briefs.list.ok ? (
            view.briefs.list.value.map((brief) => <BriefCard key={brief.id} card={brief} />)
          ) : (
            <LoadProblem message={view.briefs.list.message} />
          )}
        </section>
      ) : null}
      <Section
        id="needs-you"
        title="Needs you"
        description="Agent runs that stopped to ask you something."
        loaded={runs}
        count={view.runs.ok ? String(view.runs.value.length) : ""}
        empty="Nothing is waiting on you. When an agent needs a decision, its question shows up here."
      >
        {(items) =>
          // Keyed by version too: a department that asks again (a new question on the same run) gets a fresh card to answer.
          items.map((run) => <RunCard key={`${run.id}:${run.updatedAt}`} card={run} />)
        }
      </Section>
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
      {view.changes ? <MemoryChanges changes={view.changes} /> : null}
      <div className="columns">
        <Section
          id="departments"
          title="Departments"
          description="Your company. Open one for its runs, memory and exchanges."
          loaded={view.departments}
          empty="No departments yet. Setup seeds the starter ones; agents propose new ones to your inbox."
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
          title="This week"
          description="What your departments worked on in the last 7 days."
          loaded={view.week.list}
          empty="No runs this week. Departments file one when they start a job."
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
        <Health health={view.health} />
        {view.spend ? <Spend spend={view.spend} /> : null}
      </div>
      <MemoryLog log={view.log} choose={chooseLog} chosen={logChosen ?? view.log.op ?? ""} loading={logLoading} />
      <Section
        id="exchanges"
        title="Exchanges"
        description="Questions departments asked each other, and the answers, newest first."
        loaded={view.exchanges}
        empty="No exchanges yet. When a department asks another with ask_department, the thread shows here."
      >
        {(items) =>
          items.map((x) => (
            <article key={x.id} aria-labelledby={`exchange-${x.id}`}>
              <div className="tags">
                <span className={`tag ${x.answered ? "done" : "attention"}`}>{x.answered ? "Answered" : "Waiting for an answer"}</span>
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
        title="Connections"
        description="Your machines' kit tokens and the connectors you approved. Revoking stops it at once; a machine reconnects with npm run setup -- --join, a connector by connecting again."
        loaded={connections}
        count={view.connections.ok ? String(view.connections.value.length) : ""}
        empty="Nothing is connected. Setup connects this machine; claude.ai and ChatGPT connect through your MCP address."
      >
        {(items) => items.map((c) => <ConnectionCard key={c.id} card={c} />)}
      </Section>
      <footer className="colophon">
        On the harbour, a lit window is a run this week and a lantern is a question for you. Served by your own back office: every button
        shows its result where you clicked it.
      </footer>
    </>
  );
}

function MemoryChanges({ changes }: { changes: NonNullable<FrontPageView["changes"]> }) {
  return (
    <section aria-labelledby="memory-changes">
      <h2 id="memory-changes">What changed in memory{changes.count ? <span className="muted"> ({changes.count})</span> : null}</h2>
      <p className="muted">{changes.intro}</p>
      {!changes.list.ok ? (
        <LoadProblem message={changes.list.message} />
      ) : changes.list.value.length ? (
        <>
          <div className="changes">
            {changes.list.value.map((change) => (
              <ChangeCard key={change.id} card={change} />
            ))}
          </div>
          <p className="muted small look">{PICTURE_KEY}</p>
        </>
      ) : (
        <p className="muted">Nothing changed in memory in the last day.</p>
      )}
      <p className="jump look">
        <a href="/history?days=7">{changes.more}</a> <a href="/history#memory-mode">Choose if changes wait for you</a>
      </p>
    </section>
  );
}

function Health({ health }: { health: FrontPageView["health"] }) {
  if (!health.ok)
    return (
      <section aria-labelledby="health">
        <h2 id="health">Health</h2>
        <LoadProblem message={`Couldn't load the numbers. ${health.message}`} />
      </section>
    );
  const { flagged, onSchedule, stats } = health.value;
  return (
    <section aria-labelledby="health">
      <h2 id="health">Health</h2>
      <p className="muted">The last 7 days.</p>
      {flagged.length ? (
        <ul className="plain small" aria-label="Departments off schedule">
          {flagged.map((h) => (
            <li key={h.name}>
              <span className={`tag${h.overdue ? " attention" : ""}`}>{h.overdue ? "Overdue" : "Not run yet"}</span>{" "}
              <strong>{h.name}</strong> <span className="muted small">{h.when}</span>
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
function Spend({ spend }: { spend: NonNullable<FrontPageView["spend"]> }) {
  if (!spend.ok)
    return (
      <section aria-labelledby="spend">
        <h2 id="spend">Spend</h2>
        <p className="notice bad" role="alert">
          <strong>Problem:</strong> {spend.message} <a href="/spend">Open the spend page</a>
        </p>
      </section>
    );
  const s = spend.value;
  return (
    <section aria-labelledby="spend">
      <h2 id="spend">Spend</h2>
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
  choose,
  chosen,
  loading,
}: {
  log: FrontPageView["log"];
  choose: (op: string) => void;
  chosen: string;
  loading: boolean;
}) {
  return (
    <Section
      className={loading ? "loading-list" : undefined}
      id="memory-log"
      title="Memory log"
      description="What memory did lately: loaded at session start, recalled, written, proposed, decided, archived, or reported missing. Newest first."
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
