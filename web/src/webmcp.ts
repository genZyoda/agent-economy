// The owner page's WebMCP tools (W3C WebMCP draft: `document.modelContext`),
// loaded as its own hashed bundle only when the browser has a model context
// (main.tsx). Each tool's name, description, input and answer come from
// worker/src/models/webmcp.ts; here they are wired to the page's own reads
// and actions. Read tools answer from the same view models the page draws.
// Acting tools put a confirmation on the page and send the page's own
// session-only request only after the owner presses Confirm there.
import { z } from "zod";
import type { QueryClient } from "@tanstack/react-query";
import { reviewText } from "../../worker/src/models/approval.ts";
import {
  ACT_ANSWERS,
  ANSWER_MAX,
  actAnswer,
  briefAnswer,
  doneTodayAnswer,
  memoryChangeAnswer,
  needsYouAnswer,
  prepareAnswer,
  prepareDecision,
  prepareUndo,
  READ_WITHDRAWN,
  WEBMCP_TOOLS,
  type Prepared,
  type SendPlan,
  type ToolAnswer,
  type ToolName,
} from "../../worker/src/models/webmcp.ts";
import { PAGES } from "./actions.ts";
import { askOwner, showOutcome } from "./agent-request.ts";
import { actions, ActionError, readFrontPage, readMorePage } from "./api.ts";

/** The part of the browser's model context the page uses: registering a tool, and unregistering it with the signal. */
export interface ModelContext {
  registerTool(tool: object, options: { signal: AbortSignal }): unknown;
}

const IdInput = z.strictObject({ id: z.string().min(1).max(200) });
const AnswerInput = z.strictObject({ id: z.string().min(1).max(200), text: z.string().trim().min(1).max(ANSWER_MAX) });
const DecideInput = z.strictObject({ id: z.string().min(1).max(200), decision: z.enum(["approve", "deny"]) });
const NoInput = z.union([z.strictObject({}), z.undefined(), z.null()]);

const wrong = (error: z.ZodError): ToolAnswer => ({
  text: `That input isn't what this tool takes: ${error.issues.map((i) => i.message).join("; ")}`,
});
const failed = (error: unknown): ToolAnswer => ({
  text: error instanceof ActionError ? error.message : "Couldn't reach the owner's back office. Try again.",
});

async function send(plan: SendPlan): Promise<void> {
  switch (plan.kind) {
    case "undo":
      return actions.undoChange({ id: plan.id });
    case "answer":
      return actions.answerRun({ id: plan.id, decision: plan.decision, expectedUpdatedAt: plan.expectedUpdatedAt });
    case "decide":
      return actions.decideInbox({ id: plan.id, decision: plan.decision, note: "" });
  }
}

/** Puts a prepared request in front of the owner and sends it only on their Confirm. */
async function act(prepared: Prepared, queryClient: QueryClient, signal?: AbortSignal): Promise<ToolAnswer> {
  if (!prepared.ok) return prepared.answer;
  const { answer, ticket } = await askOwner(prepared.confirmation, signal);
  if (answer === "declined") return { text: ACT_ANSWERS.declined };
  if (answer === "busy") return { text: ACT_ANSWERS.busy };
  if (answer === "cancelled") return { text: ACT_ANSWERS.cancelled };
  const { title } = prepared.confirmation;
  try {
    await send(prepared.send);
  } catch (error) {
    // The owner pressed Confirm and the dialog closed: the page says it failed, as its own buttons do on the item.
    const reason = failed(error).text;
    showOutcome({ title, text: reason, ok: false }, ticket);
    return { text: `The owner confirmed, but it didn't go through. ${reason}` };
  }
  void queryClient.invalidateQueries({ queryKey: PAGES });
  const done = actAnswer(prepared.send);
  showOutcome({ title, text: done.text, ok: true }, ticket);
  return done;
}

type Run = (input: unknown, signal: AbortSignal | undefined) => Promise<ToolAnswer>;

