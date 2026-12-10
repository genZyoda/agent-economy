// The view's tree (tree.ts) as elements: createElement, createElementNS and
// text nodes, nothing else. No HTML is ever parsed: every string is a text
// node, and only the attributes SAFE_ATTRIBUTE names are set, so no event
// handler or inline style can come from data. Links and buttons are wired
// to the handlers main.ts gives, which go through the host.
import { SAFE_ATTRIBUTE, type Action, type Kid } from "./tree.ts";

const SVG = "http://www.w3.org/2000/svg";

export interface Handlers {
  /** Ask the host to open an address the model resolved. */
  open: (url: string) => void;
  /** Run a button's action; `button` is the pressed one, inside its form. */
  act: (action: Action, button: HTMLButtonElement) => void;
}

export function mount(node: Kid, handlers: Handlers): Node {
  if (typeof node === "string") return document.createTextNode(node);
  const element = node.svg ? document.createElementNS(SVG, node.tag) : document.createElement(node.tag);
  for (const [name, value] of Object.entries(node.attrs)) if (SAFE_ATTRIBUTE.test(name)) element.setAttribute(name, value);
  for (const kid of node.kids) element.appendChild(mount(kid, handlers));
  const { open, action } = node;
  if (open !== null)
    element.addEventListener("click", (event) => {
      event.preventDefault();
      handlers.open(open);
    });
  if (action !== null && element instanceof HTMLButtonElement) {
    const button = element;
    button.addEventListener("click", (event) => {
      event.preventDefault();
      handlers.act(action, button);
    });
  }
  return element;
}
