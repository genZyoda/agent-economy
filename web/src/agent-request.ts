// The one request an agent may have in front of the owner at a time, from the
// page's WebMCP tools (webmcp.ts): an acting tool asks, the confirmation shows
// on the page (agent-confirm.tsx), and only the owner's own press on Confirm
// lets the tool send its request. Cancel, a second request while one waits,
// or the agent withdrawing it all end with nothing sent.
import { useSyncExternalStore } from "react";
import type { Confirmation } from "../../worker/src/models/webmcp.ts";

export type OwnerAnswer = "confirmed" | "declined" | "busy" | "cancelled";

interface Pending {
  confirmation: Confirmation;
  finish: (answer: OwnerAnswer) => void;
}

/** What became of the last request the owner confirmed, kept on the page until they dismiss it or another arrives. */
export interface Outcome {
  title: string;
  text: string;
  ok: boolean;
}

let pending: Pending | null = null;
/** How many requests have been put in front of the owner; a result shows only for the newest. */
let asked = 0;
let outcome: Outcome | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

/** Puts a confirmation in front of the owner and waits for their press; `signal` lets the agent withdraw it. */
export function askOwner(confirmation: Confirmation, signal?: AbortSignal): Promise<{ answer: OwnerAnswer; ticket: number }> {
  if (pending) return Promise.resolve({ answer: "busy", ticket: 0 });
  if (signal?.aborted) return Promise.resolve({ answer: "cancelled", ticket: 0 });
  const ticket = ++asked;
  return new Promise((resolve) => {
    const mine: Pending = {
      confirmation,
      finish: (answer) => {
        if (pending !== mine) return;
        pending = null;
        signal?.removeEventListener("abort", withdraw);
        changed();
        resolve({ answer, ticket });
      },
    };
    const withdraw = () => mine.finish("cancelled");
    signal?.addEventListener("abort", withdraw, { once: true });
    pending = mine;
    outcome = null;
    changed();
  });
}

/** The owner's press on the confirmation showing now. */
export function answerOwner(confirmed: boolean): void {
  pending?.finish(confirmed ? "confirmed" : "declined");
}

/** Shows what became of a confirmed request: done, or why it didn't go through. */
export function showOutcome(next: Outcome, ticket: number): void {
  // A slow send finishing after a newer request was asked never covers that newer one's result.
  if (ticket !== asked) return;
  outcome = next;
  changed();
}

export function dismissOutcome(): void {
  outcome = null;
  changed();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const current = () => pending?.confirmation ?? null;

/** The confirmation showing now, if any. (The page is never rendered on a server; tests render it on Node with the same snapshot.) */
export const useAgentRequest = (): Confirmation | null => useSyncExternalStore(subscribe, current, current);

const currentOutcome = () => outcome;

/** What became of the last confirmed request, while it shows. */
export const useAgentOutcome = (): Outcome | null => useSyncExternalStore(subscribe, currentOutcome, currentOutcome);