function handlers(queryClient: QueryClient): Record<ToolName, Run> {
  const front = (signal?: AbortSignal) => readFrontPage(signal);
  return {
    get_needs_you: async (input, signal) => {
      const parsed = NoInput.safeParse(input);
      return parsed.success ? needsYouAnswer(await front(signal)) : wrong(parsed.error);
    },
    get_done_today: async (input, signal) => {
      const parsed = NoInput.safeParse(input);
      return parsed.success ? doneTodayAnswer(await front(signal)) : wrong(parsed.error);
    },
    get_brief: async (input, signal) => {
      const parsed = IdInput.safeParse(input);
      return parsed.success ? briefAnswer(await front(signal), parsed.data.id) : wrong(parsed.error);
    },
    get_memory_change: async (input, signal) => {
      const parsed = IdInput.safeParse(input);
      return parsed.success ? memoryChangeAnswer(await front(signal), parsed.data.id) : wrong(parsed.error);
    },
    undo_memory_change: async (input, signal) => {
      const parsed = IdInput.safeParse(input);
      if (!parsed.success) return wrong(parsed.error);
      return act(prepareUndo(await front(signal), parsed.data.id), queryClient, signal);
    },
    answer_run: async (input, signal) => {
      const parsed = AnswerInput.safeParse(input);
      if (!parsed.success) return wrong(parsed.error);
      // The owner reviews what the agent wrote, read faithfully: a link shows its address beside its label.
      const prepared = prepareAnswer(await front(signal), parsed.data.id, reviewText(parsed.data.text), parsed.data.text);
      return act(prepared, queryClient, signal);
    },
    decide_item: async (input, signal) => {
      const parsed = DecideInput.safeParse(input);
      if (!parsed.success) return wrong(parsed.error);
      const { id, decision } = parsed.data;
      // Needs you first; the More page is read only for an item that isn't there, and a failed read says so.
      const view = await front(signal);
      const shown = view.needsYou.list.flatMap((row) => (row.kind === "item" ? [row.card] : []));
      if (shown.some((card) => card.id === id)) return act(prepareDecision(shown, id, decision), queryClient, signal);
      const more = await readMorePage(undefined, signal).catch((error: unknown) => {
        if (signal?.aborted) throw error;
        return error instanceof ActionError ? error.message : "Couldn't load the More page.";
      });
      const problems = typeof more === "string" ? [more] : more.inbox.list.ok ? [] : [more.inbox.list.message];
      const cards = typeof more === "string" || !more.inbox.list.ok ? shown : [...shown, ...more.inbox.list.value];
      return act(prepareDecision(cards, id, decision, [...view.needsYou.problems, ...problems]), queryClient, signal);
    },
  };
}

/** The `signal` an agent may pass with a call, read without trusting its shape. */
const signalOf = (client: unknown): AbortSignal | undefined => {
  if (typeof client !== "object" || client === null || !("signal" in client)) return undefined;
  return client.signal instanceof AbortSignal ? client.signal : undefined;
};

/** Registers every tool with the browser's model context; aborting the returned controller unregisters them. */
export function registerOwnerTools(context: ModelContext, queryClient: QueryClient): AbortController {
  const controller = new AbortController();
  const run = handlers(queryClient);
  for (const spec of WEBMCP_TOOLS) {
    const tool = {
      name: spec.name,
      title: spec.title,
      description: spec.description,
      inputSchema: spec.inputSchema,
      annotations: { readOnlyHint: !spec.acts, consequentialHint: spec.acts, untrustedContentHint: true },
      execute: async (input: unknown, client?: unknown): Promise<ToolAnswer> => {
        const signal = signalOf(client);
        try {
          return await run[spec.name](input, signal);
        } catch (error) {
          // A call withdrawn while the page was still reading fails its fetch: that is a withdrawal, not a lost connection.
          if (signal?.aborted) return { text: spec.acts ? ACT_ANSWERS.cancelled : READ_WITHDRAWN };
          return failed(error);
        }
      },
    };
    try {
      const registered = context.registerTool(tool, { signal: controller.signal });
      // The draft's registerTool returns a promise; a refusal is the browser's to report, not the page's to break on.
      if (registered instanceof Promise) registered.catch(() => {});
    } catch {
      // A browser that refuses one tool still gets the rest.
    }
  }
  return controller;
}
