// The cards the owner acts on. Each button calls the Worker and shows what it
// did on its own card: busy while it saves, then the result (or why it
// didn't save) in place, without moving the owner from where they were.
import { useState } from "react";
import { REACTION_LABELS } from "../../worker/src/models/approval.ts";
import {
  ANSWERED_WORDS,
  DECIDED_WORDS,
  REACTED_WORDS,
  REVOKED_WORDS,
  UNDONE_WORDS,
  type ChangeCard as ChangeCardData,
  type FrontPageView,
} from "../../worker/src/models/front-page.ts";
import type { Reaction } from "../../worker/src/models/mirror.ts";
import { useAction } from "./actions.ts";
import { actions } from "./api.ts";
import { Lighthouse, HouseSvg } from "./harbour.tsx";
import { Anchor, Blocks, Details, Failure, Result, RowList } from "./parts.tsx";

/** The items of a part of the page that loaded. */
type Items<T> = Extract<T, { ok: true; value: unknown }>["value"];
type InboxCardData = Items<FrontPageView["inbox"]["list"]>[number];
type RunCardData = Items<FrontPageView["runs"]>[number];
type BriefCardData = Items<FrontPageView["briefs"]["list"]>[number];
type ConnectionData = Items<FrontPageView["connections"]>[number];

export function InboxCard({ card }: { card: InboxCardData }) {
  const [note, setNote] = useState("");
  const decide = useAction(actions.decideInbox, { settles: card.id, anchor: `inbox-${card.id}` });
  const choice = decide.variables?.decision;
  const decided = decide.isSuccess && choice ? choice : null;
  const busy = (which: "approve" | "reject") => decide.isPending && choice === which;
  const send = (decision: "approve" | "reject") => decide.mutate({ id: card.id, decision, note });
  return (
    <article className={`card${decided ? " settled" : ""}`} aria-labelledby={`inbox-${card.id}`}>
      <div className="card-head">
        <span className="kicker">{card.kind}</span>
        <span className="meta-line">{card.when}</span>
      </div>
      <h3 id={`inbox-${card.id}`}>{card.headline}</h3>
      {decided ? (
        <Result words={DECIDED_WORDS[decided]}>{note.trim() ? <span>Your note: {note.trim()}</span> : null}</Result>
      ) : (
        <>
          <Blocks blocks={card.blocks} />
          <p className="meta-line">{card.source}</p>
          {card.reason ? (
            <p className="small muted">
              <strong>Why: </strong>
              <span className="pre">{card.reason}</span>
            </p>
          ) : null}
          <form className="decide" onSubmit={(event) => event.preventDefault()}>
            <details>
              <summary>Add a note</summary>
              <label className="field">
                Note for the agents (optional)
                <textarea name="note" rows={2} maxLength={1000} value={note} onChange={(event) => setNote(event.target.value)} />
              </label>
            </details>
            <div className="actions">
              <button
                type="button"
                className="approve"
                disabled={decide.isPending}
                aria-busy={busy("approve")}
                onClick={() => send("approve")}
              >
                {busy("approve") ? "Approving…" : "Approve"}
                <span className="visually-hidden">: {card.headline}</span>
              </button>
              <button
                type="button"
                className="reject"
                disabled={decide.isPending}
                aria-busy={busy("reject")}
                onClick={() => send("reject")}
              >
                {busy("reject") ? "Rejecting…" : "Reject"}
                <span className="visually-hidden">: {card.headline}</span>
              </button>
            </div>
          </form>
          {decide.isError ? <Failure error={decide.error} reset={decide.reset} /> : null}
        </>
      )}
      <Details rows={card.details} />
    </article>
  );
}

export function RunCard({ card }: { card: RunCardData }) {
  const [answer, setAnswer] = useState("");
  const send = useAction(actions.answerRun, { settles: card.id, anchor: `run-${card.id}` });
  const sent = send.isSuccess ? (send.variables?.decision ?? "") : null;
  return (
    <article
      className={`card asks hue-${card.hue}${card.long ? " long" : ""}${sent !== null ? " settled" : ""}`}
      aria-labelledby={`run-${card.id}`}
    >
      <div className="card-head">
        <span className="kicker">The {card.agent} department asks</span>
        <span className="meta-line">{card.when}</span>
      </div>
      <h3 id={`run-${card.id}`} className="pre">
        {card.question}
      </h3>
      {sent !== null ? (
        <Result words={ANSWERED_WORDS}>
          <span className="pre">You answered: {sent}</span>
        </Result>
      ) : (
        <>
          {card.summary ? <p className="muted pre">{card.summary}</p> : null}
          {card.thread ? (
            <p className="small sans">
              <Anchor link={card.thread} />
            </p>
          ) : null}
          <form
            className="decide"
            onSubmit={(event) => {
              event.preventDefault();
              if (answer.trim()) send.mutate({ id: card.id, decision: answer, expectedUpdatedAt: card.updatedAt });
            }}
          >
            <label className="field">
              Your answer
              <textarea
                name="decision"
                rows={3}
                maxLength={2000}
                required
                value={answer}
                onChange={(event) => setAnswer(event.target.value)}
              />
            </label>
            <div className="actions">
              <button className="approve" type="submit" disabled={send.isPending} aria-busy={send.isPending}>
                {send.isPending ? "Sending…" : "Send answer"}
                <span className="visually-hidden"> to {card.agent}</span>
              </button>
            </div>
          </form>
          {send.isError ? <Failure error={send.error} reset={send.reset} /> : null}
        </>
      )}
      <Details rows={card.details} />
    </article>
  );
}

