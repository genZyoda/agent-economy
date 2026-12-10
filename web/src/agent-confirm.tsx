// The confirmation an agent's acting WebMCP tool puts on the page: what it
// asks, in words (an answer it wrote shown in full), and two buttons. Only a
// real press counts: a click a script dispatched (not `isTrusted`) is ignored,
// so the agent can't press Confirm for the owner.
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { answerOwner, dismissOutcome, useAgentOutcome, useAgentRequest } from "./agent-request.ts";
import { Markdown } from "./markdown.tsx";

const pressed = (confirmed: boolean) => (event: MouseEvent<HTMLButtonElement>) => {
  if (!event.nativeEvent.isTrusted) return;
  answerOwner(confirmed);
};

/** How long Confirm stays off after a request appears or changes, so a press meant for one can't land on the next. */
export const SETTLE_MS = 800;

export function AgentConfirm() {
  const request = useAgentRequest();
  const cancel = useRef<HTMLButtonElement>(null);
  const [ready, setReady] = useState<typeof request>(null);
  useEffect(() => {
    if (!request) return;
    cancel.current?.focus();
    const timer = setTimeout(() => setReady(request), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [request]);
  const outcome = useAgentOutcome();
  if (!request)
    return outcome ? (
      <div className={outcome.ok ? "op-agent" : "op-agent failed"} role="status">
        <span className="kicker">{outcome.ok ? "Done" : "It didn't go through"}</span>
        <h2>{outcome.title}</h2>
        <p>{outcome.text}</p>
        <div className="actions">
          <button type="button" onClick={(event) => event.nativeEvent.isTrusted && dismissOutcome()}>
            Dismiss
          </button>
        </div>
      </div>
    ) : null;
  return (
    <div className="op-agent" role="alertdialog" aria-modal="false" aria-labelledby="agent-ask" aria-describedby="agent-effect">
      <span className="kicker">An agent in your browser asks</span>
      <h2 id="agent-ask">{request.title}</h2>
      <p id="agent-effect">{request.effect}</p>
      {request.words.length ? <Markdown blocks={request.words} className="op-agent-words" /> : null}
      <p className="muted small">Nothing happens unless you press {request.confirm}.</p>
      <div className="actions">
        <button type="button" className="approve" disabled={ready !== request} onClick={pressed(true)}>
          {request.confirm}
        </button>
        <button type="button" ref={cancel} onClick={pressed(false)}>
          Cancel
        </button>
      </div>
    </div>
  );
}
