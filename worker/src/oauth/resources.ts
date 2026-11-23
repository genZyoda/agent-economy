import type { Env } from "../env.ts";

// Each protected resource has one canonical identifier; tokens are bound to it.
export const MCP_RESOURCE_PATH = "/mcp";
export const REST_RESOURCE_PATH = "/v1";
export const mcpResource = (env: Pick<Env, "ORIGIN">) => `${env.ORIGIN}${MCP_RESOURCE_PATH}`;
export const restResource = (env: Pick<Env, "ORIGIN">) => `${env.ORIGIN}${REST_RESOURCE_PATH}`;
export const resourceMetadataUrl = (env: Pick<Env, "ORIGIN">, resourcePath: string) =>
  `${env.ORIGIN}/.well-known/oauth-protected-resource${resourcePath}`;
