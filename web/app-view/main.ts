// The owner view's script, inlined into the one ui:// resource the mirror MCP
// server serves (the only page of this Worker's that carries an inline
// script; it runs in the chat client's sandboxed frame, whose CSP the view's
// metadata keeps closed to every outside origin). It talks to the host over
// MCP Apps' postMessage protocol through the extension's own App class:
// the host sends the tool's result, this parses it with the Worker's schema
// and draws it as elements and text. Links go to the host (ui/open-link).
// The only calls it makes are the existing answer_run and decide_inbox tools,
// through the host's own connection, and only when the owner presses Send
// answer, Approve or Reject on an item, where the owner turned those tools on.
import "../src/zod-config.ts";
import { App } from "@modelcontextprotocol/ext-apps";
import { AppViewSchema, VIEW_ANSWER_NOTE, VIEW_DECIDE_NOTE } from "../../worker/src/models/app-views.ts";
import { ANSWERED_WORDS, BUTTON_WORDS, DECIDED_WORDS, RETRY_WORDS } from "../../worker/src/models/front-page.ts";
import { drawView } from "./draw.ts";
import { mount, type Handlers } from "./mount.ts";
import { answerOutcome, CallResult, decideOutcome, failureOf, UNCONFIRMED } from "./outcome.ts";
import type { Action } from "./tree.ts";

const root = document.getElementById("view") ?? document.body;
const app = new App({ name: "agent-economy owner view", version: "1" }, {});

/** A call that threw, as a failed result in its own words. */
const thrown = (error: unknown): CallResult => ({
  isError: true,
  content: [{ type: "text", text: error instanceof Error ? error.message : "" }],
});

function message(words: string, tone: "" | "bad" = "") {
  const p = document.createElement("p");
  p.className = tone ? `notice ${tone}` : "muted";
  p.textContent = words;
  root.replaceChildren(p);
}

/** Where a press shows its result: the item's own line, so nothing else on the view moves. */
function say(button: HTMLButtonElement, words: string) {
  const said = button.closest("form")?.querySelector(".said");
  if (said) said.textContent = words;
}

async function act(action: Action, button: HTMLButtonElement) {
  if (button.getAttribute("aria-busy") === "true" || button.dataset.done === "true") return;
  const form = button.closest("form");
  const buttons = form ? [...form.querySelectorAll("button")] : [button];
  const settle = (words: string, done: boolean) => {
    button.removeAttribute("aria-busy");
    for (const other of buttons) other.disabled = done && other !== button;
    say(button, words);
  };
  if (action.kind === "answer") {
    const box = form?.querySelector("textarea");
    const answer = box?.value.trim() ?? "";
    if (!answer) return say(button, "Write your answer first.");
    button.setAttribute("aria-busy", "true");
    button.textContent = BUTTON_WORDS.answer.pending;
    const raw: unknown = await app
      .callServerTool({
        name: "answer_run",
        arguments: { id: action.id, answer, note: VIEW_ANSWER_NOTE, expectedUpdatedAt: action.updatedAt },
      })
      .catch(thrown);
    const parsed = CallResult.safeParse(raw);
    const outcome = parsed.success ? answerOutcome(parsed.data, action.id) : { saved: false as const, message: UNCONFIRMED };
    if (!outcome.saved) {
      button.textContent = RETRY_WORDS;
      return settle(outcome.message, false);
    }
    button.textContent = BUTTON_WORDS.answer.done;
    button.dataset.done = "true";
    if (box) box.readOnly = true;
    button.closest("article")?.classList.add("settled");
    return settle(ANSWERED_WORDS, true);
  }
  const words = BUTTON_WORDS[action.decision];
  button.setAttribute("aria-busy", "true");
  button.textContent = words.pending;
  const raw: unknown = await app
    .callServerTool({ name: "decide_inbox", arguments: { ids: [action.id], decision: action.decision, note: VIEW_DECIDE_NOTE } })
    .catch(thrown);
  const parsed = CallResult.safeParse(raw);
  const outcome = parsed.success ? decideOutcome(parsed.data, action.id) : { saved: false as const, message: UNCONFIRMED };
  if (!outcome.saved) {
    button.textContent = RETRY_WORDS;
    return settle(outcome.message, false);
  }
  button.textContent = words.done;
  button.dataset.done = "true";
  button.closest("article")?.classList.add("settled");
  return settle(DECIDED_WORDS[action.decision], true);
}

const handlers: Handlers = {
  open: (url) => void app.openLink({ url }).catch(() => undefined),
  act: (action, button) => void act(action, button),
};

function draw(result: unknown) {
  const call = CallResult.safeParse(result);
  if (!call.success) return message("The Mirror sent something this view can't read.", "bad");
  const view = AppViewSchema.safeParse(call.data.structuredContent);
  if (view.success) return root.replaceChildren(mount(drawView(view.data), handlers));
  return message(call.data.isError ? failureOf(call.data) : "The Mirror sent something this view can't read.", "bad");
}

/** The host's light or dark, on the root, so the stylesheet's light layer applies when the chat is light. */
function theme(context: { theme?: "light" | "dark" | undefined } | undefined) {
  if (context?.theme) document.documentElement.dataset.theme = context.theme;
}

app.ontoolresult = draw;
app.ontoolcancelled = () => message("The request was cancelled.");
app.onhostcontextchanged = theme;
message("Loading…");
void app.connect().then(() => theme(app.getHostContext()));
