// Every place the app hands something to the OS: a link to the browser or T3
// Code, the sign-in browser, Finder, the clipboard and native dialogs. The
// normal app uses the OS; agent test mode (shared/agent-test.ts) writes each
// one to the hand-off log in its throwaway data folder instead, so a test can
// assert on it and nothing reaches the owner's screen.
import { appendFileSync } from "node:fs";
import { clipboard, dialog, shell, type BrowserWindow, type MessageBoxOptions, type OpenDialogOptions } from "electron";
import type { HandOff } from "../shared/agent-test.ts";

export interface Hands {
  /** Opens an already-checked link in the browser or T3 Code; rejects when the OS couldn't. */
  open(url: string): Promise<void>;
  /** Opens the sign-in page; rejects when the browser couldn't be opened. */
  signInBrowser(url: string): Promise<void>;
  reveal(path: string): void;
  copy(text: string): void;
  /** A question with buttons; the index of the button pressed (cancelId in agent test mode). */
  ask(parent: BrowserWindow | undefined, opts: MessageBoxOptions): Promise<number>;
  /** A folder picker; undefined when cancelled (always, in agent test mode). */
  pickFolder(parent: BrowserWindow | undefined, opts: OpenDialogOptions): Promise<string | undefined>;
}

export const osHands: Hands = {
  open: (url) => shell.openExternal(url),
  signInBrowser: (url) => shell.openExternal(url),
  reveal: (path) => shell.showItemInFolder(path),
  copy: (text) => clipboard.writeText(text),
  ask: async (parent, opts) => (parent ? await dialog.showMessageBox(parent, opts) : await dialog.showMessageBox(opts)).response,
  pickFolder: async (parent, opts) => {
    const r = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
    return r.canceled ? undefined : r.filePaths[0];
  },
};

/** Hands that only write what they would have done to `file`, one JSON line each. */
export function loggedHands(file: string): Hands & { note(h: HandOff): void } {
  const note = (h: HandOff) => appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...h })}\n`, { mode: 0o600 });
  return {
    note,
    open: async (url) => note({ kind: "open", url }),
    signInBrowser: async (url) => note({ kind: "signIn", url }),
    reveal: (path) => note({ kind: "reveal", path }),
    copy: (text) => note({ kind: "clipboard", text }),
    ask: async (_parent, opts) => {
      note({ kind: "dialog", title: opts.message });
      return opts.cancelId ?? 0;
    },
    pickFolder: async (_parent, opts) => {
      note({ kind: "dialog", title: opts.title ?? "Choose a folder" });
      return undefined;
    },
  };
}
