// The cards the owner acts on. The button the owner clicks carries the
// result: a spinner while it saves, then what it did ("Approved ✓"), or that
// it didn't save and clicking it again tries again. The card then fades in
// place: nothing on it changes height, so nothing on the page moves.
import { useState } from "react";
import { choose, type Chosen, isChosen, reactionButtonWords } from "../../worker/src/models/approval.ts";
import {
  ANSWERED_WORDS,
  BUTTON_WORDS,
  briefToggleWords,
  buttonState,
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
import { Inlines, Markdown } from "./markdown.tsx";
import { ActionButton, Anchor, Blocks, Details, Failure, RowList, Said } from "./parts.tsx";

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
  const state = (which: "approve" | "reject") => buttonState(decide, choice === which);
  const send = (decision: "approve" | "reject") => decide.mutate({ id: card.id, decision, note });
  return (
    <article className={`card${decided ? ` settled ${decided}d` : ""}`} aria-labelledby={`inbox-${card.id}`}>
      <div className="card-head">
        <span className="kicker">{card.kind}</span>
        <span className="meta-line">{card.when}</span>
      </div>
      <h3 id={`inbox-${card.id}`}>
        {card.headline}
        {card.subject ? <span className="subject">“{card.subject}”</span> : null}
      </h3>
      <div className="body">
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

export function RunCard({ card }: { card: RunCardData }) {
  const [answer, setAnswer] = useState("");
  const send = useAction(actions.answerRun, { settles: card.id, anchor: `run-${card.id}` });
  const sent = send.isSuccess;
  return (
    <article className={`card asks hue-${card.hue}${card.long ? " long" : ""}${sent ? " settled" : ""}`} aria-labelledby={`run-${card.id}`}>
      <div className="card-head">
        <span className="kicker">The {card.agent} department asks</span>
        <span className="meta-line">{card.when}</span>
      </div>
      <h3 id={`run-${card.id}`}>{card.ask.length ? <Inlines nodes={card.ask} /> : "A question for you"}</h3>
      <div className="body">
        <Markdown blocks={card.askMore} className="ask-more" />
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
          if (answer.trim()) send.mutate({ id: card.id, decision: answer, expectedUpdatedAt: card.updatedAt });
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

/** A row of reaction buttons for a brief or one of its items. The chosen one is pressed and ticked, from what was stored or the last click. */
function Reactions({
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

/** A brief's body: all of it, or its start with the rest behind "Read it all", which then shows in its place. */
function BriefBody({ body, preview }: Pick<BriefCardData, "body" | "preview">) {
  const [open, setOpen] = useState(false);
  if (!body.length) return null;
  if (!preview) return <Markdown blocks={body} className="small" />;
  return (
    <>
      {open ? null : <Markdown blocks={preview} className="small preview" />}
      <details onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary>{briefToggleWords(open)}</summary>
        <Markdown blocks={body} className="small" />
      </details>
    </>
  );
}

export function BriefCard({ card }: { card: BriefCardData }) {
  return (
    <article className="card brief" aria-labelledby={`brief-${card.id}`}>
      <span className="kicker">{card.kicker}</span>
      <h3 id={`brief-${card.id}`}>{card.title}</h3>
      <p className="meta-line">{card.when}</p>
      <BriefBody body={card.body} preview={card.preview} />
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
              <Markdown blocks={item.summary} className="small" />
              <Reactions briefId={card.id} itemKey={item.key} about={item.title} reactions={["more", "less"]} stored={item.chosen} />
            </li>
          ))}
        </ul>
      ) : null}
      <div className="whole">
        <span className="label">The whole brief</span>
        <Reactions
          briefId={card.id}
          itemKey={null}
          about={card.title}
          reactions={["more", "less", "saved", "skipped"]}
          stored={card.chosen}
        />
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
        {card.undone && !undo.isSuccess ? (
          <p className="muted small">{card.undone}</p>
        ) : (
          <div>
            <p className="muted small">{card.undoEffect}</p>
            <ActionButton
              words={BUTTON_WORDS.undo}
              state={buttonState(undo, true)}
              about={`: ${card.snippet}`}
              onClick={() => undo.mutate({ id: card.id })}
            />
            <Said words={undo.isSuccess ? UNDONE_WORDS : null} />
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
