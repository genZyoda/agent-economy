// Saves images the owner drops or pastes into a message box (0600 files in a
// 0700 folder), so a message can carry their paths to a local agent (see
// shared/attachments.ts). Only images, by their first bytes; only ids main
// made itself resolve to paths; never a link followed. Images older than two
// weeks are cleared at start.
//
// They live in a folder of their own beside the app's data folder, never in
// it: the kit asks the agents' file tools to refuse the data folder (it holds
// tokens.json and this Mac's pass), and the agent has to open these.
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  fchmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  rmdirSync,
  rmSync,
  utimesSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { ATTACHMENT_ID, attachmentName, MAX_IMAGES, refuseImage, sniffImage } from "../shared/attachments.ts";

export class AttachmentError extends Error {}

/** The attachments folder for an app data folder: its sibling "<name> Attachments", outside the folder agents are refused. */
export const attachmentsFolder = (userData: string) => join(dirname(userData), `${basename(userData)} Attachments`);
/** Where attachments were kept before: inside the app data folder, which agents can't read. */
export const formerAttachmentsFolder = (userData: string) => join(userData, "attachments");

const KEEP_MS = 14 * 24 * 3_600_000;

function folder(dir: string): string {
  let st;
  try {
    st = lstatSync(dir);
  } catch {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    st = lstatSync(dir);
  }
  if (st.isSymbolicLink() || !st.isDirectory()) throw new AttachmentError("Refused: the attachments folder is a link.");
  chmodSync(dir, 0o700);
  return dir;
}

/** Saves one image and returns its id; refuses anything that isn't a PNG, JPEG, GIF or WebP under 10 MB. */
export function saveAttachment(dir: string, bytes: Uint8Array): string {
  const why = refuseImage(bytes, 0);
  const type = sniffImage(bytes);
  if (why || !type) throw new AttachmentError(why ?? "That isn't an image.");
  const id = attachmentName(randomUUID(), type);
  const fd = openSync(join(folder(dir), id), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    fchmodSync(fd, 0o600);
    writeSync(fd, bytes);
  } finally {
    closeSync(fd);
  }
  return id;
}

/** The paths of images saved here, by id; refuses an id main didn't make or a file that isn't there. */
export function attachmentPaths(dir: string, ids: readonly string[]): string[] {
  if (ids.length > MAX_IMAGES) throw new AttachmentError(`Up to ${MAX_IMAGES} images per message.`);
  return [...new Set(ids)].map((id) => {
    if (!ATTACHMENT_ID.test(id)) throw new AttachmentError("That isn't an image attached here.");
    const path = join(dir, id);
    let st;
    try {
      st = lstatSync(path);
    } catch {
      throw new AttachmentError("An attached image isn't there any more. Attach it again.");
    }
    if (!st.isFile() || st.isSymbolicLink()) throw new AttachmentError("That isn't an image attached here.");
    return path;
  });
}

/** Clears images older than two weeks; a message sent with one has long been read by then. */
export function pruneAttachments(dir: string, now = Date.now()): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!ATTACHMENT_ID.test(name)) continue;
    const path = join(dir, name);
    try {
      const st = lstatSync(path);
      if (st.isFile() && now - st.mtimeMs > KEEP_MS) rmSync(path);
    } catch {
      // Gone already.
    }
  }
}

/**
 * Copies images saved in the former folder into the current one, so an id made
 * before the update still resolves to a path an agent can open; only the app's
 * own image names, only plain files, never over one already there, keeping each
 * image's time so the two-week clear-out counts from when it was saved. The
 * originals stay where they are, since text already written (a sent message, a
 * brief reply) names them, until the clear-out takes them; the former folder goes
 * once that has emptied it.
 */
export function copyAttachments(from: string, to: string): void {
  let names: string[];
  try {
    const st = lstatSync(from);
    if (st.isSymbolicLink() || !st.isDirectory()) return;
    names = readdirSync(from);
  } catch {
    return;
  }
  for (const name of names) {
    if (!ATTACHMENT_ID.test(name)) continue;
    const path = join(from, name);
    try {
      const st = lstatSync(path);
      if (!st.isFile()) continue;
      const target = join(folder(to), name);
      // Copied under a name no id matches, and linked into place only once whole, so
      // an interrupted copy never leaves a truncated image an id would resolve to.
      const part = join(to, `.${name}.part`);
      rmSync(part, { force: true });
      copyFileSync(path, part, constants.COPYFILE_EXCL);
      chmodSync(part, 0o600);
      utimesSync(part, st.atime, st.mtime);
      try {
        linkSync(part, target);
      } finally {
        rmSync(part, { force: true });
      }
    } catch {
      // Already there, or unreadable: the original stays, nothing is lost.
    }
  }
}

/** Clears the former folder's images on the same two-week clock, and the folder once it is empty. */
export function pruneFormerAttachments(from: string, now = Date.now()): void {
  try {
    const st = lstatSync(from);
    if (st.isSymbolicLink() || !st.isDirectory()) return;
  } catch {
    return;
  }
  pruneAttachments(from, now);
  try {
    rmdirSync(from);
  } catch {
    // Not empty yet: something in it is newer than two weeks, or isn't ours, and it stays.
  }
}
