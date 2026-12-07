// Talking a brief through with Employee 0 while catching up. When the owner's
// agent app takes prompt links (T3 Code), an answer typed in a brief goes
// straight into that brief's own thread, where the agent that wrote it picks
// it up now, not at the next brief. A brief with no thread yet starts one,
// and that thread is asked to link itself to the brief's run so the next
// answers land in the same conversation. The owner presses send; the app
// runs nothing. Pure, tested.

import { withAttachments } from "./attachments.ts";
import { PROMPT_MAX, t3PromptLink } from "./doit.ts";
import { planDay, quoteBlock, type Reply } from "./replies.ts";

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** The brief the answer is about, as the window shows it. */
export interface BriefRef {
  title: string;
  runId: string;
  threadUrl?: string;
}

/** What the owner said, as a message in the conversation. */
export function answerMessage(reply: Reply): string {
  if (reply.kind === "plan")
    return `${reply.text}\n\n(My answer to "${oneLine(reply.question)}". Keep it as my plan for ${planDay(reply.slot, reply.day)}, where my routines read it.)`;
  if (reply.kind === "journal" && reply.free)
    return `${reply.text}\n\n(Free writing for this brief's ${reply.slot === "night" ? "check-in" : "journal"}, not an answer to one of its questions. Keep it with the ${reply.slot === "night" ? "check-in" : "journal"}.)`;
  if (reply.kind === "journal")
    return `${reply.text}\n\n(My answer to "${oneLine(reply.question)}". Keep it with this brief's ${reply.slot === "night" ? "check-in" : "journal"}.)`;
  if (reply.kind === "comments")
    return [`Comments on my ${reply.slot} brief:`, ...reply.comments.map((c) => `${quoteBlock(c.quote)}\n\n${c.text}`)].join("\n\n");
  return `${reply.lean === "more" ? "More" : "Less"} like reading ${reply.n}, "${oneLine(reply.title)}"${reply.text ? `: ${reply.text}` : "."}`;
}

/** The first message of a new conversation about a brief that has no thread yet. */
export function openingMessage(brief: BriefRef, reply: Reply): string {
  return [
    `I'm catching up on my ${reply.slot} brief, "${oneLine(brief.title)}" (run ${brief.runId}). Talk it through with me as Employee 0: answer, act on what I say, and ask if something's unclear.`,
    `If you can, link this thread to run ${brief.runId} (a link-only run update) so my next answers from the brief come here.`,
    "",
    answerMessage(reply),
  ].join("\n");
}

/**
 * T3 Code's thread link, t3-thread://v2/<environment>/<thread>, as the
 * deep link T3 Code opens: t3code://threads/<environment>/<thread>. The app
 * registers only its t3code scheme with macOS, so a t3-thread:// link handed
 * to the system opens nothing. Undefined for anything that isn't one.
 */
function threadDeepLink(threadUrl: string): URL | undefined {
  let u: URL;
  try {
    u = new URL(threadUrl);
  } catch {
    return undefined;
  }
  if (u.protocol !== "t3-thread:" || u.search || u.hash) return undefined;
  const parts = [u.host, ...u.pathname.split("/")].filter(Boolean);
  const [version, env, thread] = parts;
  // Ids as T3 Code gives them; some keep a `%3A` (encoded once more in the link, as T3 Code's own links do).
  const id = /^[A-Za-z0-9_.:%-]{1,200}$/;
  if (parts.length !== 3 || version !== "v2" || !env || !thread || !id.test(env) || !id.test(thread)) return undefined;
  // Each id is encoded once, as T3 Code's own links do, so an id that keeps a `%3A` reaches the same thread.
  return new URL(`t3code://threads/${encodeURIComponent(env)}/${encodeURIComponent(thread)}`);
}

/** t3-thread://v2/<environment>/<thread> to the link that opens it in T3 Code; undefined for anything else. */
export function threadOpenLink(threadUrl: string): string | undefined {
  return threadDeepLink(threadUrl)?.toString();
}

/** t3-thread://v2/<environment>/<thread> to the thread's prompt link; undefined for anything else. */
export function threadPromptLink(threadUrl: string, prompt: string): string | undefined {
  const link = threadDeepLink(threadUrl);
  if (!link) return undefined;
  link.searchParams.set("prompt", clip(prompt, PROMPT_MAX));
  return link.toString();
}

/** Where an answer goes: into the brief's thread, or a new conversation about the brief, with its images' paths. */
export function conversationLink(brief: BriefRef, reply: Reply, images: readonly string[] = []): { link: string; into: "thread" | "new" } {
  const existing = brief.threadUrl ? threadPromptLink(brief.threadUrl, fitWithAttachments(answerMessage(reply), images)) : undefined;
  if (existing) return { link: existing, into: "thread" };
  return { link: t3PromptLink(fitWithAttachments(openingMessage(brief, reply), images)), into: "new" };
}

/** The message and its images' paths within a prompt link's length: the words are shortened, never the paths after them. */
export function fitWithAttachments(message: string, images: readonly string[]): string {
  const block = withAttachments("", images);
  const room = PROMPT_MAX - (block ? block.length + 2 : 0);
  return withAttachments(clip(message.trim(), Math.max(0, room)), images);
}

/**
 * What the owner said, out of a message the app wrapped for the agent: the
 * opening lines and the closing "(My answer to …)" are instructions for the
 * agent, not words to show back. `note` says what it answered, when it did.
 */
export function ownerWords(message: string): { text: string; note?: string } {
  let text = message.trim();
  const doIt = /^Do this task from my planner for me[^\n]*\n[\s\S]*?^- Task: (.+)$/m.exec(text);
  if (doIt?.[1]) return { text: doIt[1].trim(), note: "Do it" };
  // The opening of a new conversation about a brief: two lines of instructions, then the answer.
  text = text.replace(/^I'm catching up on my (?:morning|night) brief, [^\n]*\nIf you can, link this thread to run [^\n]*\n+/, "");
  const tail = /\n*\((My answer to "([\s\S]*?)"\.[^()]*|Free writing for this brief's (journal|check-in)[^()]*)\)\s*$/.exec(text);
  if (!tail) return { text };
  const words = text.slice(0, tail.index).trim();
  const note = tail[2] ? `Answer to “${tail[2]}”` : `Free writing for the ${tail[3] ?? "journal"}`;
  return { text: words || text, note };
}
