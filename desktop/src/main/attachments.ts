// Saves images the owner drops or pastes into a message box, in the app's own
// folder (0600 files in a 0700 folder), so a message can carry their paths to
// a local agent (see shared/attachments.ts). Only images, by their first
// bytes; only ids main made itself resolve to paths; never a link followed.
// Images older than two weeks are cleared at start.
import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, constants, fchmodSync, lstatSync, mkdirSync, openSync, readdirSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { ATTACHMENT_ID, attachmentName, MAX_IMAGES, refuseImage, sniffImage } from "../shared/attachments.ts";

export class AttachmentError extends Error {}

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
