// The spend page at `/spend`: what the agents cost this month. Money out of
// pocket leads, in a solid banner; then the plans the engines are signed in
// with that no entered subscription covers yet (each with a form to add what
// it costs), where the money and the tokens go by engine, model, project,
// department and day, Cloudflare against its allowance, and the costs the
// owner entered. Plain forms, no scripts; every string is escaped. Bars are
// widths set here from the numbers.
import {
  barPercent,
  CADENCE_LABELS,
  CADENCES,
  COST_KIND_LABELS,
  COST_KINDS,
  CLOUDFLARE,
  monthLabel,
  monthNav,
  spendLead,
  tokenLabel,
  usdLabel,
  type SpendLine,
  type SpendSummary,
} from "../models/spend.ts";
import type { Loaded } from "../models/front-page.ts";
import { notice } from "./parts.ts";
import { escapeHtml as e, page } from "./html.ts";

export interface SpendPageData {
  summary: Loaded<SpendSummary & { pricesUpdated: string }>;
  month: string;
  /** This month, "YYYY-MM": the newest the page offers. */
  current: string;
  notice?: string;
  /** A cost form that didn't save, with the reason. */
  failed?: string;
}

const percentText = (share: number) => `${Math.round(share * 100)}%`;

function stat(name: string, value: string, hint: string) {
  return `<div><dt>${e(name)}</dt><dd>${e(value)}</dd><dd class="hint">${e(hint)}</dd></div>`;
}

/** One line of a breakdown: its label, its money and tokens, and a bar of its API value with the paid part darker. */
function barRow(line: SpendLine, largest: number) {
  const width = barPercent(line.apiValueUsd, largest);
  const paid = line.apiValueUsd > 0 ? barPercent(line.meteredUsd, line.apiValueUsd) : 0;
  const money =
    line.meteredUsd > 0
      ? `<strong>${e(usdLabel(line.meteredUsd))}</strong> paid · ${e(usdLabel(line.apiValueUsd))} at API prices`
      : `${e(usdLabel(line.apiValueUsd))} at API prices`;
  return `<li><span class="what">${e(line.label)}</span><span class="nums">${money}</span>
<span class="bar" aria-hidden="true"><span style="width:${width}%"><span class="paid" style="width:${paid}%"></span></span></span>
<span class="meta-line">${e(tokenLabel(line.tokens))} tokens · ${line.sessions.toLocaleString("en-US")} session${line.sessions === 1 ? "" : "s"}</span></li>`;
}

function breakdown(id: string, title: string, description: string, lines: readonly SpendLine[], empty: string, limit = 12) {
  const shown = lines.slice(0, limit);
  const largest = Math.max(0, ...shown.map((l) => l.apiValueUsd));
  const body = shown.length
    ? `<ul class="plain bars">${shown.map((l) => barRow(l, largest)).join("")}</ul>`
    : `<p class="muted">${e(empty)}</p>`;
  const more = lines.length > limit ? `<p class="muted small">And ${lines.length - limit} more, smaller.</p>` : "";
  return `<section aria-labelledby="${id}"><h2 id="${id}">${e(title)}</h2><p class="muted">${e(description)}</p>${body}${more}</section>`;
}

const today = () => new Date().toISOString().slice(0, 10);

function costForm({ name = "", kind = "subscription", legend }: { name?: string; kind?: string; legend: string }) {
  const option = (value: string, label: string, chosen: string) =>
    `<option value="${e(value)}"${value === chosen ? " selected" : ""}>${e(label)}</option>`;
  return `<form method="post" action="/spend/costs" class="cost-form"><fieldset><legend>${e(legend)}</legend>
<label class="field">What it is<input type="text" name="name" required maxlength="80" value="${e(name)}" placeholder="Claude Max, ChatGPT Pro, Workers Paid…"></label>
<div class="row">
<label class="field">US dollars<input type="text" name="amountUsd" required inputmode="decimal" pattern="[0-9]+([.][0-9]{1,2})?" placeholder="20"></label>
<label class="field">Every<select name="cadence">${CADENCES.map((c) => option(c, CADENCE_LABELS[c], "monthly")).join("")}</select></label>
<label class="field">Kind<select name="kind">${COST_KINDS.map((k) => option(k, COST_KIND_LABELS[k], kind)).join("")}</select></label>
<label class="field">Since<input type="text" name="startedOn" pattern="[0-9]{4}-[0-9]{2}-[0-9]{2}" value="${today()}"></label>
</div>
<div class="actions"><button type="submit" class="primary">Add it</button></div>
</fieldset></form>`;
}

function unpricedPlans(summary: SpendSummary) {
  if (!summary.unpricedPlans.length) return "";
  return `<section aria-labelledby="plans" class="plans"><h2 id="plans">Plans you're signed in to</h2>
<p class="muted">Your engines report these plans, but no cost you entered covers them yet, so the total leaves them out. Add what each one costs you.</p>
<div class="plan-forms">${summary.unpricedPlans.map((p) => costForm({ name: p.label, legend: p.label })).join("")}</div></section>`;
}

