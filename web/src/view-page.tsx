// One of the owner's own views at /views/<name>: a page an agent defined for
// them as data, drawn from the parts this page knows (drafts with their
// comments, links to pages outside the back office, a note). Every word comes
// from the Worker (models/view-page.ts); this only lays it out. The two
// actions are the owner's: a comment on a draft, and undoing a change to the
// view.
import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { useState } from "react";
import { BUTTON_WORDS, buttonState } from "../../worker/src/models/front-page.ts";
import { VIEW_UNDONE_WORDS, type DraftCard, type ViewPagePart, type ViewPageView } from "../../worker/src/models/view-page.ts";
import { useAction, VIEW_PAGE } from "./actions.ts";
import { actions, readViewPage, type ActionError } from "./api.ts";
import { Markdown } from "./markdown.tsx";
import { ActionButton, Anchor, Failure, Masthead, Said } from "./parts.tsx";
import { HoldContext, useStayPut } from "./stay-put.ts";

const COMMENT_WORDS = { idle: "Send comment", pending: "Sending…", done: "Sent ✓" } as const;
const COMMENT_SAID = "Comment sent. The agent reads it when it next works on this draft.";

export function ViewPage() {
  const { name } = useParams({ from: "/views/$name" });
  const page = useQuery<ViewPageView, ActionError>({ queryKey: VIEW_PAGE(name), queryFn: ({ signal }) => readViewPage(name, signal) });
  const hold = useStayPut();
  if (page.isPending) return <p className="loading">Loading…</p>;
  if (page.isError)
    return (
      <div className="op op-page-view">
        <Masthead back />
        <p className="notice bad" role="alert">
          <strong>Problem:</strong> {page.error.message} {page.error.signedOut ? <a href="/login">Sign in</a> : null}
        </p>
      </div>
    );
  return (
    <HoldContext.Provider value={hold}>
      <ViewEdition view={page.data} />
    </HoldContext.Provider>
  );
}

/** The view itself, from what the Worker sent. */
export function ViewEdition({ view }: { view: ViewPageView }) {
  return (
    <div className="op op-page-view">
      <Masthead back />
      <header className="op-lead">
        <span className="kicker quiet">{view.removed ? "Removed view" : "Your view"}</span>
        <h2 className="op-headline">{view.title}</h2>
        {view.removed ? <p className="muted">{view.removed}</p> : null}
        <Markdown blocks={view.description} className="muted" />
      </header>
      {view.parts.map((part) => (
        <Part key={part.key} part={part} />
      ))}
      {view.changes.length ? (
        <footer className="op-more" aria-labelledby="view-changes">
          <h2 id="view-changes">Changes to this view</h2>
          <ul className="plain">
            {view.changes.map((change) => (
              <ViewChangeRow key={change.id} change={change} />
            ))}
          </ul>
        </footer>
      ) : null}
    </div>
  );
}

function Part({ part }: { part: ViewPagePart }) {
  switch (part.type) {
    case "drafts":
      return (
        <section className="op-section" aria-labelledby={part.key}>
          <h2 id={part.key}>{part.title}</h2>
          {part.groups.length ? (
            part.groups.map((group) => (
              <div key={group.key} className="op-group">
                {group.label ? <h3 className="kicker">{group.label}</h3> : null}
                {group.drafts.map((draft) => (
                  <Draft key={draft.id} draft={draft} />
                ))}
              </div>
            ))
          ) : (
            <p className="op-empty">{part.empty}</p>
          )}
        </section>
      );
    case "links":
      return (
        <section className="op-section" aria-labelledby={part.key}>
          <h2 id={part.key}>{part.title}</h2>
          <ul className="plain">
            {part.links.map((link) => (
              <li key={link.href}>
                <Anchor link={link} />
                {link.note ? <span className="muted small"> {link.note}</span> : null}
              </li>
            ))}
          </ul>
        </section>
      );
    case "note":
      return (
        <section className="op-section" aria-labelledby={part.key}>
          {part.title ? <h2 id={part.key}>{part.title}</h2> : null}
          <Markdown blocks={part.md} className="text" />
        </section>
      );
    default: {
      const _exhaustive: never = part;
      return _exhaustive;
    }
  }
}

