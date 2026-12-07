// Markdown blocks (models/markdown.ts) as HTML text, for the pages that are
// built as strings: the server-rendered pages here and the desktop app's
// windows. Every string from the text is escaped, and the only tags are the
// ones written in this file, so nothing an agent wrote becomes markup. How a
// link is drawn is the caller's: an anchor on a web page, a button the desktop
// app opens through its own allowlist. Pure, tested; it imports nothing but
// the block types, so the desktop bundle carries no page styles.
import type { MdBlock, MdInline } from "../models/markdown-blocks.ts";

/** Text made safe to put in HTML, in an element or a quoted attribute: the same escape as views/html.ts. */
export const escapeText = (s: string) => s.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** A link as HTML: `href` is an address the reader's link check accepted, `label` is already-escaped HTML. */
export type DrawLink = (href: string, label: string) => string;

/** A link as an anchor, for a web page. */
export const anchorLink: DrawLink = (href, label) => `<a href="${escapeText(href)}" rel="noreferrer noopener">${label}</a>`;

export function inlinesHtml(nodes: readonly MdInline[], link: DrawLink = anchorLink): string {
  return nodes
    .map((node) => {
      switch (node.kind) {
        case "text":
          return escapeText(node.text);
        case "strong":
        case "em":
        case "del":
          return `<${node.kind}>${inlinesHtml(node.children, link)}</${node.kind}>`;
        case "code":
          return `<code>${escapeText(node.text)}</code>`;
        case "break":
          return "<br>";
        case "link":
          return link(node.href, inlinesHtml(node.children, link));
        default: {
          const _exhaustive: never = node;
          return _exhaustive;
        }
      }
    })
    .join("");
}

/** A list item's blocks: one paragraph reads as a line, not a paragraph. */
function itemHtml(blocks: readonly MdBlock[], link: DrawLink): string {
  const only = blocks[0];
  if (blocks.length === 1 && only?.kind === "paragraph") return inlinesHtml(only.children, link);
  return blocksHtml(blocks, link);
}

function blockHtml(block: MdBlock, link: DrawLink): string {
  switch (block.kind) {
    case "heading": {
      // The card or bubble has its own title: headings in the text sit under it, h4 for # and ##, h5 below.
      const tag = block.level === "major" ? "h4" : "h5";
      return `<${tag}>${inlinesHtml(block.children, link)}</${tag}>`;
    }
    case "paragraph":
      return `<p>${inlinesHtml(block.children, link)}</p>`;
    case "list": {
      const items = block.items
        .map((item) => {
          const box =
            item.checked === null
              ? ""
              : `<span class="md-task" aria-hidden="true">${item.checked ? "☑" : "☐"}</span><span class="visually-hidden">${item.checked ? "Done: " : "To do: "}</span> `;
          return `<li${item.checked === null ? "" : ' class="task"'}>${box}${itemHtml(item.blocks, link)}</li>`;
        })
        .join("");
      return block.ordered ? `<ol${block.start === 1 ? "" : ` start="${Math.trunc(block.start)}"`}>${items}</ol>` : `<ul>${items}</ul>`;
    }
    case "code":
      return `<pre><code>${escapeText(block.text)}</code></pre>`;
    case "quote":
      return `<blockquote>${blocksHtml(block.blocks, link)}</blockquote>`;
    case "rule":
      return "<hr>";
    case "table": {
      const row = (cells: readonly MdInline[][], tag: "th" | "td") =>
        `<tr>${cells.map((cell) => `<${tag}>${inlinesHtml(cell, link)}</${tag}>`).join("")}</tr>`;
      return `<div class="md-table"><table><thead>${row(block.header, "th")}</thead><tbody>${block.rows.map((r) => row(r, "td")).join("")}</tbody></table></div>`;
    }
    default: {
      const _exhaustive: never = block;
      return _exhaustive;
    }
  }
}

/** Blocks as HTML, with no wrapper. */
export function blocksHtml(blocks: readonly MdBlock[], link: DrawLink = anchorLink): string {
  return blocks.map((block) => blockHtml(block, link)).join("");
}

/** Blocks as a column of text: the `.md` element the stylesheets dress. */
export const markdownHtml = (blocks: readonly MdBlock[], className = "", link: DrawLink = anchorLink): string =>
  blocks.length ? `<div class="${className ? `md ${escapeText(className)}` : "md"}">${blocksHtml(blocks, link)}</div>` : "";
