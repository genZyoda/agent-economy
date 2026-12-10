// The confirmation an agent's acting WebMCP tool puts on the page: what it
// asks, in words (an answer it wrote shown in full), and two buttons. Only a
// real press counts: a click a script dispatched (not `isTrusted`) is ignored,
// so the agent can't press Confirm for the owner.
import { useEffect, useRef, type MouseEvent } from "react";
import { answerOwner, useAgentRequest } from "./agent-request.ts";
import { Markdown } from "./markdown.tsx";

const pressed = (confirmed: boolean) => (event: MouseEvent<HTMLButtonElement>) => {
  if (!event.nativeEvent.isTrusted) return;
  answerOwner(confirmed);
};

export function AgentConfirm() {
  const request = useAgentRequest();
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (request) cancel.current?.focus();
  }, [request]);
  if (!request) return null;
  return (
    <div className="op-agent" role="alertdialog" aria-modal="false" aria-labelledby="agent-ask" aria-describedby="agent-effect">
      <span className="kicker">An agent in your browser asks</span>
      <h2 id="agent-ask">{request.title}</h2>
      <p id="agent-effect">{request.effect}</p>
      {request.words.length ? <Markdown blocks={request.words} className="op-agent-words" /> : null}
      <p className="muted small">Nothing happens unless you press {request.confirm}.</p>
      <div className="actions">
        <button type="button" className="approve" onClick={pressed(true)}>
          {request.confirm}
        </button>
        <button type="button" ref={cancel} onClick={pressed(false)}>
          Cancel
        </button>
      </div>
    </div>
  );
}