function costsSection(summary: SpendSummary, failed: string | undefined) {
  const rows = summary.fixed.length
    ? `<ul class="plain">${summary.fixed
        .map(
          ({
            cost,
            monthUsd,
          }) => `<li class="cost"><div><strong>${e(cost.name)}</strong> <span class="tag">${e(COST_KIND_LABELS[cost.kind])}</span>
<p class="meta-line">${e(usdLabel(cost.amountUsd))} ${e(CADENCE_LABELS[cost.cadence])} · since ${e(cost.startedOn)}${cost.endedOn ? ` · until ${e(cost.endedOn)}` : ""}${cost.note ? ` · ${e(cost.note)}` : ""}</p></div>
<span class="nums"><strong>${e(usdLabel(monthUsd))}</strong> this month</span>
<form method="post" action="/spend/costs/${encodeURIComponent(cost.id)}/end" class="actions">${cost.endedOn ? "" : '<button type="submit" name="how" value="end" class="quiet">Stopped paying today</button>'}<button type="submit" name="how" value="remove" class="quiet danger">Remove: entered by mistake</button></form></li>`,
        )
        .join("")}</ul>`
    : `<p class="muted">None yet. Add your subscriptions (Claude, ChatGPT, Grok, T3), prepaid API credit or a cloud plan, so the total counts them. You can also tell any session what you pay and it saves it.</p>`;
  return `<section aria-labelledby="costs"><h2 id="costs">What you pay for</h2><p class="muted">Costs you entered. A monthly cost counts in full each month it runs, a yearly one a twelfth.</p>
${failed ? notice("bad", failed, { alert: true }) : ""}${rows}${costForm({ legend: "Add a cost" })}</section>`;
}

function cloudflareSection(summary: SpendSummary) {
  const cf = summary.cloudflare;
  const plan = cf.onPaidPlan ? "Workers Paid" : "the Free plan";
  let body: string;
  if (cf.kind === "off")
    body = `<p>Not connected. The back office runs on your Cloudflare account; ${cf.onPaidPlan ? "Workers Paid is counted from what you entered" : "on the Free plan it costs nothing, and requests past the daily allowance fail rather than bill"}.</p>
<p class="muted small">To see its requests and database rows here, create a Cloudflare API token with <strong>Account Analytics: Read</strong>, then run <code>npx wrangler secret put CF_ANALYTICS_TOKEN --config worker/wrangler.local.jsonc</code> and the same for <code>CF_ACCOUNT_ID</code> from your clone (see docs/spend.md).</p>`;
  else if (cf.kind === "failed") body = notice("bad", `Couldn't read Cloudflare's usage. ${cf.message}`, { alert: true });
  else
    body = `<dl class="stats">${stat("Requests", tokenLabel(cf.totals.requests), `Busiest day ${tokenLabel(cf.peak.requests)} of ${tokenLabel(CLOUDFLARE.freeDaily.requests)} free`)}${stat(
      "Rows read",
      tokenLabel(cf.totals.d1RowsRead),
      `Busiest day ${tokenLabel(cf.peak.d1RowsRead)} of ${tokenLabel(CLOUDFLARE.freeDaily.d1RowsRead)} free`,
    )}${stat("Rows written", tokenLabel(cf.totals.d1RowsWritten), `Busiest day ${tokenLabel(cf.peak.d1RowsWritten)} of ${tokenLabel(CLOUDFLARE.freeDaily.d1RowsWritten)} free`)}${stat(
      "Charged beyond the plan",
      usdLabel(cf.overUsd),
      cf.onPaidPlan ? "Past what Workers Paid includes" : "The Free plan never bills",
    )}</dl>
<p class="muted small">On ${plan}. The busiest day used ${percentText(cf.peakShareOfFree)} of the Free plan's daily allowance. Usage covers every Worker and database on the account; Cloudflare keeps 31 days of it.</p>`;
  return `<section aria-labelledby="cloudflare"><h2 id="cloudflare">Cloudflare</h2>${body}</section>`;
}

