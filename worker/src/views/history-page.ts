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
  type HistoryWindow,
  type MemoryMode,
} from "../models/memory-changes.ts";
import type { AgentDefinition } from "../models/mirror.ts";
import { skyOf, type Landed } from "../models/approval.ts";
import { notice, type Loaded } from "./approval-page.ts";
import { lighthouseScene } from "./harbour.ts";
import { escapeHtml as e, landedLine, page } from "./html.ts";
import { changeCard, PICTURE_KEY } from "./memory-changes.ts";

export interface HistoryPageData {
  days: HistoryWindow;
  changes: Loaded<{ changes: ChangeInRun[]; nextCursor: string | null }>;
  mode: Loaded<MemoryMode>;
  agents: AgentDefinition[] | undefined;
  /** When the page is rendered (ISO): its sky. */
  now: string;
  timeZone: string;
  /** The result of the button the owner just pressed, shown at the spot they pressed it. */
  landed?: Landed;
  /** An undo or a change of the setting that didn't save; `changeId` is the entry it was about. */
  failed?: { message: string; changeId?: string };
}

function modeSection(mode: Loaded<MemoryMode>, landed: Landed | undefined) {
  const heading = `<section aria-labelledby="memory-mode"><h2 id="memory-mode">Do memory changes wait for you?</h2>${
    landed?.spot?.kind === "mode" ? landedLine(landed) : ""
  }`;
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
      ? "Still waiting for your approval: department definitions, the persona, everything a strict department writes, and anything you rejected or undid before."
      : "If you let them apply at once, department definitions, the persona, everything a strict department writes, and anything you rejected or undid before still wait for you."
  }</p>
<p><strong>The trade-off:</strong> an agent misled by something it read could save a rule that every session loads until you notice it here and undo it.</p>
<p>${
    auto
      ? "Switching back affects new changes only. What was already saved stays saved until you undo it."
      : 'Proposals already waiting stay in your <a href="/#inbox">inbox</a> for you to decide; switching never applies them. You can switch back at any time.'
  }</p></section>`;
}

export function historyPage(data: HistoryPageData): string {
  const { days, changes, agents, timeZone, failed, landed } = data;
  const spot = landed?.spot;
  const atTop =
    landed &&
    (!spot || (spot.kind === "change" ? !(changes.ok && changes.value.changes.some((c) => c.id === spot.id)) : spot.kind !== "mode"));
  const windows = HISTORY_WINDOWS.map((w) =>
    w === days ? `<strong aria-current="page">${e(windowLabel(w))}</strong>` : `<a href="/history?days=${w}">${e(windowLabel(w))}</a>`,
  ).join(" ");
  const list = !changes.ok
    ? notice("bad", changes.message, { alert: true, after: ` <a href="/history?days=${days}">Retry</a>` })
    : changes.value.changes.length
      ? `<div class="changes">${changes.value.changes
          .map((change) => changeCard(change, { agents, timeZone, from: "history", open: change.id === failed?.changeId, landed }))
          .join("")}</div>`
      : `<p class="muted">Nothing changed in memory in this time.</p>`;
  const older =
    changes.ok && changes.value.nextCursor
      ? `<p class="jump look"><a href="/history?days=${days}&amp;after=${encodeURIComponent(changes.value.nextCursor)}">Older changes</a></p>`
      : "";
  return page(
    "Memory history",
    `${landed && atTop ? landedLine(landed) : ""}${failed ? notice("bad", failed.message, { alert: true }) : ""}${lighthouseScene(
      skyOf(data.now, timeZone),
      `<header class="lead"><p class="back"><a href="/">← The Mirror</a></p><h1 class="headline">Memory history</h1><p class="dek">What your agents saved, changed and forgot. Open one to see all of it, or undo it.</p>
<nav class="windows" aria-label="How far back">${windows}</nav><p><a href="#memory-mode">Choose if changes wait for you</a></p></header>`,
    )}
<section aria-labelledby="changes"><h2 id="changes">${e(windowLabel(days))}</h2>${list}${older}
<p class="muted small look">Changes are kept for ${HISTORY_DAYS} days. Agents repeating something already saved isn't a change, so it isn't listed. ${e(PICTURE_KEY)}</p></section>
${modeSection(data.mode, landed)}`,
    { wide: true },
  );
}
