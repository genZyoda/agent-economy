// The rows and cards the owner acts on. The button the owner clicks carries
// the result: a spinner while it saves, then what it did ("Answer sent ✓"),
// or that it didn't save and clicking it again tries again. The card then
// fades in place: nothing on it changes height, so nothing on the page moves.
import { useContext, useEffect, useState } from "react";
import { choose, type Chosen, isChosen, reactionButtonWords } from "../../worker/src/models/approval.ts";
import {
  ANSWERED_WORDS,
  BUTTON_WORDS,
  buttonState,
  DECIDED_WORDS,
  REACTED_WORDS,
  REVOKED_WORDS,
  DEPARTMENT_UNDONE_WORDS,
  UNDONE_WORDS,
  type DoneRow,
  type NeedsRow,
} from "../../worker/src/models/front-page.ts";
import type { MorePageView } from "../../worker/src/models/more-page.ts";
import type { Reaction } from "../../worker/src/models/mirror.ts";
import { SettleContext, useAction } from "./actions.ts";
import { actions } from "./api.ts";
import { Inlines, Markdown } from "./markdown.tsx";
import { ActionButton, Anchor, Blocks, Details, Failure, RowList, Said } from "./parts.tsx";

/** The items of a part of the page that loaded. */
type Items<T> = Extract<T, { ok: true; value: unknown }>["value"];
type InboxCardData = Items<MorePageView["inbox"]["list"]>[number];
type ConnectionData = Items<MorePageView["connections"]>[number];
type RunRow = Extract<NeedsRow, { kind: "run" }>;
type QueueRowData = Extract<NeedsRow, { kind: "queue" }>;
type ProposalsRowData = Extract<NeedsRow, { kind: "proposals" }>;

/** The line every row under "Needs you" carries: what it holds up. */
const HoldsUp = ({ words }: { words: string | undefined }) =>
  words ? (
    <p className="op-blocks">
      <span className="label">Holds up</span> {words}
    </p>
  ) : null;

export function InboxCard({ card, holdsUp }: { card: InboxCardData; holdsUp?: string }) {
  const [note, setNote] = useState("");
  const decide = useAction(actions.decideInbox, { settles: card.id, anchor: `inbox-${card.id}` });
  const choice = decide.variables?.decision;
  const decided = decide.isSuccess && choice ? choice : null;
  const state = (which: "approve" | "reject") => buttonState(decide, choice === which);
  const send = (decision: "approve" | "reject") => decide.mutate({ id: card.id, decision, note });
  return (
    <article className={`card${holdsUp ? " asks" : ""}${decided ? ` settled ${decided}d` : ""}`} aria-labelledby={`inbox-${card.id}`}>
      <div className="card-head">
        <span className="kicker">{card.kind}</span>
        <span className="meta-line">{card.when}</span>
      </div>
      <h3 id={`inbox-${card.id}`}>
        {card.headline}
        {card.subject ? <span className="subject">“{card.subject}”</span> : null}
      </h3>
      <div className="body">
        <HoldsUp words={holdsUp} />
        <Blocks blocks={card.blocks} />
        <p className="meta-line">
          {card.source}
          {card.thread ? (
            <>
              {" · "}
              <Anchor link={card.thread} />
            </>
          ) : null}
        </p>
        {card.reason.length ? (
          <div className="why small muted">
            <span className="label">Why</span>
            <Markdown blocks={card.reason} />
          </div>
        ) : null}
      </div>
      <form className="decide" onSubmit={(event) => event.preventDefault()}>
        <details>
          <summary>{decided && note.trim() ? "Your note" : "Add a note"}</summary>
          <label className="field">
            Note for the agents (optional)
            <textarea
              name="note"
              rows={2}
              maxLength={1000}
              value={note}
              readOnly={decide.isPending || decided !== null}
              onChange={(event) => setNote(event.target.value)}
            />
          </label>
        </details>
        <div className="actions">
          <ActionButton
            className="approve"
            words={BUTTON_WORDS.approve}
            state={state("approve")}
            about={`: ${card.headline}`}
            onClick={() => send("approve")}
          />
          <ActionButton
            className="reject"
            words={BUTTON_WORDS.reject}
            state={state("reject")}
            about={`: ${card.headline}`}
            onClick={() => send("reject")}
          />
        </div>
        <Said words={decided ? DECIDED_WORDS[decided] : null} />
      </form>
      {decide.isError ? <Failure error={decide.error} reset={decide.reset} /> : null}
      <Details rows={card.details} />
    </article>
  );
}

