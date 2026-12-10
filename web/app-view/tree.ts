// The view as a plain tree of elements and text, before it touches the DOM:
// draw.ts builds it from a tool result, mount.ts turns it into elements with
// createElement and text nodes only. Keeping the drawing pure lets the tests
// read exactly what the view would show (serialize, below) without a browser.

/** What a button in the view does when pressed: send the owner's answer, or their decision, through the host. */
export type Action =
  | { kind: "answer"; id: string; updatedAt: string; agent: string }
  | { kind: "decide"; id: string; decision: "approve" | "reject"; headline: string };

export interface ViewNode {
  readonly tag: string;
  /** An SVG element (the brief's charts), created in the SVG namespace. */
  readonly svg: boolean;
  readonly attrs: Readonly<Record<string, string>>;
  readonly kids: readonly Kid[];
  /** A link's address, already resolved by the model's viewHref: pressing it asks the host to open it. */
  readonly open: string | null;
  /** A button's action. */
  readonly action: Action | null;
}

/** A child: an element, or text (always a text node, never markup). */
export type Kid = ViewNode | string;

type Props = { attrs?: Record<string, string>; open?: string | null; action?: Action | null; svg?: boolean };

/** An element: `tag.class.class` sets its classes. Empty strings, nulls and false among the children are left out. */
export function h(spec: string, props: Props | null, ...kids: readonly (Kid | null | false | readonly (Kid | null | false)[])[]): ViewNode {
  const [tag = "div", ...classes] = spec.split(".");
  const attrs = { ...(props?.attrs ?? {}) };
  if (classes.length) attrs.class = [attrs.class, ...classes].filter(Boolean).join(" ");
  const flat: Kid[] = [];
  for (const kid of kids.flat()) if (kid !== null && kid !== false && kid !== "") flat.push(kid);
  return { tag, svg: props?.svg ?? false, attrs, kids: flat, open: props?.open ?? null, action: props?.action ?? null };
}

/** Attributes the view may set; anything else (event handlers, inline styles, srcdoc) is never written. */
export const SAFE_ATTRIBUTE =
  /^(class|id|role|title|type|name|rows|maxlength|start|href|rel|open|viewBox|preserveAspectRatio|points|x1|x2|y1|y2|offset|fill|vector-effect|aria-[a-z]+)$/;

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The tree as HTML, every text and attribute escaped: what the tests read. The view itself never builds HTML. */
export function serialize(node: Kid): string {
  if (typeof node === "string") return escape(node);
  const attrs = Object.entries(node.attrs)
    .filter(([name]) => SAFE_ATTRIBUTE.test(name))
    .map(([name, value]) => ` ${name}="${escape(value)}"`)
    .join("");
  const action = node.action ? ` data-action="${node.action.kind}"` : "";
  return `<${node.tag}${attrs}${action}>${node.kids.map(serialize).join("")}</${node.tag}>`;
}
