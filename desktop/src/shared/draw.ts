// What an agent wrote, drawn for the window as Markdown: the questions,
// summaries, proposals and notes in the detail pane, and the sections of a
// morning or night brief. Links open through main's allowlist, home-folder
// files show in Finder, everything else is text (markdown.ts: the back
// office's one reader, every string escaped). Pure strings, no DOM, tested.
import { blocksToHtml, inlinesToHtml, previewBlocks, readMarkdown, type LinkedFile, type MdBlock, type MdInline } from "./markdown.ts";

/**
 * The window is redrawn often and the same texts come round again, so what
 * was drawn is kept by its source.
 */
const drawn = new Map<string, string>();
function keep(key: string, draw: () => string): string {
  const had = drawn.get(key);
  if (had !== undefined) return had;
  if (drawn.size > 600) drawn.clear();
  const html = draw();
  drawn.set(key, html);
  return html;
}
const filesKey = (files: readonly LinkedFile[]) => files.map((f) => `${f.raw}>${f.target}`).join("|");

/** A whole text: a question, what the agent did. A path it links to shows in Finder once main found the file. */
export const rich = (text: string, files: readonly LinkedFile[] = []): string =>
  keep(`rich\0${filesKey(files)}\0${text}`, () => `<div class="md">${blocksToHtml(readMarkdown(text, { paths: [] }), files)}</div>`);

/**
 * The start of a text (a proposal, a task's notes, a pull request's
 * description), cut on its Markdown's structure at a word, never inside a
 * link, code or a `**`. `faithful` hides nothing, for a proposal the owner
 * approves: a link shows its address too.
 */
export const richStart = (text: string, max: number, faithful = false): string =>
  keep(
    `start\0${max}\0${faithful}\0${text}`,
    () => `<div class="md">${blocksToHtml(previewBlocks(text, max, { faithful }), [], faithful)}</div>`,
  );

/**
 * A whole text the owner reviews before approving (what a memory says now,
 * and once approved): read `faithful`, so nothing is hidden and a link shows
 * its address and title beside its label. Never cut.
 */
export const richFaithful = (text: string): string =>
  keep(`faithful\0${text}`, () => `<div class="md">${blocksToHtml(readMarkdown(text, { faithful: true }), [], true)}</div>`);

/** A list item's own line and what sits under it. */
export function itemParts(blocks: readonly MdBlock[]): { line: readonly MdInline[]; under: readonly MdBlock[] } {
  const [first, ...rest] = blocks;
  return first?.kind === "paragraph" ? { line: first.children, under: rest } : { line: [], under: blocks };
}

/**
 * A brief section's Markdown in the reading view's own dress: small headings,
 * paragraphs, and lists as rows with a number or a dot, nested ones set in.
 * Anything else Markdown can say (code, a quote, a table, a rule) is drawn as
 * it is everywhere else in the app.
 */
export function readerBlocks(blocks: readonly MdBlock[], files: readonly LinkedFile[], depth = 0): string {
  return blocks
    .map((b) => {
      if (b.kind === "heading") return `<h4>${inlinesToHtml(b.children, files)}</h4>`;
      if (b.kind === "paragraph") return `<p>${inlinesToHtml(b.children, files)}</p>`;
      if (b.kind !== "list") return `<div class="md bm d${Math.min(3, depth)}">${blocksToHtml([b], files)}</div>`;
      return b.items
        .map((item, i) => {
          const { line, under } = itemParts(item.blocks);
          const mark = b.ordered ? `<span class="bn">${b.start + i}</span>` : `<span class="bd"></span>`;
          const box = item.checked === null ? "" : `<span class="md-task">${item.checked ? "☑" : "☐"}</span> `;
          return `<div class="bl d${Math.min(3, depth)} ${b.ordered ? "num" : ""}">${mark}<span>${box}${inlinesToHtml(line, files)}</span></div>${readerBlocks(under, files, depth + 1)}`;
        })
        .join("");
    })
    .join("");
}
