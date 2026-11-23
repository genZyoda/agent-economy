import { z } from "zod";

/** HTTP payloads are untrusted, even when a test server produced them. */
export async function readJson<T extends z.ZodType>(response: { json(): Promise<unknown> }, schema: T): Promise<z.output<T>> {
  return schema.parse(await response.json());
}
export function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected fixture value was missing");
  return value;
}
const ErrorDetails = z
  .object({ currentVersion: z.number().optional(), issues: z.array(z.object({ path: z.string(), message: z.string() })).optional() })
  .optional();
export const ApiError = z.object({ error: z.object({ code: z.string(), message: z.string(), details: ErrorDetails }) });
export const errorBody = (body: unknown) => ApiError.parse(body).error;
export const TokenResult = z.object({
  access_token: z.string(),
  token_type: z.string(),
  expires_in: z.number(),
  scope: z.string(),
  refresh_token: z.string().optional(),
});
export const RegisteredClient = z.object({ client_id: z.string() });
export const OpenApi = z.object({
  paths: z.record(z.string(), z.record(z.string(), z.object({ operationId: z.string().optional() }).passthrough())),
});
export const ProtectedResource = z.object({ resource: z.string(), authorization_servers: z.array(z.string()) });
export const AuthorizationServer = z.object({
  issuer: z.string(),
  authorization_endpoint: z.string(),
  token_endpoint: z.string(),
  scopes_supported: z.array(z.string()),
  code_challenge_methods_supported: z.array(z.string()),
});
export { listConnections } from "../../worker/src/services/connections.ts";
