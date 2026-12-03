// The login form: paste the owner key, get a 30-day session cookie. Used
// directly and by the OAuth consent flow when a connector asks for access.
import { escapeHtml as e, page } from "./html.ts";

export function loginPage({ returnTo, error }: { returnTo: string; error?: string }) {
  return page(
    "Sign in to the Mirror",
    `<header class="masthead door"><h1 class="nameplate">The Mirror</h1><p class="motto">Your agents' back office. Only you decide here.</p></header>
<section aria-labelledby="sign-in" class="card">
<h2 id="sign-in">Sign in</h2>
<p class="muted">Paste your owner key. <code>npm run setup</code> showed it once; it should be in your password manager.</p>
${error ? `<p class="notice bad" role="alert"><strong>Problem:</strong> ${e(error)}</p>` : ""}
<form method="post" action="/login" class="decide">
<input type="hidden" name="returnTo" value="${e(returnTo)}">
<label class="field">Owner key<input type="password" name="key" autocomplete="current-password" required minlength="16" maxlength="200" autofocus></label>
<p class="muted small">Your browser stays signed in for 30 days. Lost the key? Run <code>npm run setup -- --reset-owner-key</code>.</p>
<div class="actions"><button class="primary" type="submit">Sign in</button></div>
</form>
</section>`,
  );
}
