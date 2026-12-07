// Highlight a passage in a brief and comment on it, like review comments.
// Selecting text inside a brief's sections shows a small "Comment" button by
// the selection; it opens a box for the note. Each comment joins the brief's
// pending list (the tray app.ts draws), and the owner sends them together.
// The button and box live outside the app root, so re-rendering the window
// doesn't wipe a note being typed. Positions are set through the CSSOM, which
// the page's CSP allows (it forbids inline style attributes, not this).

import { cleanQuote } from "../shared/replies.ts";

export interface CommentHooks {
  /** The brief being read, if any. */
  briefId(): string | undefined;
  add(briefId: string, quote: string, text: string): void;
}

export function setupComments(hooks: CommentHooks): void {
  const btn = document.createElement("button");
  btn.className = "cm-btn";
  btn.type = "button";
  btn.textContent = "Comment";
  btn.hidden = true;

  const pop = document.createElement("div");
  pop.className = "cm-pop";
  pop.hidden = true;
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "Comment on this passage");
  const quoteEl = document.createElement("blockquote");
  const area = document.createElement("textarea");
  area.rows = 3;
  area.placeholder = "Your comment for Employee 0";
  const row = document.createElement("div");
  row.className = "cm-row";
  const hint = document.createElement("span");
  hint.className = "quiet";
  hint.textContent = "⌘↩ to add";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = "Cancel";
  const addBtn = document.createElement("button");
  addBtn.type = "button";
  addBtn.className = "primary";
  addBtn.textContent = "Add comment";
  row.append(hint, cancel, addBtn);
  pop.append(quoteEl, area, row);
  document.body.append(btn, pop);

  let pending: { briefId: string; quote: string; rect: DOMRect } | undefined;

  const place = (el: HTMLElement, rect: DOMRect, below: boolean) => {
    const w = el.offsetWidth || 120;
    const left = Math.min(Math.max(12, rect.left + rect.width / 2 - w / 2), window.innerWidth - w - 12);
    const top = below ? rect.bottom + 8 : Math.max(8, rect.top - el.offsetHeight - 8);
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(Math.min(top, window.innerHeight - el.offsetHeight - 12))}px`;
  };

  const closePop = () => {
    pop.hidden = true;
    area.value = "";
    pending = undefined;
  };

  /** The selection, when it sits inside one brief's sections and has text. */
  const selected = (): { quote: string; rect: DOMRect } | undefined => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return undefined;
    const range = sel.getRangeAt(0);
    const node = range.commonAncestorContainer;
    const el = node instanceof Element ? node : node.parentElement;
    if (!el?.closest(".rpage") || el.closest(".rh, .rb, .ctray, textarea, button")) return undefined;
    if (!el.closest(".bs") && !el.querySelector(".bs")) return undefined;
    const quote = cleanQuote(sel.toString());
    return quote ? { quote, rect: range.getBoundingClientRect() } : undefined;
  };

  document.addEventListener("mouseup", (e) => {
    if (e.target instanceof Node && (btn.contains(e.target) || pop.contains(e.target))) return;
    // Let the selection settle before reading it.
    window.setTimeout(() => {
      const briefId = hooks.briefId();
      const s = briefId ? selected() : undefined;
      if (!briefId || !s) {
        btn.hidden = true;
        return;
      }
      pending = { briefId, quote: s.quote, rect: s.rect };
      btn.hidden = false;
      place(btn, s.rect, false);
    }, 0);
  });

  btn.addEventListener("mousedown", (e) => e.preventDefault()); // keep the selection
  btn.addEventListener("click", () => {
    if (!pending) return;
    btn.hidden = true;
    quoteEl.textContent = pending.quote.length > 280 ? `${pending.quote.slice(0, 279)}…` : pending.quote;
    pop.hidden = false;
    place(pop, pending.rect, true);
    area.focus();
  });

  const add = () => {
    const text = area.value.trim();
    if (!pending || !text) return area.focus();
    hooks.add(pending.briefId, pending.quote, text);
    window.getSelection()?.removeAllRanges();
    closePop();
  };
  addBtn.addEventListener("click", add);
  cancel.addEventListener("click", closePop);
  area.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      add();
    }
    if (e.key === "Escape") {
      e.stopPropagation();
      closePop();
    }
  });
  // Scrolling or closing the brief puts the button away.
  document.addEventListener("scroll", () => (btn.hidden = true), true);
  window.addEventListener("resize", () => {
    btn.hidden = true;
    closePop();
  });
}
