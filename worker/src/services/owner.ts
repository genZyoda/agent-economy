// The owner endpoints: what `npm run setup` (or the owner, by hand) does with
// the owner key. Each takes `Authorization: Owner <key>` and nothing else.
import { z } from "@hono/zod-openapi";
import { ownerOnly } from "../ops/core.ts";
import { KIT_SCOPES } from "../ops/permissions.ts";
import { KIT_TOKEN_TTL_MS, LOGIN_LINK_TTL_MS, newKitToken, randomHexToken, sha256Hex } from "../models/tokens.ts";
import { op } from "./kit.ts";

const ownerKey = ownerOnly({ permissions: ["owner:manage"], http: ["owner_key"] });

export const issueKitToken = op.define({
  id: "owner.kitToken",
  description:
    "Issue a kit token for one machine: a bearer token limited to mirror:read and mirror:write, valid for 365 days. " +
    "Issuing a new token for the same label revokes the previous one. The token is shown once; only its hash is stored.",
  input: z.object({
    label: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[^\p{Cc}]+$/u, "Use a short name without control characters, such as this machine's hostname.")
      .describe("Which machine this token is for, e.g. its hostname."),
    restOnly: z
      .boolean()
      .default(false)
      .describe("Limit the token to the /v1 REST API, so MCP refuses it: for a client such as the desktop app, not an assistant."),
  }),
  output: z.object({
    accessToken: z.string(),
    expiresAt: z.number().int().describe("Milliseconds since the Unix epoch."),
    scopes: z.array(z.enum(KIT_SCOPES)),
  }),
  auth: ownerKey,
  changes: ["connections"],
  http: { method: "POST", path: "/v1/owner/kit-token", body: ["label", "restOnly"] },
  async execute({ input, repos }) {
    const accessToken = newKitToken();
    const createdAt = Date.now();
    const expiresAt = createdAt + KIT_TOKEN_TTL_MS;
    await repos.ownerAccess.issueKitToken({
      id: crypto.randomUUID(),
      label: input.label,
      tokenHash: await sha256Hex(accessToken),
      scopes: KIT_SCOPES.join(" "),
      createdAt,
      expiresAt,
      restOnly: input.restOnly,
    });
    return { accessToken, expiresAt, scopes: [...KIT_SCOPES] };
  },
});

export const createLoginLink = op.define({
  id: "owner.loginLink",
  description: "A single-use link, valid for 10 minutes, that signs a browser in to the approval page for 30 days.",
  input: z.object({}),
  output: z.object({ url: z.string(), expiresAt: z.number().int().describe("Milliseconds since the Unix epoch.") }),
  auth: ownerKey,
  changes: [],
  http: { method: "POST", path: "/v1/owner/login-link" },
  async execute({ repos }) {
    const token = randomHexToken();
    const expiresAt = Date.now() + LOGIN_LINK_TTL_MS;
    await repos.ownerAccess.createLoginLink(await sha256Hex(token), expiresAt);
    return { url: `${repos.origin}/login/link?token=${token}`, expiresAt };
  },
});

export const ownerOperations = [issueKitToken, createLoginLink];
