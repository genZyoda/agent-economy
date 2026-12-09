// How the app's message boxes behave, as pure rules: what Enter does, when
// Send can be pressed, whether what's typed is worth a Markdown preview, and
// whether a conversation is scrolled to its newest message. The renderer
// wires these to the boxes and lists; the rules themselves are tested here.

/** The keys a keydown carries that decide what Enter does. */
export interface EnterKey {
  key: string;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  /** True while an input method is composing (Japanese, Chinese, accents…): Enter picks the word, never sends. */
  isComposing: boolean;
  /** Older engines flag a composing Enter with keyCode 229 only. */
  keyCode?: number;
}

/**
 * What Enter does in a message box: Enter or ⌘/Ctrl+Enter sends; Shift+Enter
 * or Option+Enter is a new line; Enter that confirms an input method's word
 * does neither. In a long-form box (`longForm`, free writing) Enter is a new
 * line and only ⌘/Ctrl+Enter sends.
 */
export function enterAction(e: EnterKey, longForm = false): "send" | "newline" | "none" {
  if (e.key !== "Enter") return "none";
  if (e.isComposing || e.keyCode === 229) return "none";
  if (e.metaKey || e.ctrlKey) return "send";
  if (e.shiftKey || e.altKey || longForm) return "newline";
  return "send";
}

/**
 * Whether Send can be pressed: some words, or (where the box takes them alone)
 * an image. Whitespace alone is nothing.
 */
export function canSend(text: string, attachments = 0, imagesAlone = true): boolean {
  return text.trim().length > 0 || (imagesAlone && attachments > 0);
}

/** Characters that make text read differently as Markdown than as typed. */
const MARKS = /[*_`#~|]|\[[^\]\n]*\]\(|^\s*(?:[-+>]|\d+[.)])\s/m;

/** Whether what's typed has Markdown in it, so a preview shows what it will look like once sent. */
export const hasMarkdown = (text: string): boolean => MARKS.test(text);

/** A scroll box's measures. */
export interface ScrollBox {
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
}

/** How close to the end still counts as reading the newest message. */
export const NEAR_BOTTOM = 40;

/** Whether the box is at (or within a line of) its newest message. */
export const atBottom = (b: ScrollBox, slack = NEAR_BOTTOM): boolean => b.scrollTop + b.clientHeight >= b.scrollHeight - slack;
