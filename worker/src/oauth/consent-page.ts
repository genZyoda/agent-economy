// Server-rendered consent page shown when a connector asks for access.
// Every client-supplied string is escaped: names, domains and scopes can be
// chosen by whoever registered the client.
import type { ConsentDescription } from "@cloudflare/workers-oauth-provider";
import { OAUTH_SCOPES, PERMISSION_LABELS, type Permission } from "../ops/permissions.ts";
import { escapeHtml, page } from "../views/html.ts";

const DESCRIPTIONS: Partial<Record<Permission, string>> = {
  "mirror:read": "Pinned memory, related notes, the inbox, runs and health numbers.",
  "mirror:write":
    "Save memories, propose changes and report runs. Changes to what every session loads wait for your approval, or apply at once if you turned that on for memory.",
  "mirror:delete":
    "Forget memories. Forgetting a pinned memory waits for your approval, or applies at once if you turned that on for memory. Retiring a department always waits.",
  "integrations:write":
    "Hide an integration from the desktop app and your briefs, or bring it back. It can't decide anything or reach the apps themselves.",
};

export function consentPage(details: ConsentDescription, handle: string, error?: string) {
  const name = escapeHtml(details.clientName);
  const origin = details.clientDomain
    ? `Published by <strong>${escapeHtml(details.clientDomain)}</strong>.`
    : "This app registered itself, so its name has not been verified.";
  const requested = new Set(details.scope.filter((scope) => scope !== "offline_access"));
  // Nothing requested: offer read access by default. Writes are opt-in.
  const preselected = (scope: Permission) => (requested.size ? requested.has(scope) : scope.endsWith(":read"));
  const boxes = OAUTH_SCOPES.map(
    (scope) =>
      `<label><input type="checkbox" name="scope" value="${scope}"${preselected(scope) ? " checked" : ""}><span>${escapeHtml(PERMISSION_LABELS[scope])}<small>${escapeHtml(DESCRIPTIONS[scope] ?? "")}</small></span></label>`,
  ).join("");
  return page(
    `Allow ${details.clientName}?`,
    `<h1>Allow ${name} to use your agents' memory?</h1>
<p>${origin} Access will be sent to <strong>${escapeHtml(details.redirectHost)}</strong>.</p>
${details.redirectIsLoopback ? '<p class="notice warn"><strong>This sends access to an app on this computer.</strong> Continue only if you just started connecting from it.</p>' : ""}
${error ? `<p class="notice warn" role="alert">${escapeHtml(error)}</p>` : ""}
<form method="post" action="/authorize">
<input type="hidden" name="handle" value="${escapeHtml(handle)}">
<fieldset><legend>Choose what it may do</legend>${boxes}</fieldset>
<p class="muted">Deciding inbox items and answering runs stays with you on the approval page; no connector can do it. Access lasts 30 days; after that, the app asks you to approve it again.</p>
<div class="actions"><button class="primary" name="decision" value="approve">Allow</button><button name="decision" value="deny">Deny</button></div>
</form>`,
  );
}
