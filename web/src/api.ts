// The front page's only ways to reach the Worker: read the page
// (GET /v1/pages/front, and /v1/pages/more for the More page) and the owner's actions, each a generated /v1 route
// that accepts only this page's session cookie and, for writes, only this
// Worker's Origin (which the browser sets on every same-origin POST). Every
// response is parsed before the page uses it: the page shows text the Worker
// worked out, never anything it guesses.
import "./zod-config.ts";
import { z } from "zod";
import { decisionError, TIME_ZONE_HEADER } from "../../worker/src/models/approval.ts";
import { FrontPageViewSchema, type FrontPageView } from "../../worker/src/models/front-page.ts";
import { MorePageViewSchema, type MorePageView } from "../../worker/src/models/more-page.ts";
import { ViewPageViewSchema, type ViewPageView } from "../../worker/src/models/view-page.ts";
import type { MemoryLogOp, Reaction } from "../../worker/src/models/mirror.ts";

/** What went wrong, in the owner's words, and whether reloading the page is the fix. */
export class ActionError extends Error {
  readonly refresh: boolean;
  readonly signedOut: boolean;
  constructor(message: string, { refresh = false, signedOut = false } = {}) {
    super(message);
    this.name = "ActionError";
    this.refresh = refresh;
    this.signedOut = signedOut;
  }
}

const ErrorBody = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

async function failure(response: Response): Promise<ActionError> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Not JSON: a proxy's page, or the network. Said plainly below.
  }
  const parsed = ErrorBody.safeParse(body);
  if (!parsed.success) return new ActionError("That didn't save. Try again.");
  const { message, refresh } = decisionError(parsed.data.error);
  return new ActionError(message, { refresh, signedOut: parsed.data.error.code === "unauthenticated" });
}

async function send(path: string, init: RequestInit): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(path, { ...init, credentials: "same-origin", cache: "no-store", redirect: "error" });
  } catch {
    throw new ActionError("Couldn't reach your back office. Check your connection and try again.");
  }
  if (!response.ok) throw await failure(response);
  return response;
}

/** The browser's own time zone, so times read in the owner's zone on a copy that wasn't set to one. */
const zoneHeader = (): Record<string, string> => {
  try {
    return { [TIME_ZONE_HEADER]: Intl.DateTimeFormat().resolvedOptions().timeZone };
  } catch {
    return {};
  }
};

const SHAPE_PROBLEM = "The page came back in a shape it can't show. Reload, or deploy again if it keeps happening.";

/** Everything the owner page shows: what needs the owner, what was done, the briefs. */
export async function readFrontPage(signal?: AbortSignal): Promise<FrontPageView> {
  const response = await send("/v1/pages/front", { method: "GET", signal, headers: { accept: "application/json", ...zoneHeader() } });
  const parsed = FrontPageViewSchema.safeParse(await response.json());
  if (!parsed.success) throw new ActionError(SHAPE_PROBLEM);
  return parsed.data;
}

/** Everything the More page shows, with the memory log filtered to one kind of entry when one is chosen. */
export async function readMorePage(log: MemoryLogOp | undefined, signal?: AbortSignal): Promise<MorePageView> {
  const query = log ? `?log=${encodeURIComponent(log)}` : "";
  const response = await send(`/v1/pages/more${query}`, {
    method: "GET",
    signal,
    headers: { accept: "application/json", ...zoneHeader() },
  });
  const parsed = MorePageViewSchema.safeParse(await response.json());
  if (!parsed.success) throw new ActionError(SHAPE_PROBLEM);
  return parsed.data;
}

/** One of the owner's own views, with what its parts show. */
export async function readViewPage(name: string, signal?: AbortSignal): Promise<ViewPageView> {
  const response = await send(`/v1/pages/view/${encodeURIComponent(name)}`, {
    method: "GET",
    signal,
    headers: { accept: "application/json", ...zoneHeader() },
  });
  const parsed = ViewPageViewSchema.safeParse(await response.json());
  if (!parsed.success) throw new ActionError(SHAPE_PROBLEM);
  return parsed.data;
}

const post = (path: string, body: Record<string, unknown> = {}) =>
  send(path, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) });

const id = (value: string) => encodeURIComponent(value);

/** The owner's actions. Each resolves once the Worker saved it, or throws an ActionError saying why not. */
export const actions = {
  decideInbox: async (input: { id: string; decision: "approve" | "reject"; note: string }) => {
    await post(`/v1/mirror/inbox/${id(input.id)}/decision`, { decision: input.decision, note: input.note.trim() || undefined });
  },
  answerRun: async (input: { id: string; decision: string; expectedUpdatedAt: string }) => {
    await post(`/v1/mirror/runs/${id(input.id)}/decision`, { decision: input.decision, expectedUpdatedAt: input.expectedUpdatedAt });
  },
  react: async (input: { id: string; reaction: Reaction; itemKey: string | null }) => {
    await post(`/v1/mirror/briefs/${id(input.id)}/react`, { reaction: input.reaction, itemKey: input.itemKey ?? undefined });
  },
  undoChange: async (input: { id: string }) => {
    await post(`/v1/mirror/memory-changes/${id(input.id)}/undo`);
  },
  undoDefinition: async (input: { id: string }) => {
    await post(`/v1/mirror/definition-changes/${id(input.id)}/undo`);
  },
  commentOnDraft: async (input: { id: string; body: string; version: number }) => {
    await post(`/v1/mirror/drafts/${id(input.id)}/comments`, { body: input.body.trim(), version: input.version });
  },
  undoViewChange: async (input: { id: string }) => {
    await post(`/v1/mirror/view-changes/${id(input.id)}/undo`);
  },
  revokeConnection: async (input: { id: string }) => {
    await post(`/v1/connections/${id(input.id)}/revoke`);
  },
};
