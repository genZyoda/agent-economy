// What changed in memory, as the owner reviews it: one line per change that
// opens to what was saved (before and after), where it applies, whether it
// loads into sessions, who did it, in which run, when and why, with an Undo
// button. Used by the front page's "last day" section and the history page.
// Plain HTML forms, no scripts, every string escaped: memory text comes from
// agents, which read the open web.
import { hueOf, jobLabel, landedOnChange, scopePhrase, sourceLabel, threadLink, whenLabel, type Landed } from "../models/approval.ts";
import {
  changeHeadline,
  changeKind,
  loadsWhere,
  undoEffect,
  VIA_LABELS,
  type ChangeInRun,
  type MemoryMode,
  type MemoryState,
} from "../models/memory-changes.ts";
import type { AgentDefinition } from "../models/mirror.ts";
import type { Loaded } from "./approval-page.ts";
import { houseSvg, LIGHTHOUSE } from "./harbour.ts";
import { escapeHtml as e, landedLine } from "./html.ts";

/** What the front page shows about memory: the owner's choice, and what changed in the last day. */
export interface MemoryReview {
  mode: MemoryMode;
  changes: Loaded<ChangeInRun[]>;
  /** True when more changed in the last day than is listed. */
  cut: boolean;
}

type Agents = readonly AgentDefinition[] | undefined;

const SNIPPET = 160;
const snippet = (text: string) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > SNIPPET ? `${line.slice(0, SNIPPET).trimEnd()}…` : line;
};

const words = (label: string, text: string) => `<div><span class="label">${e(label)}</span><p class="text">${e(text)}</p></div>`;

/** Where it applies and whether it loads, with what it was when that changed. */
function stateRows(before: MemoryState | null, after: MemoryState, agents: Agents): (readonly [string, string])[] {
  const where = (s: MemoryState) => `${scopeWords(s, agents)} (${s.namespace})`;
  const loads = (s: MemoryState) =>
    s.deleted ? "Forgotten: not loaded anywhere" : (loadsWhere(s, agents) ?? "Only when an agent looks it up");
  const row = (label: string, of: (s: MemoryState) => string) => {
    const was = before && !before.deleted ? of(before) : null;
    return [label, was !== null && was !== of(after) ? `${of(after)}. Before: ${was}` : of(after)] as const;
  };
  return [row("Applies", where), row("Loads", loads), row("Kind", (s) => s.type)];
}

const scopeWords = (state: MemoryState, agents: Agents) => {
  const phrase = scopePhrase(state.namespace, agents);
  return phrase.charAt(0).toUpperCase() + phrase.slice(1);
};

function undoForm(change: ChangeInRun, from: "front" | "history", timeZone: string) {
  if (change.undoneAt) return `<p class="muted small">You undid this ${e(whenLabel(change.undoneAt, timeZone))}.</p>`;
  return `<form method="post" action="/history/${encodeURIComponent(change.id)}/undo"><input type="hidden" name="from" value="${from}">
<p class="muted small">${e(undoEffect(change))}</p><button type="submit">Undo<span class="visually-hidden">: ${e(snippet(change.after.body))}</span></button></form>`;
}

/** Whose colour and picture a change wears: its department's, or the lighthouse's when no department made it. */
const departmentOf = (change: ChangeInRun) =>
  change.via === "owner" || change.via === "undo" || ["", "owner", "employee-0"].includes(change.agent) ? null : change.agent;

/** What the pictures on the cards stand for. */
export const PICTURE_KEY = "A house is the department that made the change; the lighthouse is you, or an agent outside any department.";

