// Pieces the server-rendered pages share: sections with their load failures,
// notices, text blocks, thread links, exchanges and the memory log. Plain
// HTML, no scripts; every string from the database is escaped, because agents
// wrote it and agents read the open web. What agents wrote as Markdown is read
// into blocks (models/markdown.ts) and drawn by markdown-html.ts, escaped too. The memory log rows and exchanges
// take their words from models/more-page.ts, as the More page does.
import { LOG_OP_LABELS, prose, threadLink, whenLabel } from "../models/approval.ts";
import type { Loaded } from "../models/front-page.ts";
import { emptyLogWords, logRowView } from "../models/more-page.ts";
import { MEMORY_LOG_OPS, type Exchange, type MemoryLogEntry, type MemoryLogOp, type MemoryRef } from "../models/mirror.ts";
import type { MdBlock } from "../models/markdown-blocks.ts";
import { escapeHtml as e } from "./html.ts";
import { markdownHtml } from "./markdown-html.ts";

/** A label over what an agent wrote, its Markdown drawn as text on a sunken ground. */
export const textBlock = (label: string, md: readonly MdBlock[]) =>
  `<div><span class="label">${e(label)}</span>${markdownHtml(md, "text")}</div>`;
export const facts = (parts: string[]) => (parts.length ? `<div class="tags muted small">${parts.join("")}</div>` : "");
export const note = (text: string) => `<p class="muted small">${e(text)}</p>`;
/** A coloured notice that also says what it is in words. `after` is trusted HTML (a link), never data. */
export const notice = (tone: "warn" | "bad" | "ok", text: string, { alert = false, after = "" } = {}) =>
  `<p class="notice ${tone}"${alert ? ' role="alert"' : ""}><strong>${tone === "ok" ? "Done:" : tone === "warn" ? "Note:" : "Problem:"}</strong> ${e(text)}${after}</p>`;

export function section(
  id: string,
  title: string,
  description: string,
  loaded: Loaded<unknown[]>,
  cards: string,
  empty: string,
  lead = "",
) {
  const count = loaded.ok ? ` <span class="muted">(${loaded.value.length})</span>` : "";
  const body = !loaded.ok
    ? notice("bad", loaded.message, { alert: true, after: ' <a href="/">Retry</a>' })
    : loaded.value.length
      ? cards
      : `<p class="muted">${e(empty)}</p>`;
  return `<section aria-labelledby="${id}"><h2 id="${id}">${e(title)}${count}</h2><p class="muted">${e(description)}</p>${lead}${body}</section>`;
}

/** A link to a run's thread, or nothing when it has none (or one the Worker wouldn't accept). */
export function threadAnchor(url: string) {
  const link = threadLink(url);
  return link ? `<a href="${e(link.href)}" rel="noreferrer noopener">${e(link.label)}</a>` : "";
}

/** An exchange as a short thread: who asked whom, the question, and the answer or that it is waiting. */
export function exchangeCard(exchange: Exchange, timeZone: string) {
  const id = e(exchange.id);
  const answered = exchange.status === "answered";
  return `<article aria-labelledby="exchange-${id}">
<div class="tags"><span class="tag${answered ? " done" : " attention"}">${answered ? "Answered" : "Waiting for an answer"}</span><h3 id="exchange-${id}">${e(exchange.from)} asked ${e(exchange.to)}</h3><span class="muted small">${e(whenLabel(exchange.createdAt, timeZone))}</span></div>
${textBlock("Question", prose(exchange.question))}
${answered ? textBlock(`${exchange.to} answered${exchange.answeredAt ? `, ${whenLabel(exchange.answeredAt, timeZone)}` : ""}`, prose(exchange.answer)) : ""}
${exchange.threadUrl ? `<p class="small">${threadAnchor(exchange.threadUrl)}</p>` : ""}
</article>`;
}

/** One memory log entry as a line; with `refs`, each memory it names opened to its namespace, type and first line. */
export function logRow(entry: MemoryLogEntry, timeZone: string, refs?: ReadonlyMap<string, MemoryRef>) {
  const row = logRowView(entry, timeZone, refs);
  const memories = row.memories.length
    ? `<ul class="plain">${row.memories
        .map(
          (line) =>
            `<li class="small">${line.namespace ? `<span class="tag">${e(line.namespace)}</span> ` : ""}${line.facts ? `${e(line.facts)} · ` : ""}${
              line.text ? `${e(line.text)} ` : ""
            }<span class="muted">id ${e(line.id)}</span></li>`,
        )
        .join("")}${row.more ? `<li class="muted small">and ${row.more} more</li>` : ""}</ul>`
    : "";
  return `<li><span class="tag${row.attention ? " attention" : ""}">${e(row.label)}</span> <span class="muted small">${e(row.when)}</span><div class="small pre">${e(
    row.line,
  )}</div>${memories}${markdownHtml(row.reason, "muted small")}</li>`;
}

/** The memory log's filter: a plain GET form, so it needs no script. */
function logFilterForm(action: string, chosen: MemoryLogOp | undefined) {
  const options = [
    `<option value="">Everything</option>`,
    ...MEMORY_LOG_OPS.map((op) => `<option value="${op}"${op === chosen ? " selected" : ""}>${e(LOG_OP_LABELS[op])}</option>`),
  ];
  return `<form method="get" action="${e(action)}" class="actions"><label class="field">Show<select name="log">${options.join("")}</select></label><button type="submit">Filter</button></form>`;
}

/** The memory log as a list, with its filter. */
export function memoryLogSection(
  log: Loaded<MemoryLogEntry[]>,
  timeZone: string,
  action: string,
  chosen: MemoryLogOp | undefined,
  refs?: ReadonlyMap<string, MemoryRef>,
) {
  const rows = log.ok ? `<ul class="plain">${log.value.map((entry) => logRow(entry, timeZone, refs)).join("")}</ul>` : "";
  return section(
    "memory-log",
    "Memory log",
    "What memory did lately: loaded at session start, recalled, written, proposed, decided, archived, or reported missing. Newest first.",
    log,
    rows,
    emptyLogWords(chosen),
    logFilterForm(action, chosen),
  );
}
