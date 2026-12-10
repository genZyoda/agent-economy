// Pieces every card and section uses. Everything they show is text: React
// escapes it, and nothing here writes HTML.
import { useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { buttonLabel, type Block, type ButtonState, type ButtonWords, type Link, type Row } from "../../worker/src/models/front-page.ts";
import { PAGES } from "./actions.ts";
import type { ActionError } from "./api.ts";
import { Markdown } from "./markdown.tsx";
import type { MdBlock } from "../../worker/src/models/markdown-blocks.ts";

type Loaded<T> = { ok: true; value: T } | { ok: false; message: string };

/** A label over what an agent wrote, its Markdown drawn as text on a sunken ground. */
export const TextBlock = ({ label, md }: { label: string; md: readonly MdBlock[] }) => (
  <div>
    <span className="label">{label}</span>
    <Markdown blocks={md} className="text" />
  </div>
);

/** A card's body, block by block. */
export function Blocks({ blocks }: { blocks: readonly Block[] }) {
  return blocks.map((block, i) => {
    switch (block.kind) {
      case "quote":
        return <Markdown key={i} blocks={block.md} className="quote" />;
      case "note":
        return (
          <p key={i} className="muted small">
            {block.text}
          </p>
        );
      case "text":
        return <TextBlock key={i} label={block.label} md={block.md} />;
      case "facts":
        return (
          <div key={i} className="tags muted small">
            {block.facts.map((fact, j) =>
              fact.name ? (
                <span key={j}>
                  {fact.name}: <strong>{fact.value}</strong>
                </span>
              ) : (
                <span key={j} className="tag">
                  {fact.value}
                </span>
              ),
            )}
          </div>
        );
      case "notice":
        return (
          <p key={i} className={`notice ${block.tone}`}>
            <strong>{block.tone === "warn" ? "Note:" : "Problem:"}</strong> {block.text}
          </p>
        );
      case "list":
        return (
          <div key={i}>
            <span className="label">{block.label}</span>
            <ul className="plain">
              {block.items.map((item, j) => (
                <li key={j}>
                  <strong>{item.title}</strong>
                  <Markdown blocks={item.md} className="text small" />
                </li>
              ))}
            </ul>
          </div>
        );
      case "more":
        return (
          <details key={i}>
            <summary>{block.summary}</summary>
            <Markdown blocks={block.md} className="text small" />
          </details>
        );
      default: {
        const _exhaustive: never = block;
        return _exhaustive;
      }
    }
  });
}

/** A link the Worker vetted: a path on this site, an http(s) address, or a thread link. */
export const Anchor = ({ link }: { link: Link }) => (
  <a href={link.href} rel="noreferrer noopener">
    {link.label}
  </a>
);

/** The hidden facts: ids and caller strings, behind a toggle so the card reads in two seconds. */
export function Details({ rows }: { rows: readonly Row[] }) {
  return (
    <details className="more">
      <summary>Details</summary>
      <RowList rows={rows} />
    </details>
  );
}

export const RowList = ({ rows }: { rows: readonly Row[] }) => (
  <dl className="meta">
    {rows.map((row) => [
      <dt key={`${row.name}-name`}>{row.name}</dt>,
      <dd key={`${row.name}-value`}>
        {row.parts.map((part, i) =>
          part.href ? (
            <a key={i} href={part.href} rel="noreferrer noopener">
              {part.text}
            </a>
          ) : (
            part.text
          ),
        )}
      </dd>,
    ])}
  </dl>
);

/**
 * A button that carries its own result: a spinner while it saves, then what it did ("Approved ✓"), or that it didn't
 * save, and clicking it again sends the same thing. It never changes the item's height, so nothing on the page moves.
 * While it can't be clicked it says so with aria-disabled rather than `disabled`, so keyboard focus stays on it.
 */
export function ActionButton({
  words,
  state,
  className,
  about,
  onClick,
  submit = false,
}: {
  words: ButtonWords;
  state: ButtonState;
  className?: string;
  about: string;
  onClick?: () => void;
  submit?: boolean;
}) {
  const classes = [className, state === "done" ? "done" : state === "failed" ? "failed" : state === "off" ? "off" : ""]
    .filter(Boolean)
    .join(" ");
  const inert = state === "pending" || state === "done" || state === "off";
  return (
    <button
      type={submit ? "submit" : "button"}
      className={classes || undefined}
      aria-disabled={inert}
      aria-busy={state === "pending"}
      onClick={(event) => {
        if (inert) event.preventDefault();
        else onClick?.();
      }}
    >
      {state === "pending" ? <span className="spin" aria-hidden="true" /> : null}
      {buttonLabel(words, state)}
      <span className="visually-hidden">{about}</span>
    </button>
  );
}

/** The whole result for screen readers, said once when it saved: the button shows the short form. */
export const Said = ({ words }: { words: string | null }) => (
  <span className="visually-hidden" role="status">
    {words ?? ""}
  </span>
);

/** Why a click didn't save, under the button that says so, with the way out when trying again won't do: reload the page's data, or sign in again. */
export function Failure({ error, reset }: { error: ActionError; reset: () => void }) {
  const queryClient = useQueryClient();
  return (
    <p className="failure" role="alert">
      {error.message}
      {error.refresh ? (
        <button type="button" className="quiet" onClick={() => void queryClient.invalidateQueries({ queryKey: PAGES }).then(reset)}>
          Reload
        </button>
      ) : null}
      {error.signedOut ? <a href="/login">Sign in again</a> : null}
    </p>
  );
}

/** A section with its heading, count and words; its cards, why it is empty, or why it couldn't be loaded. */
export function Section<T>(props: {
  id: string;
  title: string;
  description: string;
  loaded: Loaded<readonly T[]>;
  count?: string;
  empty: string;
  lead?: ReactNode;
  className?: string;
  children: (items: readonly T[]) => ReactNode;
}) {
  const { loaded } = props;
  const count = props.count ?? (loaded.ok ? String(loaded.value.length) : "");
  return (
    <section aria-labelledby={props.id} className={props.className}>
      <h2 id={props.id}>
        {props.title}
        {count ? <span className="muted"> ({count})</span> : null}
      </h2>
      <p className="muted">{props.description}</p>
      {props.lead}
      {!loaded.ok ? (
        <LoadProblem message={loaded.message} />
      ) : loaded.value.length ? (
        props.children(loaded.value)
      ) : (
        <p className="muted">{props.empty}</p>
      )}
    </section>
  );
}

/** A part of the page that couldn't be loaded, with a way to try again in place. */
export function LoadProblem({ message }: { message: string }) {
  const queryClient = useQueryClient();
  return (
    <p className="notice bad" role="alert">
      <strong>Problem:</strong> {message}{" "}
      <button type="button" className="quiet" onClick={() => void queryClient.invalidateQueries({ queryKey: PAGES })}>
        Retry
      </button>
    </p>
  );
}

/** The bar over both pages: the nameplate (home), the date or the way back, and signing out. */
export function Masthead({ dateline, back = false }: { dateline?: string; back?: boolean }) {
  return (
    <header className="masthead op-bar">
      <a className="nameplate" href="/">
        The Mirror
      </a>
      <div className="ears">
        {back ? <a href="/">← Back to what needs you</a> : null}
        {dateline ? <span className="dateline">{dateline}</span> : null}
        <form method="post" action="/logout">
          <button type="submit">Sign out</button>
        </form>
      </div>
    </header>
  );
}