/** One change: its headline and words, opening to everything about it. */
export function changeCard(
  change: ChangeInRun,
  options: { agents: Agents; timeZone: string; from: "front" | "history"; open?: boolean; landed?: Landed },
): string {
  const { agents, timeZone } = options;
  const { before, after, run } = change;
  const loads = loadsWhere(after, agents);
  const kind = changeKind(change);
  const who =
    change.via === "owner" || change.via === "undo"
      ? "From you"
      : sourceLabel(change.source, change.agent === "employee-0" ? "" : change.agent);
  const reworded = before !== null && !before.deleted && before.body !== after.body;
  const department = departmentOf(change);
  const hue = department === null ? null : hueOf(department);
  const thread = run && threadLink(run.threadUrl);
  const rows: (readonly [string, string])[] = [
    ...stateRows(before, after, agents).map(([label, text]) => [label, e(text)] as const),
    ["Who", e(who)],
    ["How", e(VIA_LABELS[change.via])],
    [
      "Run",
      run
        ? `<a href="/departments/${encodeURIComponent(run.agent)}">${e(`${run.agent} · ${jobLabel(run.job)}`)}</a>${thread ? ` · <a href="${e(thread.href)}" rel="noreferrer noopener">${e(thread.label)}</a>` : ""}`
        : change.runId
          ? `${e(change.runId)} (no longer kept)`
          : "Not part of a run",
    ],
    ["When", e(whenLabel(change.at, timeZone))],
    ["Why", change.reason ? e(change.reason) : "No reason given"],
    ["Recorded as", e(change.source || "unknown")],
  ];
  const landed = options.landed && landedOnChange(options.landed, change.id) ? landedLine(options.landed) : "";
  return `${landed}<details class="card change ${hue === null ? "sea" : `hue-${hue}`}${change.undoneAt ? " undone" : ""}" id="change-${e(change.id)}"${options.open ? " open" : ""}><summary><span class="who">${
    hue === null ? LIGHTHOUSE : houseSvg({ hue, lit: 0, asks: false })
  }</span><strong class="what">${e(changeHeadline(change, agents))}</strong>
<span class="tags">${change.undoneAt ? '<span class="tag">Undone</span>' : ""}${loads ? `<span class="tag attention">${e(loads)}</span>` : ""}<span class="muted small">${e(whenLabel(change.at, timeZone))} · ${e(who)}</span></span>
<span class="said">${e(snippet(after.body))}</span>
<span class="toggle"><span class="see">${change.undoneAt ? "See all of it" : "See all of it, or undo"}</span><span class="shut">Close</span></span></summary><div class="all">
${reworded ? words("Before", before.body) + words("After", after.body) : words(kind === "saved" ? "What was saved" : "The memory", after.body)}
<dl class="meta">${rows.map(([label, value]) => `<dt>${e(label)}</dt><dd>${value}</dd>`).join("")}</dl>
${undoForm(change, options.from, timeZone)}</div></details>`;
}

/** The front page's section: what changed in memory in the last day, with a way to look further back. */
export function lastDaySection(review: MemoryReview, agents: Agents, timeZone: string, landed?: Landed): string {
  const { changes, mode, cut } = review;
  const count = changes.ok ? ` <span class="muted">(${changes.value.length}${cut ? "+" : ""})</span>` : "";
  const intro =
    mode === "auto"
      ? "What changed in the last day. Agents' changes apply without waiting for you. Open one to see all of it, or undo it."
      : "What changed in the last day. Open one to see all of it, or undo it.";
  const body = !changes.ok
    ? `<p class="notice bad" role="alert"><strong>Problem:</strong> ${e(changes.message)} <a href="/">Retry</a></p>`
    : changes.value.length
      ? `<div class="changes">${changes.value.map((change) => changeCard(change, { agents, timeZone, from: "front", landed })).join("")}</div><p class="muted small look">${e(PICTURE_KEY)}</p>`
      : `<p class="muted">Nothing changed in memory in the last day.</p>`;
  return `<section aria-labelledby="memory-changes"><h2 id="memory-changes">What changed in memory${count}</h2><p class="muted">${e(intro)}</p>${body}
<p class="jump look"><a href="/history?days=7">${cut ? "See the rest, and look further back" : "Look further back"}</a> <a href="/history#memory-mode">Choose if changes wait for you</a></p></section>`;
}
