// The complete permission catalogue. OAuth scopes use the same strings, so a
// grant can never name a permission the registry does not know about.
export const PERMISSIONS = [
  "mirror:read",
  "mirror:write",
  "mirror:delete",
  "connections:read",
  "connections:delete",
  "connections:write",
  "owner:manage",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const PERMISSION_LABELS: Record<Permission, string> = {
  "mirror:read": "Read the Mirror's memory, inbox and agent runs",
  "mirror:write": "Add to the Mirror's memory, propose changes and report agent runs",
  "mirror:delete": "Forget Mirror memories and remove departments",
  "connections:read": "See connected assistants and kit tokens",
  "connections:delete": "Disconnect assistants and revoke kit tokens",
  "connections:write": "Give the desktop app on this Mac its pass to Approve, Deny and answer runs",
  "owner:manage": "Issue kit tokens and login links, and seed the starter persona",
};

// Permissions no assistant may be granted. Managing connections and owner
// credentials stays with the owner, so an assistant can never widen or hide
// its own access.
export const SESSION_ONLY_PERMISSIONS = [
  "connections:read",
  "connections:delete",
  "connections:write",
  "owner:manage",
] as const satisfies readonly Permission[];
const sessionOnly: ReadonlySet<Permission> = new Set(SESSION_ONLY_PERMISSIONS);
/** Whether a permission is only available to the owner (website session or owner key). */
export const isSessionOnly = (permission: Permission) => sessionOnly.has(permission);
export const OAUTH_SCOPES = PERMISSIONS.filter((p) => !isSessionOnly(p));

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
// `Authorization: Owner <key>` header, accepted only by the owner endpoints;
// `app_pass` is the desktop app's pass (a bearer starting `aep_`), accepted only
// by APP_PASS_OPERATIONS.
export const AUTH_MODES = ["session", "oauth", "owner_key", "app_pass"] as const;
export type AuthMode = (typeof AUTH_MODES)[number];

/**
 * Everything the desktop app's pass opens, and nothing else may list `app_pass`: the owner's Approve or Deny on an
 * inbox item, their answer to a run, and a check that the pass still works. It mints nothing, connects nothing and
 * changes no setting; the registry refuses any other operation that names it.
 */
export const APP_PASS_OPERATIONS = ["mirror.decideInbox", "mirror.decideRun", "app.passStatus"] as const;
const appPassOperations: ReadonlySet<string> = new Set(APP_PASS_OPERATIONS);
/** Whether an operation id may accept the desktop app's pass. */
export const opensWithAppPass = (id: string) => appPassOperations.has(id);

/** What an app pass holds; the operation list above, not these permissions, is what confines it. */
export const APP_PASS_PERMISSIONS = ["mirror:read", "mirror:write"] as const satisfies readonly Permission[];
