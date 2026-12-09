// Random credentials and their hashes. Only hashes are ever stored; the
// plain values are returned once to whoever asked for them.
const encoder = new TextEncoder();

const hex = (bytes: ArrayBuffer | Uint8Array) => [...new Uint8Array(bytes)].map((x) => x.toString(16).padStart(2, "0")).join("");

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

/** SHA-256 of a string, as lowercase hex. */
export const sha256Hex = async (value: string) => hex(await crypto.subtle.digest("SHA-256", encoder.encode(value)));

/** 32 random bytes as hex: session and login-link tokens. */
export const randomHexToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));

/** A kit token: `aek_` and 32 random bytes in base64url (43 characters). */
export const newKitToken = () => `aek_${base64url(crypto.getRandomValues(new Uint8Array(32)))}`;

/** The desktop app's pass: `aep_` and 32 random bytes in base64url (43 characters). */
export const newAppPass = () => `aep_${base64url(crypto.getRandomValues(new Uint8Array(32)))}`;
export const APP_PASS_PATTERN = /^aep_[A-Za-z0-9_-]{43}$/;

/** How long a kit token lasts: 365 days. */
export const KIT_TOKEN_TTL_MS = 365 * 86400 * 1000;

/** How long a login link works: 10 minutes, once. */
export const LOGIN_LINK_TTL_MS = 10 * 60 * 1000;

/**
 * A short fingerprint of the owner key's hash (OWNER_KEY_HASH). Sessions, login
 * links, kit tokens and connector approvals record the fingerprint in force
 * when they were issued and stop working once the owner key is replaced.
 */
export const ownerKeyFingerprint = async (ownerKeyHash: string | undefined) =>
  (await sha256Hex(`owner-key:${(ownerKeyHash ?? "").trim().toLowerCase()}`)).slice(0, 32);
