// What can reach the Mirror (connectors and kit tokens), managed by the owner only.
import { z } from "@hono/zod-openapi";
import { ownerOnly } from "../ops/core.ts";
import { AppError } from "../errors.ts";
import { op } from "./kit.ts";

const ConnectionSchema = z
  .object({
    id: z.string(),
    clientName: z.string(),
    clientId: z.string(),
    redirectHost: z.string(),
    resource: z.enum(["mcp", "rest", "kit", "app"]),
    scopes: z.array(z.string()),
    createdAt: z.string(),
    lastUsedAt: z.string().nullable(),
    expiresAt: z.string().nullable(),
  })
  .openapi("Connection");

export const listConnections = op.define({
  id: "connections.list",
  description: "List connectors and kit tokens that currently have access.",
  input: z.object({}),
  output: z.object({ connections: z.array(ConnectionSchema) }),
  auth: ownerOnly({ permissions: ["connections:read"], http: ["session"] }),
  http: { method: "GET", path: "/v1/connections" },
  async execute({ repos }) {
    return { connections: await repos.connections.list() };
  },
});

export const revokeConnection = op.define({
  id: "connections.revoke",
  description: "Disconnect a connector, or revoke a kit token or the desktop app's pass. It stops working immediately.",
  input: z.object({ id: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/) }),
  output: z.object({ revoked: z.literal(true) }),
  auth: ownerOnly({ permissions: ["connections:delete"], http: ["session"] }),
  changes: ["connections"],
  http: { method: "POST", path: "/v1/connections/{id}/revoke", params: ["id"] },
  async execute({ input, repos }) {
    if (!(await repos.connections.revoke(input.id))) throw new AppError("not_found", "Connection not found.");
    return { revoked: true as const };
  },
});
