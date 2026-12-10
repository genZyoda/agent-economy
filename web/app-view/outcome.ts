// What a press in the owner view came to, read from the tool's own result:
// saved only when the result shows that very item answered or decided. A
// result that is missing, unreadable or about something else is not taken as
// saved: the owner sees why, and the button stays pressable. Pure, so the
// rule is tested without a host.
import { z } from "zod";

/** What a tool call answered: its words, its structured content, and whether it failed. */
export const CallResult = z.object({
  isError: z.boolean().optional(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional(),
  structuredContent: z.unknown().optional(),
});
export type CallResult = z.infer<typeof CallResult>;

const Failure = z.object({ error: z.object({ message: z.string() }) });
const Answered = z.object({ run: z.object({ id: z.string() }) });
const Decided = z.object({
  decided: z.array(z.object({ id: z.string() })),
  failed: z.array(z.object({ id: z.string(), message: z.string() })),
});

/** What the view says when the back office's reply doesn't show the item saved. */
export const UNCONFIRMED = "The Mirror didn't confirm it saved. Check your page before trying again.";

export type Outcome = { saved: true } | { saved: false; message: string };

const textOf = (result: CallResult) => result.content?.find((part) => part.type === "text")?.text ?? "";

/** The JSON a result carries: its structured content, else its text read as JSON; undefined when neither is. */
function payload(result: CallResult): unknown {
  if (result.structuredContent !== undefined) return result.structuredContent;
  try {
    return JSON.parse(textOf(result));
  } catch {
    return undefined;
  }
}

/** The reason a call failed, in the back office's words when it gave some. */
export function failureOf(result: CallResult): string {
  const parsed = Failure.safeParse(payload(result));
  if (parsed.success) return parsed.data.error.message;
  return textOf(result) || "It didn't save.";
}

/** answer_run's result: saved when it returns that run. */
export function answerOutcome(result: CallResult, id: string): Outcome {
  if (result.isError) return { saved: false, message: failureOf(result) };
  const answered = Answered.safeParse(payload(result));
  return answered.success && answered.data.run.id === id ? { saved: true } : { saved: false, message: UNCONFIRMED };
}

/** decide_inbox's result: saved when that item is among those decided; its own refusal when it failed. */
export function decideOutcome(result: CallResult, id: string): Outcome {
  if (result.isError) return { saved: false, message: failureOf(result) };
  const decided = Decided.safeParse(payload(result));
  if (!decided.success) return { saved: false, message: UNCONFIRMED };
  if (decided.data.decided.some((item) => item.id === id)) return { saved: true };
  return { saved: false, message: decided.data.failed.find((f) => f.id === id)?.message ?? UNCONFIRMED };
}
