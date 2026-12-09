// This Mac's pass: the one credential the app holds that can decide, and all it
// can do is the owner's Approve, Deny and run answers (the back office refuses
// it everywhere else). Setup puts it in tokens.json; when it is missing or the
// owner switched it off, the app falls back to the approval page's own sign-in
// (main/approval.ts) and, once the owner is signed in there, asks for a new
// pass through that session so the next decision needs no sign-in. Main sends
// only what the owner pressed, for an item as main last read it, once: nothing
// here retries. The pass never reaches the renderer, a log or a URL.
import { hostname } from "node:os";
import { z } from "zod";
import {
  decisionBody,
  decisionOutcome,
  decisionUrl,
  NOT_SAVED,
  passIssueUrl,
  runAnswerBody,
  runAnswerOutcome,
  runAnswerUrl,
  type DecideAsk,
  type DecideOutcome,
  type RunAnswerOutcome,
} from "../shared/decide.ts";
import { approvalSignedIn, sessionPost } from "./approval.ts";
import { tokens, PASS_PATTERN } from "./store.ts";

const TIMEOUT_MS = 15_000;

async function postWithPass(pass: string, url: string, body: string): Promise<{ status: number; body: unknown } | undefined> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${pass}` },
      body,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return undefined;
  }
  let parsed: unknown = null;
  try {
    parsed = await response.json();
  } catch {
    // Not JSON: the outcome readers say so plainly.
  }
  return { status: response.status, body: parsed };
}

/** The owner's Approve or Deny with this Mac's pass. A pass the back office no longer takes is forgotten (signedOut). */
export async function decideWithPass(origin: string, pass: string, ask: DecideAsk): Promise<DecideOutcome> {
  const answered = await postWithPass(pass, decisionUrl(origin, ask.id), decisionBody(ask));
  if (!answered) return { ok: false, message: `${NOT_SAVED} Couldn't reach your back office.` };
  const out = decisionOutcome(ask, answered.status, answered.body);
  if (out.signedOut) tokens.setPass(undefined);
  return out;
}

/** The owner's answer to one run with this Mac's pass, for the run as main last read it. */
export async function answerWithPass(
  origin: string,
  pass: string,
  id: string,
  answer: string,
  expectedUpdatedAt: string,
): Promise<RunAnswerOutcome> {
  const answered = await postWithPass(pass, runAnswerUrl(origin, id), runAnswerBody(answer, expectedUpdatedAt));
  if (!answered) return { ok: false, message: "Didn't send: couldn't reach your back office. Your answer is still here." };
  const out = runAnswerOutcome(answered.status, answered.body);
  if (out.signedOut) tokens.setPass(undefined);
  return out;
}

const Issued = z.object({ pass: z.string().regex(PASS_PATTERN) });

/**
 * After the owner signed in on the approval page in this app run: asks, through that session, for this Mac's pass, so
 * the next Approve, Deny or answer needs no sign-in. Quiet on failure (the session still decides for this app run).
 */
export async function keepPassFromSession(origin: string): Promise<void> {
  if (tokens.pass(origin) || !approvalSignedIn()) return;
  const answered = await sessionPost(origin, passIssueUrl(origin), JSON.stringify({ label: hostname().slice(0, 80) || "this Mac" }));
  const parsed = Issued.safeParse(answered?.body);
  if (answered?.status === 200 && parsed.success) tokens.setPass({ token: parsed.data.pass, origin });
}
