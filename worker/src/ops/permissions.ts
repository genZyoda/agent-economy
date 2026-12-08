// The complete permission catalogue. OAuth scopes use the same strings, so a
// grant can never name a permission the registry does not know about.
export const PERMISSIONS = [
  "mirror:read",
  "mirror:write",
  "mirror:delete",
  "integrations:write",
  "connections:read",
  "connections:delete",
  "owner:manage",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const PERMISSION_LABELS: Record<Permission, string> = {
  "mirror:read": "Read the Mirror's memory, inbox and agent runs",
  "mirror:write": "Add to the Mirror's memory, propose changes and report agent runs",
  "mirror:delete": "Forget Mirror memories and remove departments",
  "integrations:write": "Remove integrations from your lists and briefs, or restore them",
  "connections:read": "See connected assistants and kit tokens",
  "connections:delete": "Disconnect assistants and revoke kit tokens",
  "owner:manage": "Issue kit tokens and login links, and seed the starter persona",
};

// Permissions no assistant may be granted. Managing connections and owner
// credentials stays with the owner, so an assistant can never widen or hide
// its own access.
export const SESSION_ONLY_PERMISSIONS = ["connections:read", "connections:delete", "owner:manage"] as const satisfies readonly Permission[];
const sessionOnly: ReadonlySet<Permission> = new Set(SESSION_ONLY_PERMISSIONS);
/** Whether a permission is only available to the owner (website session or owner key). */
export const isSessionOnly = (permission: Permission) => sessionOnly.has(permission);
export const OAUTH_SCOPES = PERMISSIONS.filter((p) => !isSessionOnly(p));

// `integrations:write` hides or restores an integration and nothing else: the owner's own filter on what the
// briefs read and the desktop app lists, undone by Restore. It decides nothing (no inbox item, run, memory or
// persona) and can only narrow what agents use, never widen it. Granted over HTTP only (no MCP tool takes it)
// and never to a kit token; the desktop app asks for it so Remove needs no sign-in.

/** Permissions no MCP tool may require: the operations behind them are HTTP only. */
export const HTTP_ONLY_PERMISSIONS = ["integrations:write"] as const satisfies readonly Permission[];
const httpOnly: ReadonlySet<Permission> = new Set(HTTP_ONLY_PERMISSIONS);
/** Whether a permission is never available over MCP. */
export const isHttpOnly = (permission: Permission) => httpOnly.has(permission);

/** What a kit token may do: work with the Mirror, never delete; it decides and answers only through decide_inbox and answer_run, where the owner turned them on. */
export const KIT_SCOPES = ["mirror:read", "mirror:write"] as const satisfies readonly Permission[];

/** Type guards for scope strings from requests and tokens. */
export function isPermission(value: unknown): value is Permission {
  return PERMISSIONS.some((permission) => permission === value);
}
export const isOAuthScope = (value: unknown): value is Permission => isPermission(value) && !isSessionOnly(value);

// Ways a caller can prove who they are. `session` is the approval page's
// HttpOnly cookie; `oauth` is a bearer access token issued by this Worker (a
// connector's OAuth token or a kit token); `owner_key` is the owner key in an
// `Authorization: Owner <key>` header, accepted only by the owner endpoints.
export const AUTH_MODES = ["session", "oauth", "owner_key"] as const;
export type AuthMode = (typeof AUTH_MODES)[number];
