// Brings what is on screen in line with freshly drawn HTML by changing only
// what differs, so a poll or a streamed reply never re-creates the messages
// already shown: their nodes, selection, scroll and layout stay put, and only
// the new words are added. The chat is append-only, so children are matched by
// position; an element whose tag (or data-key) changed is replaced whole.

/** Same kind of node at the same place: kept and updated rather than replaced. */
function sameKind(a: Node, b: Node): boolean {
  if (a.nodeType !== b.nodeType) return false;
  if (a instanceof Element && b instanceof Element)
    return a.tagName === b.tagName && a.getAttribute("data-key") === b.getAttribute("data-key");
  return true;
}

export function syncAttributes(from: Element, to: Element): void {
  for (const { name } of [...from.attributes]) if (!to.hasAttribute(name)) from.removeAttribute(name);
  for (const { name, value } of [...to.attributes]) if (from.getAttribute(name) !== value) from.setAttribute(name, value);
}

/** Makes `from`'s children match `to`'s, touching only what differs. `to` is consumed. */
export function morphChildren(from: Node, to: Node): void {
  const have = [...from.childNodes];
  const want = [...to.childNodes];
  want.forEach((next, i) => {
    const cur = have[i];
    if (!cur) {
      from.appendChild(next);
      return;
    }
    if (!sameKind(cur, next)) {
      from.replaceChild(next, cur);
      return;
    }
    if (cur instanceof Element && next instanceof Element) {
      syncAttributes(cur, next);
      // A field the owner may be typing in keeps its own value.
      if (!(cur instanceof HTMLTextAreaElement || cur instanceof HTMLInputElement)) morphChildren(cur, next);
    } else if (cur.nodeValue !== next.nodeValue) cur.nodeValue = next.nodeValue;
  });
  for (const extra of have.slice(want.length)) extra.remove();
}

/** Makes `el`'s contents match `html`, touching only what differs. */
export function morphInner(el: Element, html: string): void {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  morphChildren(el, tpl.content);
}
