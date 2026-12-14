// The desktop app's pass: what lets the owner Approve, Deny and answer runs
// from Life Journey without the app ever holding the owner key. Setup mints it
// with the owner key it holds in memory (owner.appPass); the app can mint a new
// one itself from an approval-page session the owner just signed in to
// (connections.appPass), so a lost or revoked pass costs one sign-in at most.
// The pass opens only APP_PASS_OPERATIONS (ops/permissions.ts): it mints
// nothing, connects nothing and changes no setting. The owner sees each pass in
// Connections on the approval page and can revoke it there (connections.revoke).
import { z } from "@hono/zod-openapi";
import { ownerOnly } from "../ops/core.ts";
import { newAppPass, sha256Hex } from "../models/tokens.ts";
import type { Repos } from "../repos.ts";
import { op } from "./kit.ts";

const Label = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\p{Cc}]+$/u, "Use a short name without control characters, such as this Mac's hostname.")
  .describe("Which Mac this pass is for, e.g. its hostname.");

const Issued = z.object({
  pass: z.string().describe("The pass, shown once; only its hash is stored."),
  id: z.string(),
  label: z.string(),
});

const ISSUE_NOTE =
  "Issue the desktop app's pass for one Mac: it can only Approve or Deny inbox items and answer runs, as the owner pressed them " +
  "in the app. It can't mint keys or tokens, connect machines or change settings. Issuing a pass for the same label revokes the " +
  "previous one; it lasts until revoked on the approval page or the owner key is replaced.";

async function issue(repos: Repos, label: string) {
  const pass = newAppPass();
  const id = crypto.randomUUID();
  await repos.ownerAccess.issueAppPass({ id, label, tokenHash: await sha256Hex(pass), createdAt: Date.now() });
  return { pass, id, label };
}

export const issueAppPassWithKey = op.define({
  id: "owner.appPass",
  description: `${ISSUE_NOTE} Setup calls it with the owner key.`,
  input: z.object({ label: Label }),
  output: Issued,
  auth: ownerOnly({ permissions: ["owner:manage"], http: ["owner_key"] }),
  changes: ["connections"],
  http: { method: "POST", path: "/v1/owner/app-pass", body: ["label"] },
  async execute({ input, repos }) {
    return issue(repos, input.label);
  },
});

export const issueAppPassFromSession = op.define({
  id: "connections.appPass",
  description: `${ISSUE_NOTE} The desktop app calls it from an approval-page session the owner signed in to, when it has no pass.`,
  input: z.object({ label: Label }),
  output: Issued,
  auth: ownerOnly({ permissions: ["connections:write"], http: ["session"] }),
  changes: ["connections"],
  http: { method: "POST", path: "/v1/connections/app-pass", body: ["label"] },
  async execute({ input, repos }) {
    return issue(repos, input.label);
  },
});

export const appPassStatus = op.define({
  id: "app.passStatus",
  description: "Whether the desktop app's pass still works. Answers only to the pass itself.",
  input: z.object({}),
  output: z.object({ ok: z.literal(true), label: z.string() }),
  auth: ownerOnly({ permissions: ["mirror:read"], http: ["app_pass"] }),
  http: { method: "GET", path: "/v1/app-pass" },
  async execute({ actor }) {
    return { ok: true as const, label: (actor.clientId ?? "").replace(/^app:/, "") };
  },
});

export const appPassOperations = [issueAppPassWithKey, issueAppPassFromSession, appPassStatus];
