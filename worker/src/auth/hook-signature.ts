// Signed webhooks: a delivery counts only when its HMAC-SHA256, keyed with a
// secret the owner stored in this Worker (`wrangler secret put`), matches the
// signature header. Sentry signs the request body with its integration's
// client secret and sends the hex digest in `Sentry-Hook-Signature`.
import { constantTimeEqual } from "./owner-key.ts";

const HEX = /^[a-f0-9]{64}$/;

async function hmacHex(secret: string, body: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, body));
  return [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Whether the signature is the body's HMAC-SHA256 under the secret, compared in constant time. */
export async function validHookSignature(secret: string, body: Uint8Array, signature: string | null): Promise<boolean> {
  const given = signature?.trim().toLowerCase() ?? "";
  if (!secret || !HEX.test(given)) return false;
  return constantTimeEqual(await hmacHex(secret, body), given);
}

async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Whether `Authorization: Bearer <token>` carries the stored token, compared (as digests) in constant time. */
export async function validBearerSecret(secret: string, authorization: string | null): Promise<boolean> {
  const given = /^Bearer\s+(\S+)$/i.exec(authorization?.trim() ?? "")?.[1];
  if (!secret || !given) return false;
  return constantTimeEqual(await sha256Hex(secret), await sha256Hex(given));
}
