// The memory history at `/history`: every change in the window the owner
// picked, each one openable and undoable, and below it the choice of whether
// agents' memory changes wait for approval or apply at once. Plain HTML, no
// scripts; the rules and words are models/memory-changes.ts.
import {
  HISTORY_DAYS,
  HISTORY_WINDOWS,
  windowLabel,
  type ChangeInRun,
  type HistoryWindow,
  type MemoryMode,
} from "../models/memory-changes.ts";
import type { AgentDefinition } from "../models/mirror.ts";
import { notice, type Loaded } from "./approval-page.ts";
import { escapeHtml as e, page } from "./html.ts";
import { changeCard } from "./memory-changes.ts";

export interface HistoryPageData {
  days: HistoryWindow;
  changes: Loaded<{ changes: ChangeInRun[]; nextCursor: string | null }>;
  mode: Loaded<MemoryMode>;
  agents: AgentDefinition[] | undefined;
  timeZone: string;
  notice?: string;
  /** An undo or a change of the setting that didn't save; `changeId` is the entry it was about. */
  failed?: { message: string; changeId?: string };
}

function modeSection(mode: Loaded<MemoryMode>) {
  const heading = `<section aria-labelledby="memory-mode"><h2 id="memory-mode">Do memory changes wait for you?</h2>`;
  if (!mode.ok) return `${heading}${notice("bad", mode.message, { alert: true, after: ' <a href="/history">Retry</a>' })}</section>`;
  const auto = mode.value === "auto";
  const form = (to: MemoryMode, label: string) =>
    `<form method="post" action="/memory-mode"><input type="hidden" name="mode" value="${to}"><button class="primary" type="submit">${e(label)}</button></form>`;
  return `${heading}
<p><strong>${auto ? "Now: no. Memory changes apply at once, and you review them here." : "Now: yes. Changes to what every session loads wait in your inbox."}</strong></p>
<p>${
    auto
      ? "Still waiting for your approval: department definitions, the persona, everything a strict department writes, and anything you rejected or undid before."
      : "If you let them apply at once, department definitions, the persona, everything a strict department writes, and anything you rejected or undid before still wait for you."
  }</p>
<p><strong>The trade-off:</strong> an agent misled by something it read could save a rule that every session loads until you notice it here and undo it.</p>
<p>${
    auto
      ? "Switching back affects new changes only. What was already saved stays saved until you undo it."
      : 'Proposals already waiting stay in your <a href="/#inbox">inbox</a> for you to decide; switching never applies them. You can switch back at any time.'
  }</p>
${auto ? form("approve", "Make changes wait for my approval") : form("auto", "Let memory changes apply at once")}</section>`;
}

export function historyPage(data: HistoryPageData): string {
  const { days, changes, agents, timeZone, failed } = data;
  const windows = HISTORY_WINDOWS.map((w) =>
    w === days ? `<strong aria-current="page">${e(windowLabel(w))}</strong>` : `<a href="/history?days=${w}">${e(windowLabel(w))}</a>`,
  ).join(" · ");
  const list = !changes.ok
    ? notice("bad", changes.message, { alert: true, after: ` <a href="/history?days=${days}">Retry</a>` })
    : changes.value.changes.length
      ? changes.value.changes
          .map((change) => changeCard(change, { agents, timeZone, from: "history", open: change.id === failed?.changeId }))
          .join("")
      : `<p class="muted">Nothing changed in memory in this time.</p>`;
  const older =
    changes.ok && changes.value.nextCursor
      ? `<p class="jump" style="margin-top:16px"><a href="/history?days=${days}&amp;after=${encodeURIComponent(changes.value.nextCursor)}">Older changes</a></p>`
      : "";
  return page(
    "Memory history",
    `<header class="top"><p class="back"><a href="/">← The Mirror</a></p><h1>Memory history</h1><p class="dek">What your agents saved, changed and forgot. Open one to see all of it, or undo it.</p></header>
${data.notice ? notice("ok", data.notice) : ""}${failed ? notice("bad", failed.message, { alert: true }) : ""}
<section aria-labelledby="changes"><h2 id="changes">Changes</h2><p class="sans">Show: ${windows}</p>${list}${older}
<p class="muted small" style="margin-top:16px">Changes are kept for ${HISTORY_DAYS} days. Agents repeating something already saved isn't a change, so it isn't listed.</p></section>
${modeSection(data.mode)}`,
  );
}