/** A row of reaction buttons for a brief or one of its items. The one that saved stays pressed, and says what it did. */
function Reactions({
  briefId,
  itemKey,
  about,
  reactions,
}: {
  briefId: string;
  itemKey: string | null;
  about: string;
  reactions: readonly Reaction[];
}) {
  const [saved, setSaved] = useState<Reaction | null>(null);
  const react = useAction(actions.react, { settles: null, anchor: `brief-${briefId}` });
  const pending = react.isPending ? react.variables?.reaction : undefined;
  return (
    <div className="react">
      {reactions.map((reaction) => (
        <button
          key={reaction}
          type="button"
          className="quiet"
          disabled={react.isPending}
          aria-busy={pending === reaction}
          aria-pressed={saved === reaction}
          onClick={() => react.mutate({ id: briefId, reaction, itemKey }, { onSuccess: () => setSaved(reaction) })}
        >
          {REACTION_LABELS[reaction]}
          <span className="visually-hidden">: {about}</span>
        </button>
      ))}
      {react.isError ? (
        <p className="said bad" role="alert">
          {react.error.message}
        </p>
      ) : saved ? (
        <p className="said" role="status">
          {REACTED_WORDS[saved]}
        </p>
      ) : null}
    </div>
  );
}

export function BriefCard({ card }: { card: BriefCardData }) {
  return (
    <article className="card brief" aria-labelledby={`brief-${card.id}`}>
      <span className="kicker">{card.kicker}</span>
      <h3 id={`brief-${card.id}`}>{card.title}</h3>
      <p className="meta-line">{card.when}</p>
      {!card.body ? null : card.preview ? (
        <>
          <p className="pre small">{card.preview}</p>
          <details>
            <summary>Read it all</summary>
            <p className="pre small">{card.body}</p>
          </details>
        </>
      ) : (
        <p className="pre small">{card.body}</p>
      )}
      {card.items.length ? (
        <ul className="plain items">
          {card.items.map((item) => (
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
              {item.summary ? <p className="small">{item.summary}</p> : null}
              <Reactions briefId={card.id} itemKey={item.key} about={item.title} reactions={["more", "less"]} />
            </li>
          ))}
        </ul>
      ) : null}
      <div className="whole">
        <span className="label">The whole brief</span>
        <Reactions briefId={card.id} itemKey={null} about={card.title} reactions={["more", "less", "saved", "skipped"]} />
      </div>
    </article>
  );
}

export function ChangeCard({ card }: { card: ChangeCardData }) {
  const undo = useAction(actions.undoChange, { settles: null, anchor: `change-${card.id}` });
  const undone = card.undone !== null || undo.isSuccess;
  return (
    <details className={`card change ${card.hue === null ? "sea" : `hue-${card.hue}`}${undone ? " undone" : ""}`} id={`change-${card.id}`}>
      <summary>
        <span className="who">{card.hue === null ? <Lighthouse /> : <HouseSvg hue={card.hue} lit={0} asks={false} />}</span>
        <strong className="what">{card.headline}</strong>
        <span className="tags">
          {undone ? <span className="tag">Undone</span> : null}
          {card.loads ? <span className="tag attention">{card.loads}</span> : null}
          <span className="muted small">
            {card.when} · {card.who}
          </span>
        </span>
        <span className="said">{card.snippet}</span>
        <span className="toggle">
          <span className="see">{undone ? "See all of it" : "See all of it, or undo"}</span>
          <span className="shut">Close</span>
        </span>
      </summary>
      <div className="all">
        <Blocks blocks={card.blocks} />
        <RowList rows={card.details} />
        {undo.isSuccess ? (
          <Result words={UNDONE_WORDS} />
        ) : card.undone ? (
          <p className="muted small">{card.undone}</p>
        ) : (
          <div>
            <p className="muted small">{card.undoEffect}</p>
            <button type="button" disabled={undo.isPending} aria-busy={undo.isPending} onClick={() => undo.mutate({ id: card.id })}>
              {undo.isPending ? "Undoing…" : "Undo"}
              <span className="visually-hidden">: {card.snippet}</span>
            </button>
          </div>
        )}
        {undo.isError ? <Failure error={undo.error} reset={undo.reset} /> : null}
      </div>
    </details>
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
      {revoke.isSuccess ? (
        <Result words={REVOKED_WORDS} />
      ) : (
        <div className="actions">
          <button
            className="danger"
            type="button"
            disabled={revoke.isPending}
            aria-busy={revoke.isPending}
            onClick={() => revoke.mutate({ id: card.id })}
          >
            {revoke.isPending ? "Revoking…" : "Revoke"}
            <span className="visually-hidden">: {card.name}</span>
          </button>
        </div>
      )}
      {revoke.isError ? <Failure error={revoke.error} reset={revoke.reset} /> : null}
    </article>
  );
}
