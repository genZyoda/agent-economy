// A connector the owner approves on the consent page, as claude.ai or ChatGPT would connect: dynamic registration,
// PKCE, the owner's approval, then the code exchanged for an access token bound to `resource`.
import { pkce, setCookies, base, type TestWorker } from "./worker-harness.ts";
import { readJson, RegisteredClient, required, TokenResult } from "./json.ts";

const redirectUri = "http://127.0.0.1:9999/callback";

/** A connector, approved by the owner on the consent page. */
export async function grant(w: TestWorker, ownerCookie: string, scopes: string[], resource: string) {
  const reg = await w.request("/oauth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "Synthetic Connector", redirect_uris: [redirectUri], token_endpoint_auth_method: "none" }),
  });
  const clientId = (await readJson(reg, RegisteredClient)).client_id;
  const { verifier, challenge } = await pkce();
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: scopes.join(" "),
    state: "s",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource,
  });
  const page = await w.request(`/authorize?${query}`, { headers: { cookie: ownerCookie } });
  const handle = required(/name="handle" value="([^"]+)"/.exec(await page.text()))[1];
  const body = new URLSearchParams({ handle, decision: "approve" });
  for (const scope of scopes) body.append("scope", scope);
  const approved = await w.request("/authorize", {
    method: "POST",
    headers: { cookie: [ownerCookie, ...setCookies(page)].join("; "), origin: base, "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const code = required(new URL(required(approved.headers.get("location"))).searchParams.get("code"));
  const tokens = await w.request("/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: verifier,
      resource,
    }),
  });
  return (await readJson(tokens, TokenResult)).access_token;
}
