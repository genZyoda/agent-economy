// The memory history at `/history`, opening on the lighthouse end of the
// harbour: every change in the window the owner
// picked, each one openable and undoable, and below it the choice of whether
// agents' memory changes wait for approval or apply at once. Plain HTML, no
// scripts; the rules and words are models/memory-changes.ts.
import {
  HISTORY_DAYS,
  HISTORY_WINDOWS,
  windowLabel,
  type ChangeInRun,
  type DefinitionChange,
  type HistoryWindow,
  type MemoryMode,
} from "../models/memory-changes.ts";
import type { AgentDefinition } from "../models/mirror.ts";
import { skyOf } from "../models/approval.ts";
import type { Loaded } from "../models/front-page.ts";
import { notice } from "./parts.ts";
import { lighthouseScene } from "./harbour.ts";
import { escapeHtml as e, page } from "./html.ts";
import { changeCard, definitionCard, PICTURE_KEY } from "./memory-changes.ts";

export interface HistoryCursors {
  after?: string;
  departmentsAfter?: string;
}

/** A link to the history: the window, and each list's cursor, in the query; `anchor` names the place to land. */
export function historyHref(days: number, cursors: HistoryCursors, anchor = ""): string {
  const query = new URLSearchParams({ days: String(days) });
  if (cursors.after) query.set("after", cursors.after);
  if (cursors.departmentsAfter) query.set("departments_after", cursors.departmentsAfter);
  return `/history?${query.toString()}${anchor ? `#${anchor}` : ""}`;
}

export interface HistoryPageData {
  days: HistoryWindow;
  changes: Loaded<{ changes: ChangeInRun[]; nextCursor: string | null }>;
  /** Where each list was paged to (the cursors this page was loaded with), so paging or undoing in one keeps the other. */
  cursors?: HistoryCursors;
  /** Changes to department definitions in the same window, kept in their own history. */
  definitions: Loaded<{ changes: DefinitionChange[]; nextCursor: string | null }>;
  mode: Loaded<MemoryMode>;
  agents: AgentDefinition[] | undefined;
  /** When the page is rendered (ISO): its sky. */
  now: string;
  timeZone: string;
  notice?: string;
  /** An undo or a change of the setting that didn't save; `changeId` is the entry it was about. */
  failed?: { message: string; changeId?: string };
}

function modeSection(mode: Loaded<MemoryMode>) {
  const heading = `<section aria-labelledby="memory-mode"><h2 id="memory-mode">Do memory changes wait for you?</h2>`;
  if (!mode.ok) return `${heading}${notice("bad", mode.message, { alert: true, after: ' <a href="/history">Retry</a>' })}</section>`;
  const auto = mode.value === "auto";
  const choice = (to: MemoryMode, look: string, title: string, what: string, button: string) =>
    `<div class="choice ${look}${mode.value === to ? " now" : ""}">${mode.value === to ? '<span class="tag attention">In force now</span>' : ""}<h3>${e(title)}</h3><p>${e(what)}</p>${
      mode.value === to
        ? ""
        : `<form method="post" action="/memory-mode"><input type="hidden" name="mode" value="${to}"><button type="submit">${e(button)}</button></form>`
    }</div>`;
  return `${heading}
<p><strong>${auto ? "Now: no. Memory changes apply at once, and you review them here." : "Now: yes. Changes to what every session loads wait in your inbox."}</strong></p>
<div class="choices">${choice(
    "approve",
    "gate",
    "They wait for you",
    "Changes to what every session loads go to your inbox. Nothing there applies until you approve it.",
    "Make changes wait for my approval",
  )}${choice(
    "auto",
    "open-water",
    "They apply at once",
    "Agents' memory changes are saved straight away. You review them here and undo any you don't want.",
    "Let memory changes apply at once",
  )}</div>
<p>${
    auto
      ? "The persona and department definitions apply at once too. Anything you rejected or undid before is dropped rather than saved again."
      : "If you let them apply at once, the persona and department definitions do too, and anything you rejected or undid before is dropped rather than saved again."
  }</p>
<p><strong>The trade-off:</strong> an agent misled by something it read could save a rule that every session loads until you notice it here and undo it.</p>
<p>${
    auto
      ? "Switching back affects new changes only. What was already saved stays saved until you undo it."
      : 'Proposals already waiting stay in your <a href="/more#inbox">inbox</a> for you to decide; switching never applies them. You can switch back at any time.'
  }</p></section>`;
}

export function historyPage(data: HistoryPageData): string {
  const { days, changes, agents, timeZone, failed } = data;
  const cursors = data.cursors ?? {};
  const windows = HISTORY_WINDOWS.map((w) =>
    w === days ? `<strong aria-current="page">${e(windowLabel(w))}</strong>` : `<a href="/history?days=${w}">${e(windowLabel(w))}</a>`,
  ).join(" ");
  const list = !changes.ok
    ? notice("bad", changes.message, { alert: true, after: ` <a href="/history?days=${days}">Retry</a>` })
    : changes.value.changes.length
      ? `<div class="changes">${changes.value.changes
          .map((change) => changeCard(change, { agents, timeZone, open: change.id === failed?.changeId }))
          .join("")}</div>`
      : `<p class="muted">Nothing changed in memory in this time.</p>`;
  const { definitions } = data;
  const departmentList = !definitions.ok
    ? notice("bad", definitions.message, { alert: true, after: ` <a href="/history?days=${days}">Retry</a>` })
    : definitions.value.changes.length
      ? `<div class="changes">${definitions.value.changes
          .map((change) => definitionCard(change, { timeZone, open: change.id === failed?.changeId, keep: { days, ...cursors } }))
          .join("")}</div>`
      : `<p class="muted">No department was added, changed or retired in this time.</p>`;
  const olderDepartments =
    definitions.ok && definitions.value.nextCursor
      ? `<p class="jump look"><a href="${e(historyHref(days, { ...cursors, departmentsAfter: definitions.value.nextCursor }, "department-changes"))}">Older department changes</a></p>`
      : "";
  const older =
    changes.ok && changes.value.nextCursor
      ? `<p class="jump look"><a href="${e(historyHref(days, { ...cursors, after: changes.value.nextCursor }, "changes"))}">Older changes</a></p>`
      : "";
  return page(
    "Memory history",
    `${data.notice ? notice("ok", data.notice) : ""}${failed ? notice("bad", failed.message, { alert: true }) : ""}${lighthouseScene(
      skyOf(data.now, timeZone),
      `<header class="lead"><p class="back"><a href="/">← The Mirror</a></p><h1 class="headline">Memory history</h1><p class="dek">What your agents saved, changed and forgot. Open one to see all of it, or undo it.</p>
<nav class="windows" aria-label="How far back">${windows}</nav><p><a href="#memory-mode">Choose if changes wait for you</a></p></header>`,
    )}
<section aria-labelledby="changes"><h2 id="changes">${e(windowLabel(days))}</h2>${list}${older}
<p class="muted small look">Changes are kept for ${HISTORY_DAYS} days. Agents repeating something already saved isn't a change, so it isn't listed. ${e(PICTURE_KEY)}</p></section>
<section aria-labelledby="department-changes"><h2 id="department-changes">Department changes</h2>${departmentList}${olderDepartments}</section>
${modeSection(data.mode)}`,
    { wide: true },
  );
}