/** A run stopped on the owner: its question, what it holds up, and the answer box, answered in place. */
export function RunCard({ card }: { card: RunRow }) {
  const [answer, setAnswer] = useState("");
  const send = useAction(actions.answerRun, { settles: card.id, anchor: `run-${card.id}` });
  const sent = send.isSuccess;
  // The version of the run the owner is answering. The page reads itself again as agents write, so the card stays
  // (keyed by the run) and follows the run: the same question (a link added, say) is taken as is; a new question
  // starts the card over unless the owner is typing, whose answer is then sent against what they saw, and the back
  // office says the question changed instead of the words being lost.
  const question = questionKey(card);
  const [base, setBase] = useState({ updatedAt: card.updatedAt, question });
  // The back office refused the last send (the run had changed): the owner has seen that, so the card takes the run
  // as it is now and keeps their words.
  // Used up once the card has taken that version: a later new question while they type is kept against what they saw.
  const [refused, setRefused] = useState(false);
  const settle = useContext(SettleContext);
  useEffect(() => {
    const next = followRun(base, { updatedAt: card.updatedAt, question }, { typing: !!answer.trim(), sent, refused });
    if (next === "keep") return;
    setBase(next.base);
    setRefused(false);
    if (!next.startOver) return;
    // Asked anew after an answer: a live question again, not one kept on the page once it leaves the data.
    if (sent) settle(card.id, false);
    setAnswer("");
    send.reset();
  }, [card.updatedAt, card.id, question, base, answer, sent, refused, send, settle]);
  return (
    <article className={`card asks hue-${card.hue}${card.long ? " long" : ""}${sent ? " settled" : ""}`} aria-labelledby={`run-${card.id}`}>
      <div className="card-head">
        <span className="kicker">The {card.agent} department asks</span>
        <span className="meta-line">{card.when}</span>
      </div>
      <h3 id={`run-${card.id}`}>{card.ask.length ? <Inlines nodes={card.ask} /> : "A question for you"}</h3>
      <div className="body">
        <Markdown blocks={card.askMore} className="ask-more" />
        <HoldsUp words={card.holdsUp} />
        <Markdown blocks={card.summary} className="muted" />
        {card.thread ? (
          <p className="small sans">
            <Anchor link={card.thread} />
          </p>
        ) : null}
      </div>
      <form
        className="decide"
        onSubmit={(event) => {
          event.preventDefault();
          if (send.isPending || sent) return;
          if (!answer.trim()) return;
          setRefused(false);
          send.mutate(
            { id: card.id, decision: answer, expectedUpdatedAt: base.updatedAt },
            { onError: (error) => setRefused(!!error.refresh) },
          );
        }}
      >
        <label className="field">
          {sent ? "You answered" : "Your answer"}
          <textarea
            name="decision"
            rows={3}
            maxLength={2000}
            required
            value={answer}
            readOnly={send.isPending || sent}
            onChange={(event) => setAnswer(event.target.value)}
          />
        </label>
        <div className="actions">
          <ActionButton
            className="approve"
            submit
            words={BUTTON_WORDS.answer}
            state={buttonState(send, true)}
            about={` to ${card.agent}`}
          />
        </div>
        <Said words={sent ? ANSWERED_WORDS : null} />
      </form>
      {send.isError ? <Failure error={send.error} reset={send.reset} /> : null}
      <Details rows={card.details} />
    </article>
  );
}