/** A draft: its status, words and link, the owner's comments and the box to add one. */
function Draft({ draft }: { draft: DraftCard }) {
  const anchor = `draft-${draft.id}`;
  return (
    <article className="card" aria-labelledby={anchor}>
      <div className="card-head">
        {draft.status ? <span className="kicker">{draft.status}</span> : <span />}
        <span className="meta-line">{draft.saved}</span>
      </div>
      <h3 id={anchor}>{draft.title}</h3>
      <div className="body">
        {draft.tags.length ? (
          <div className="tags muted small">
            {draft.tags.map((tag) => (
              <span key={tag} className="tag">
                {tag}
              </span>
            ))}
          </div>
        ) : null}
        {draft.link ? (
          <p className="small sans">
            <Anchor link={draft.link} />
          </p>
        ) : null}
        {draft.text ? <Markdown blocks={draft.text} className="text" /> : null}
        {draft.rest ? (
          <details>
            <summary>Read it all</summary>
            <Markdown blocks={draft.rest} className="text" />
          </details>
        ) : null}
        {draft.comments ? <Comments draft={draft} /> : null}
      </div>
    </article>
  );
}

function Comments({ draft }: { draft: DraftCard }) {
  const [body, setBody] = useState("");
  const send = useAction(actions.commentOnDraft, { settles: null, anchor: `draft-${draft.id}` });
  return (
    <div className="op-comments">
      <span className="label">Your comments</span>
      {draft.comments?.length ? (
        <ul className="plain">
          {draft.comments.map((comment) => (
            <li key={comment.id}>
              <Markdown blocks={comment.md} className="text small" />
              <span className="muted small">
                {comment.when}
                {comment.addressed ? ` · ${comment.addressed}` : ""}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {draft.waiting ? <p className="muted small">{draft.waiting}</p> : null}
      <form
        className="decide"
        onSubmit={(event) => {
          event.preventDefault();
          if (send.isPending || !body.trim()) return;
          send.mutate({ id: draft.id, body, version: draft.version }, { onSuccess: () => setBody("") });
        }}
      >
        <label className="field">
          Comment on version {draft.version}
          <textarea
            name="comment"
            rows={3}
            maxLength={4000}
            required
            value={body}
            readOnly={send.isPending}
            onChange={(event) => {
              setBody(event.target.value);
              if (send.isSuccess || send.isError) send.reset();
            }}
          />
        </label>
        <div className="actions">
          <ActionButton submit className="approve" words={COMMENT_WORDS} state={buttonState(send, true)} about={` on ${draft.title}`} />
        </div>
        <Said words={send.isSuccess ? COMMENT_SAID : null} />
      </form>
      {send.isError ? <Failure error={send.error} reset={send.reset} /> : null}
    </div>
  );
}

function ViewChangeRow({ change }: { change: ViewPageView["changes"][number] }) {
  const undo = useAction(actions.undoViewChange, { settles: null, anchor: `view-change-${change.id}` });
  return (
    <li id={`view-change-${change.id}`}>
      <span className="small">{change.words}</span>{" "}
      {change.undoable || undo.isSuccess ? (
        <ActionButton
          className="quiet"
          words={BUTTON_WORDS.undo}
          state={buttonState(undo, true)}
          about=" this change to the view"
          onClick={() => undo.mutate({ id: change.id })}
        />
      ) : null}
      <Said words={undo.isSuccess ? VIEW_UNDONE_WORDS : null} />
      {undo.isError ? <Failure error={undo.error} reset={undo.reset} /> : null}
    </li>
  );
}
