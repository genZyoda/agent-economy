// Pieces every card and section uses. Everything they show is text: React
// escapes it, and nothing here writes HTML.
import { useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { Block, Link, Row } from "../../worker/src/models/front-page.ts";
import { FRONT_PAGE } from "./actions.ts";
import type { ActionError } from "./api.ts";

type Loaded<T> = { ok: true; value: T } | { ok: false; message: string };

/** A label over a block of text, set on a sunken ground. */
export const TextBlock = ({ label, text }: { label: string; text: string }) => (
  <div>
    <span className="label">{label}</span>
    <p className="text">{text}</p>
  </div>
);

/** A card's body, block by block. */
export function Blocks({ blocks }: { blocks: readonly Block[] }) {
  return blocks.map((block, i) => {
    switch (block.kind) {
      case "quote":
        return (
          <p key={i} className="quote">
            {block.text}
          </p>
        );
      case "note":
        return (
          <p key={i} className="muted small">
            {block.text}
          </p>
        );
      case "text":
        return <TextBlock key={i} label={block.label} text={block.text} />;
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
                  {item.text ? <p className="text small">{item.text}</p> : null}
                </li>
              ))}
            </ul>
          </div>
        );
      case "more":
        return (
          <details key={i}>
            <summary>{block.summary}</summary>
            <p className="text small">{block.text}</p>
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

/** What a click did, said on the item it was for. */
export function Result({ words, children }: { words: string; children?: ReactNode }) {
  return (
    <p className="result" role="status">
      <strong>Done:</strong> {words}
      {children}
    </p>
  );
}

/** Why a click didn't save, on the item, with the way out: reload the page's data (which clears this once fresh), or sign in again. */
export function Failure({ error, reset }: { error: ActionError; reset: () => void }) {
  const queryClient = useQueryClient();
  return (
    <p className="result bad" role="alert">
      <strong>Problem:</strong> {error.message}
      {error.refresh ? (
        <button type="button" onClick={() => void queryClient.invalidateQueries({ queryKey: FRONT_PAGE }).then(reset)}>
          Reload
        </button>
      ) : null}
      {error.signedOut ? <a href="/login">Sign in</a> : null}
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
      <button type="button" className="quiet" onClick={() => void queryClient.invalidateQueries({ queryKey: FRONT_PAGE })}>
        Retry
      </button>
    </p>
  );
}