function body(summary: SpendSummary & { pricesUpdated: string }, data: SpendPageData) {
  const s = summary;
  const lead = spendLead(s, data.current);
  const nav = monthNav(s.month, data.current);
  const months = `<p class="months"><a href="/spend?month=${e(nav.previous)}">← ${e(monthLabel(nav.previous))}</a>${nav.next ? ` <a href="/spend?month=${e(nav.next)}">${e(monthLabel(nav.next))} →</a>` : ""}</p>`;
  const where = `<section aria-labelledby="where"><h2 id="where">Where the money goes</h2><p class="muted">${e(monthLabel(s.month))}${s.month === data.current ? `, day ${s.daysElapsed} of ${s.days}` : ""}.</p>
<dl class="stats">${stat("Subscriptions and fixed", usdLabel(s.outOfPocket.fixedUsd), `${s.fixed.length} cost${s.fixed.length === 1 ? "" : "s"} you entered`)}${stat(
    "Paid per token",
    usdLabel(s.outOfPocket.meteredUsd),
    "API keys: reported by the engine, or estimated",
  )}${stat("Cloudflare", usdLabel(s.outOfPocket.cloudUsd), "Beyond the plan's allowance")}${stat(
    "Covered by plans",
    usdLabel(s.coveredByPlansUsd),
    "Subscription work at API prices; not money spent",
  )}${s.unknownBillingUsd > 0 ? stat("Billing unknown", usdLabel(s.unknownBillingUsd), "At API prices; not in the total") : ""}${stat(
    "Tokens",
    tokenLabel(s.tokens),
    `${s.sessions.toLocaleString("en-US")} sessions`,
  )}</dl></section>`;
  const footnote = `<footer class="colophon">How this is measured: the kit reads each engine's own session logs (Claude Code, Codex, OpenCode and Grok) on its hourly sync and sends token counts and model names, never conversation. T3 Code runs those engines, so its work is counted there. A plan's sessions cost you nothing extra; pay-per-token sessions use the engine's reported cost or an estimate at API prices from LiteLLM's open price list (updated ${e(s.pricesUpdated)}).${
    s.unpricedModels.length ? ` No price is known for: ${e(s.unpricedModels.join(", "))}.` : ""
  }</footer>`;
  return `<header class="top banner ledger"><div><p class="back"><a href="/">← The Mirror</a></p><span class="kicker">Spend · ${e(monthLabel(s.month))}</span><h1>${e(lead.headline)}</h1>${lead.dek ? `<p class="dek">${e(lead.dek)}</p>` : ""}${months}</div><span class="coin" aria-hidden="true">$</span></header>
${data.notice ? notice("ok", data.notice) : ""}
${unpricedPlans(s)}
${where}
${breakdown("engines", "By engine", "Which harness the work ran in.", s.byHarness, "No sessions recorded this month.")}
${breakdown("models", "By model", "What each model's tokens are worth at API prices; the darker part was paid per token.", s.byModel, "No sessions recorded this month.")}
${breakdown("projects", "By project", "The repository or folder each session ran in.", s.byProject, "No sessions recorded this month.")}
${breakdown("by-department", "By department", "Sessions a department's run named with its session id.", s.byDepartment, "No department run named its session yet.")}
${breakdown("days", "By day", "Each day's usage, by the day a session last ran.", s.byDay, "No sessions recorded this month.", 31)}
${cloudflareSection(s)}
${costsSection(s, data.failed)}
${footnote}`;
}

export function spendPage(data: SpendPageData): string {
  if (!data.summary.ok)
    return page(
      "Spend",
      `<header class="top banner ledger"><div><p class="back"><a href="/">← The Mirror</a></p><span class="kicker">Spend</span><h1>Couldn't load the numbers</h1></div></header>${notice("bad", data.summary.message, { alert: true, after: ' <a href="/spend">Retry</a>' })}`,
    );
  return page(`Spend: ${monthLabel(data.month)}`, body(data.summary.value, data));
}

/** The front page's Spend panel: the month's total and a link to the page. */
export function spendPanel(summary: Loaded<SpendSummary> | undefined, current: string) {
  if (!summary) return "";
  if (!summary.ok)
    return `<section aria-labelledby="spend"><h2 id="spend">Spend</h2>${notice("bad", `Couldn't load what your agents cost. ${summary.message}`, { alert: true, after: ' <a href="/spend">Open the spend page</a>' })}</section>`;
  const s = summary.value;
  const lead = spendLead(s, current);
  return `<section aria-labelledby="spend"><h2 id="spend">Spend</h2><p class="muted">${e(monthLabel(s.month))} so far.</p>
<dl class="stats">${stat("Out of pocket", usdLabel(s.outOfPocket.totalUsd), s.daysElapsed < s.days ? `On pace for ${usdLabel(s.outOfPocket.projectedUsd)}` : "The whole month")}${stat(
    "Covered by plans",
    usdLabel(s.coveredByPlansUsd),
    "At API prices",
  )}</dl>
${s.cloudflare.kind === "failed" && s.cloudflare.onPaidPlan ? `<p class="small muted">Cloudflare's usage didn't load, so any charge beyond your plan isn't in this total. <a href="/spend">Check the spend page</a></p>` : ""}
${s.unpricedPlans.length ? `<p class="small"><span class="tag attention">Missing</span> ${e(s.unpricedPlans.map((p) => p.label).join(", "))}: add what ${s.unpricedPlans.length === 1 ? "it costs" : "they cost"} on the spend page.</p>` : ""}
${lead.dek && !s.unpricedPlans.length ? `<p class="muted small">${e(lead.dek)}</p>` : ""}
<p><a href="/spend">See where it goes →</a></p></section>`;
}
