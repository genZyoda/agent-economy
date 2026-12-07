// The chat as the window draws it, from what T3 Code shows plus what the
// owner has sent that T3 Code doesn't show yet. A sent message stays on
// screen, in order, until T3 Code has it, so nothing the owner sent blinks
// out between a send and the next poll; the session reads as working until
// the agent has answered. Consecutive agent messages read as one reply. Pure,
// tested.

import { splitAttachments } from "./attachments.ts";
import { ownerWords } from "./conversation.ts";
import type { SessionState, SessionView } from "./sessions.ts";

/** A message the owner sent from here, until T3 Code shows it. */
export interface Pending {
  text: string;
  /** When it was sent (ms). */
  at: number;
  /** How many of the owner's messages with these words T3 Code already showed when it was sent. */
  prior: number;
}

export interface ChatEntry {
  role: "you" | "agent";
  /** The words: the owner's as typed, the agent's as Markdown. */
  text: string;
  /** For the owner's: what it answered ("Answer to …"). */
  note?: string;
  /** For the owner's: the file names of the images it carried. */
  images?: string[];
  /** Sent from here and not shown by T3 Code yet. */
  pending?: boolean;
  /** The agent's reply still arriving. */
  streaming?: boolean;
}

/** How long a sent message waits to show up in T3 Code before the app stops holding it. */
export const PENDING_MS = 120_000;

const norm = (s: string) => ownerWords(s).text.replace(/\s+/g, " ").trim();

const shownCount = (view: SessionView | undefined, key: string) =>
  (view?.messages ?? []).filter((m) => m.role === "you" && norm(m.text) === key).length;

/** A message the owner is sending now, with what T3 Code already shows of the same words. */
export function pendingFor(view: SessionView | undefined, text: string, now: number): Pending {
  return { text, at: now, prior: shownCount(view, norm(text)) };
}

/**
 * Which pending messages T3 Code doesn't show yet. A message counts as shown
 * only when a copy appears beyond those already there when it was sent, so
 * repeating an earlier "yes" waits for the new one, and sending the same
 * words twice keeps the second until it's there too.
 */
export function stillPending(view: SessionView | undefined, pending: readonly Pending[], now: number): Pending[] {
  const taken = new Map<string, number>();
  return pending.filter((p) => {
    const k = norm(p.text);
    const used = taken.get(k) ?? 0;
    if (shownCount(view, k) > p.prior + used) {
      taken.set(k, used + 1);
      return false;
    }
    return now - p.at < PENDING_MS;
  });
}

/** The session's state with what's pending: a message not yet answered means it's working. */
export function chatState(view: SessionView, pending: readonly Pending[]): SessionState {
  if (pending.length) return "working";
  const last = view.messages.at(-1);
  // Right after a send, T3 Code can show the owner's message before it marks the thread busy.
  if (last?.role === "you" && view.state === "done") return "working";
  return view.state;
}

/** The owner's message as drawn: their words, what it answered, and the images it carried. */
function yours(message: string): ChatEntry {
  const { text, images } = splitAttachments(message);
  return { role: "you", ...ownerWords(text), ...(images.length ? { images } : {}) };
}

/** The entries to draw, oldest first. */
export function chatEntries(view: SessionView, pending: readonly Pending[]): ChatEntry[] {
  const out: ChatEntry[] = [];
  for (const m of view.messages) {
    const prev = out.at(-1);
    if (m.role === "agent" && prev?.role === "agent") {
      prev.text = `${prev.text}\n\n${m.text}`;
      continue;
    }
    if (m.role === "agent") out.push({ role: "agent", text: m.text });
    else out.push(yours(m.text));
  }
  // The last reply may still be arriving while T3 Code says the thread is busy.
  const last = out.at(-1);
  if (view.state === "working" && last?.role === "agent") last.streaming = true;
  for (const p of pending) out.push({ ...yours(p.text), pending: true });
  return out;
}
