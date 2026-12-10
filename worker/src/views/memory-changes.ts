// A memory change as the history page shows it: one line that opens to what
// was saved (before and after), where it applies, whether it loads into
// sessions, who did it, in which run, when and why, with an Undo button. The
// words come from models/front-page.ts (changeCardView), which the front
// page's React app renders too. Plain HTML forms, no scripts, every string
// escaped: memory text comes from agents, which read the open web.
import { changeCardView, definitionCardView, type Block, type ChangeCard, type Row } from "../models/front-page.ts";
import type { ChangeInRun, DefinitionChange } from "../models/memory-changes.ts";
import type { AgentDefinition } from "../models/mirror.ts";
import { houseSvg, LIGHTHOUSE } from "./harbour.ts";
import { escapeHtml as e } from "./html.ts";
import { textBlock } from "./parts.ts";

export { PICTURE_KEY } from "../models/front-page.ts";

/** A text block of a change card: a label over the memory, its Markdown drawn as text. Other block kinds don't occur on change cards. */
const block = (b: Block) => (b.kind === "text" ? textBlock(b.label, b.md) : "");

/** A detail row's value: text, with the parts that link as links (paths on this site or accepted thread links). */
const value = (r: Row) =>
  r.parts.map((p) => (p.href ? `<a href="${e(p.href)}" rel="noreferrer noopener">${e(p.text)}</a>` : e(p.text))).join("");

/** One memory change: its headline and words, opening to everything about it. */
export function changeCard(
  change: ChangeInRun,
  options: { agents: readonly AgentDefinition[] | undefined; timeZone: string; open?: boolean },
): string {
  return cardHtml(changeCardView(change, options.agents, options.timeZone), {
    open: options.open,
    undo: `/history/${encodeURIComponent(change.id)}/undo`,
    anchor: "change",
  });
}

/**
 * One change to a department definition, in the same card, with its own Undo. `keep` is where the history page was, so
 * the Undo lands back on the same pages of both lists.
 */
export function definitionCard(
  change: DefinitionChange,
  options: { timeZone: string; open?: boolean; keep?: { days: number; after?: string; departmentsAfter?: string } },
): string {
  const keep = options.keep;
  const hidden = keep
    ? [
        `<input type="hidden" name="days" value="${e(String(keep.days))}">`,
        keep.after ? `<input type="hidden" name="after" value="${e(keep.after)}">` : "",
        keep.departmentsAfter ? `<input type="hidden" name="departments_after" value="${e(keep.departmentsAfter)}">` : "",
      ].join("")
    : "";
  return cardHtml(definitionCardView(change, options.timeZone), {
    open: options.open,
    undo: `/history/departments/${encodeURIComponent(change.id)}/undo`,
    anchor: "department-change",
    hidden,
  });
}

function cardHtml(card: ChangeCard, options: { open?: boolean; undo: string; anchor: string; hidden?: string }): string {
  const undo = card.undone
    ? `<p class="muted small">${e(card.undone)}</p>`
    : `<form method="post" action="${e(options.undo)}">${options.hidden ?? ""}
<p class="muted small">${e(card.undoEffect)}</p><button type="submit">Undo<span class="visually-hidden">: ${e(card.snippet)}</span></button></form>`;
  return `<details class="card change ${card.hue === null ? "sea" : `hue-${card.hue}`}${card.undone ? " undone" : ""}" id="${options.anchor}-${e(card.id)}"${options.open ? " open" : ""}><summary><span class="who">${
    card.hue === null ? LIGHTHOUSE : houseSvg({ hue: card.hue, lit: 0, asks: false })
  }</span><strong class="what">${e(card.headline)}</strong>
<span class="tags">${card.undone ? '<span class="tag">Undone</span>' : ""}${card.loads ? `<span class="tag attention">${e(card.loads)}</span>` : ""}<span class="muted small">${e(card.when)} · ${e(card.who)}</span></span>
<span class="said">${e(card.snippet)}</span>
<span class="toggle"><span class="see">${card.undone ? "See all of it" : "See all of it, or undo"}</span><span class="shut">Close</span></span></summary><div class="all">
${card.blocks.map(block).join("")}
<dl class="meta">${card.details.map((r) => `<dt>${e(r.name)}</dt><dd>${value(r)}</dd>`).join("")}</dl>
${undo}</div></details>`;
}