/** A line of the agents' queue brief: a pull request ready to merge, a money or publishing question. It opens where it lives. */
export function QueueRow({ row }: { row: QueueRowData }) {
  return (
    <article className="op-row asks" aria-labelledby={`q-${row.id}`}>
      <div className="op-row-head">
        {row.app ? <span className="op-app">{row.app}</span> : null}
        <span className="tag attention">{row.need || row.tier}</span>
        {row.count ? <span className="tag">{row.count}</span> : null}
        <span className="meta-line">{row.when}</span>
      </div>
      <h3 id={`q-${row.id}`}>
        {row.href ? (
          <a href={row.href} rel="noreferrer noopener">
            {row.title}
          </a>
        ) : (
          row.title
        )}
      </h3>
      <HoldsUp words={row.holdsUp} />
    </article>
  );
}

/** The way to proposals still waiting on the More page. */
export function ProposalsRow({ row }: { row: ProposalsRowData }) {
  return (
    <article className="op-row" aria-labelledby={`p-${row.id}`}>
      <h3 id={`p-${row.id}`}>
        <a href={row.href}>{row.title}</a>
      </h3>
      <HoldsUp words={row.holdsUp} />
    </article>
  );
}

/** Undo for one memory or department change, with its effect said first. */
function UndoChange({ row }: { row: Extract<DoneRow, { kind: "change" | "department" }> }) {
  const undo = useAction(row.kind === "department" ? actions.undoDefinition : actions.undoChange, {
    settles: null,
    anchor: `done-${row.id}`,
  });
  if (row.undone && !undo.isSuccess) return <p className="muted small">{row.undone}</p>;
  return (
    <div>
      <p className="muted small">{row.undoEffect}</p>
      <ActionButton
        words={BUTTON_WORDS.undo}
        state={buttonState(undo, true)}
        about={`: ${row.snippet}`}
        onClick={() => undo.mutate({ id: row.id })}
      />
      <Said words={undo.isSuccess ? (row.kind === "department" ? DEPARTMENT_UNDONE_WORDS : UNDONE_WORDS) : null} />
      {undo.isError ? <Failure error={undo.error} reset={undo.reset} /> : null}
    </div>
  );
}

