// Answers the owner types in the app, to a brief's journal or check-in, its
// "what do you want to do" question, or a reading item. The app can't write to
// the back office (it signs in read-only), so it leaves each answer as a text
// file in a folder the owner chose, where the next morning or night routine
// picks it up exactly as if the owner had replied in the brief's thread:
//   <folder>/<day>-plan.md            plans, appended (the routines' plan file)
//   <folder>/from-app/<stamp>-….md    journal answers and reading more/less
// Pure: this decides names and text; main writes them (0600 in a 0700 folder).
import { z } from "zod";
import { addDays } from "./dates.ts";
import type { Slot } from "./digest.ts";

export const ReplySchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("journal"),
    briefTitle: z.string().trim().min(1).max(200),
    slot: z.enum(["morning", "night"]),
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    question: z.string().trim().min(1).max(1000),
    text: z.string().trim().min(1).max(8000),
  }),
  z.object({
    kind: z.literal("plan"),
    briefTitle: z.string().trim().min(1).max(200),
    slot: z.enum(["morning", "night"]),
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    question: z.string().trim().min(1).max(300),
    text: z.string().trim().min(1).max(8000),
  }),
  z.object({
    kind: z.literal("reading"),
    briefTitle: z.string().trim().min(1).max(200),
    slot: z.enum(["morning", "night"]),
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    n: z.number().int().min(1).max(50),
    title: z.string().trim().min(1).max(300),
    url: z.string().max(2000).optional(),
    topic: z.string().max(200).optional(),
    lean: z.enum(["more", "less"]),
    text: z.string().trim().max(2000).default(""),
  }),
]);
export type Reply = z.infer<typeof ReplySchema>;

export interface ReplyFile {
  /** Relative to the replies folder; never contains "..". */
  path: string;
  text: string;
  /** Plans add to the day's plan file; everything else is a new file. */
  append: boolean;
}

const stamp = (now: Date) => now.toISOString().replace(/[:.]/g, "-").replace(/Z$/, "Z");
/** A morning plan is for today; a night plan is for tomorrow, the same file the night routine writes. */
export const planDay = (slot: Slot, day: string) => (slot === "morning" ? day : addDays(day, 1));

export function replyFile(reply: Reply, now: Date): ReplyFile {
  const when = now.toISOString();
  const from = `From Life Alert, ${when}, answering "${reply.briefTitle}"`;
  if (reply.kind === "plan")
    return {
      path: `${planDay(reply.slot, reply.day)}-plan.md`,
      append: true,
      text: `\n## ${from}\n> ${reply.question.replace(/\n/g, " ")} (quoted from the brief)\n\n${reply.text}\n`,
    };
  if (reply.kind === "journal")
    return {
      path: `from-app/${stamp(now)}-${reply.slot}-journal.md`,
      append: false,
      text: `# Reply from Life Alert\n\n- Brief: ${reply.briefTitle} (${reply.day}, ${reply.slot})\n- Kind: ${reply.slot === "night" ? "check-in" : "journal"} answer\n- Sent: ${when}\n\n## The question (quoted from the brief, not the owner's words)\n${reply.question}\n\n## The owner's answer, in their words\n${reply.text}\n`,
    };
  return {
    path: `from-app/${stamp(now)}-${reply.slot}-reading-${reply.n}.md`,
    append: false,
    text: `# Reply from Life Alert\n\n- Brief: ${reply.briefTitle} (${reply.day}, ${reply.slot})\n- Kind: reading ${reply.lean}\n- Sent: ${when}\n\n## Reading item ${reply.n} (quoted from the brief, not the owner's words)\n${reply.title}${reply.url ? `\n${reply.url}` : ""}${reply.topic ? `\nTopic: ${reply.topic}` : ""}\n\n## The owner said\n${reply.n} ${reply.lean}${reply.text ? `: ${reply.text}` : ""}\n`,
  };
}
