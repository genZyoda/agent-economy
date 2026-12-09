// The owner's alert address: one POST of an already-checked alert, signed with
// HMAC-SHA256 over the exact body when a secret is set. It never throws and
// never reads the answer beyond its status, so a slow or missing receiver
// can't affect anything else the Worker does.
const TIMEOUT_MS = 5000;

export interface AlertGateway {
  /** Sends one alert; resolves to whether the receiver accepted it. */
  send(alert: object): Promise<boolean>;
}

async function hmacHex(secret: string, body: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(body)));
  return [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function alertGateway(url: string, secret: string | undefined, signatureHeader: string): AlertGateway {
  return {
    async send(alert) {
      try {
        const body = JSON.stringify(alert);
        const headers = new Headers({ "content-type": "application/json" });
        if (secret) headers.set(signatureHeader, `sha256=${await hmacHex(secret, body)}`);
        const response = await fetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(TIMEOUT_MS) });
        await response.body?.cancel();
        return response.ok;
      } catch {
        return false;
      }
    },
  };
}