/** One line of what was done, opening to the rest; its label and any words on the line come from the model. */
export function DoneItem({ row }: { row: DoneRow }) {
  const kicker = row.label;
  const words = row.said;
  const loud = (row.kind === "change" && row.persona) || row.kind === "department";
  const undone = (row.kind === "change" || row.kind === "department") && row.undone !== null;
  return (
    <li className={`op-done k-${row.kind}${loud ? " loud" : ""}${undone ? " undone" : ""}`} id={`done-${row.id}`}>
      <details>
        <summary>
          <span className="op-done-kind">{kicker}</span>
          <span className="op-done-line">
            {row.line}
            {words ? <span className="op-done-said">“{words}”</span> : null}
          </span>
          <span className="op-done-end">
            {row.kind === "run" ? (
              <span className={`tag${row.status.tone === "running" ? "" : ` ${row.status.tone}`}`}>{row.status.words}</span>
            ) : null}
            {undone ? <span className="tag">Undone</span> : null}
            <span className="op-done-when">{row.when}</span>
          </span>
        </summary>
        <div className="op-done-all">
          {row.kind === "run" ? (
            <>
              <Markdown blocks={row.summary} className="small" />
              {row.thread ? (
                <p className="small">
                  <Anchor link={row.thread} />
                </p>
              ) : null}
              {row.summary.length || row.thread ? null : <p className="muted small">No summary.</p>}
            </>
          ) : null}
          {row.kind === "change" || row.kind === "department" ? (
            <>
              <p className="muted small">
                {row.who}
                {row.loads ? ` · ${row.loads}` : ""}
              </p>
              <Blocks blocks={row.blocks} />
              <details className="more">
                <summary>Details</summary>
                <RowList rows={row.details} />
              </details>
              <UndoChange row={row} />
            </>
          ) : null}
          {row.kind === "brief" ? (
            <p className="small">
              <span className="muted">{row.kicker} · </span>
              <a href={row.href}>Read it</a>
            </p>
          ) : null}
          {row.kind === "log" ? <p className="muted small">From the {row.agent} department's log of the day.</p> : null}
          {row.kind === "queue" ? (
            row.href ? (
              <p className="small">
                <a href={row.href} rel="noreferrer noopener">
                  Open it
                </a>
              </p>
            ) : (
              <p className="muted small">From your agents' queue brief.</p>
            )
          ) : null}
        </div>
      </details>
    </li>
  );
}

/** A row of reaction buttons for a brief or one of its items. The chosen one is pressed and ticked, from what was stored or the last click. */
export function Reactions({
  briefId,
  itemKey,
  about,
  reactions,
  stored,
}: {
  briefId: string;
  itemKey: string | null;
  about: string;
  reactions: readonly Reaction[];
  stored: Chosen;
}) {
  const [chosen, setChosen] = useState<Chosen>(stored);
  const [said, setSaid] = useState<string | null>(null);
  const react = useAction(actions.react, { settles: null, anchor: `brief-${briefId}` });
  const last = react.variables?.reaction;
  return (
    <div className="react">
      {reactions.map((reaction) => {
        const pending = react.isPending && last === reaction;
        const failed = react.isError && last === reaction;
        return (
          <button
            key={reaction}
            type="button"
            className={`quiet${failed ? " failed" : ""}`}
            aria-disabled={react.isPending}
            aria-busy={pending}
            aria-pressed={isChosen(chosen, reaction)}
            onClick={() => {
              if (react.isPending) return;
              react.mutate(
                { id: briefId, reaction, itemKey },
                {
                  onSuccess: () => {
                    setChosen((now) => choose(now, reaction));
                    setSaid(REACTED_WORDS[reaction]);
                  },
                },
              );
            }}
          >
            {pending ? <span className="spin" aria-hidden="true" /> : null}
            {reactionButtonWords(chosen, reaction)}
            <span className="visually-hidden">: {about}</span>
          </button>
        );
      })}
      <Said words={said} />
      {react.isError ? <Failure error={react.error} reset={react.reset} /> : null}
    </div>
  );
}

export function ConnectionCard({ card }: { card: ConnectionData }) {
  const revoke = useAction(actions.revokeConnection, { settles: card.id, anchor: `connection-${card.id}` });
  return (
    <article className={`connection${revoke.isSuccess ? " settled" : ""}`} aria-labelledby={`connection-${card.id}`}>
      <div className="tags">
        <span className="tag">{card.kind}</span>
        <h3 id={`connection-${card.id}`}>{card.name}</h3>
      </div>
      <div className="tags muted small">
        {card.facts.map((fact, i) => (
          <span key={i}>{fact}</span>
        ))}
      </div>
      <div className="actions">
        <ActionButton
          className="danger"
          words={BUTTON_WORDS.revoke}
          state={buttonState(revoke, true)}
          about={`: ${card.name}`}
          onClick={() => revoke.mutate({ id: card.id })}
        />
        <Said words={revoke.isSuccess ? REVOKED_WORDS : null} />
      </div>
      {revoke.isError ? <Failure error={revoke.error} reset={revoke.reset} /> : null}
    </article>
  );
}

/** What a run asks, as one comparable value: a change in it is a new question, anything else is the same one. */
function questionKey(card: RunRow): string {
  return JSON.stringify([card.ask, card.askMore, card.holdsUp]);
}

interface RunVersion {
  updatedAt: string;
  question: string;
}

/**
 * How an open run card follows a newer read of its run. The same version: nothing. Already answered: any newer version
 * still asking is a new ask (the same words asked again included), so the card starts over. The same question (a link
 * added, say), or one the owner was just refused on and has seen: take the new version and keep their words. A new
 * question while the owner types: keep their words and the version they saw, so sending says the question changed.
 * Otherwise start over.
 */
export function followRun(
  base: RunVersion,
  now: RunVersion,
  { typing, sent, refused }: { typing: boolean; sent: boolean; refused: boolean },
): "keep" | { base: RunVersion; startOver: boolean } {
  if (now.updatedAt === base.updatedAt) return "keep";
  if (sent) return { base: now, startOver: true };
  if (now.question === base.question || refused) return { base: now, startOver: false };
  if (typing) return "keep";
  return { base: now, startOver: true };
}
