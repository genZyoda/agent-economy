// Reads the owner page and its More page as the browser does: GET
// /v1/pages/front and /v1/pages/more with the session cookie, parsed with the
// schema the page itself parses with.
import assert from "node:assert/strict";
import { FrontPageViewSchema, type FrontPageView } from "../../worker/src/models/front-page.ts";
import { MorePageViewSchema, type MorePageView } from "../../worker/src/models/more-page.ts";
import { origin, type TestWorker } from "./worker-harness.ts";

export async function frontPage(w: TestWorker, cookie: string, headers: Record<string, string> = {}): Promise<FrontPageView> {
  const response = await w.request("/v1/pages/front", { headers: { cookie, accept: "application/json", ...headers } });
  assert.equal(response.status, 200);
  return FrontPageViewSchema.parse(await response.json());
}

export async function morePage(w: TestWorker, cookie: string, log?: string): Promise<MorePageView> {
  const response = await w.request(`/v1/pages/more${log ? `?log=${encodeURIComponent(log)}` : ""}`, {
    headers: { cookie, accept: "application/json" },
  });
  assert.equal(response.status, 200);
  return MorePageViewSchema.parse(await response.json());
}

/** Everything the owner page would show, as one string, for checks that only care that some words are there. */
export const frontText = async (w: TestWorker, cookie: string) => JSON.stringify(await frontPage(w, cookie));

/** Everything the More page would show, as one string. */
export const moreText = async (w: TestWorker, cookie: string, log?: string) => JSON.stringify(await morePage(w, cookie, log));

/** The items of a part of the page that loaded; fails the test if it didn't. */
export function loadedValue<T>(part: { ok: true; value: T } | { ok: false; message: string }): T {
  assert.ok(part.ok, part.ok ? "" : part.message);
  return part.value;
}

/** A JSON write from the page: the session cookie, and this Worker's Origin unless a test says otherwise. */
export const pagePost = (w: TestWorker, cookie: string, path: string, body: unknown = {}, headers: Record<string, string> = { origin }) =>
  w.request(path, {
    method: "POST",
    headers: { cookie, "content-type": "application/json", accept: "application/json", ...headers },
    body: JSON.stringify(body),
  });
