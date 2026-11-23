// Every error code the Worker can return, with its HTTP status and default
// message. No dependencies, so the SDK can use it in the browser too.
export const ERRORS = {
  invalid_input: { status: 400, message: "Check the request and try again." },
  ambiguous_credentials: { status: 400, message: "Send one kind of credential, not both." },
  unauthenticated: { status: 401, message: "Sign-in required." },
  invalid_token: { status: 401, message: "The access token is invalid or has expired." },
  forbidden: { status: 403, message: "These credentials cannot be used for this." },
  insufficient_scope: { status: 403, message: "This connection does not have permission for that." },
  not_found: { status: 404, message: "Not found." },
  conflict: { status: 409, message: "This changed since you loaded it. Reload and try again." },
  payload_too_large: { status: 413, message: "That request is too large." },
  unsupported_media_type: { status: 415, message: "Send JSON with Content-Type: application/json." },
  idempotency_mismatch: { status: 422, message: "This idempotency key was already used for a different request." },
  rate_limited: { status: 429, message: "Too many attempts. Wait a minute and try again." },
  internal: { status: 500, message: "Something went wrong. Please try again." },
  unavailable: { status: 503, message: "The private service is unavailable. Please retry." },
} as const satisfies Record<string, { status: number; message: string }>;

export type ErrorCode = keyof typeof ERRORS;
/** Whether a string from a response is one of the Worker's error codes. */
export const isErrorCode = (key: string): key is ErrorCode => key in ERRORS;
export const ERROR_CODES: ErrorCode[] = Object.keys(ERRORS).filter(isErrorCode);
