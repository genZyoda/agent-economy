// Writes a reply the owner typed into the folder their routines read (see
// shared/replies.ts for the names and text). Files are 0600 and folders 0700,
// and nothing is ever written outside the chosen folder: the folder must be
// inside the home folder (symlinks followed), and no folder or file below it
// may be a symlink, so a planted link can't send a write elsewhere.
import { chmodSync, closeSync, constants, fchmodSync, lstatSync, mkdirSync, openSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { withAttachments } from "../shared/attachments.ts";
import { replyFile, type Reply } from "../shared/replies.ts";
import { insideHome } from "./api.ts";

export class ReplyError extends Error {}

function lstatOrNull(path: string) {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

/** Writes the reply, with the paths of the images it carried (saved in the app's own folder) at the end. */
export function writeReply(root: string, reply: Reply, now: Date, home = homedir(), images: readonly string[] = []): string {
  if (!root) throw new ReplyError("Choose a replies folder in Connections first.");
  const real = insideHome(root, home);
  if (!real) throw new ReplyError("The replies folder isn't there any more, or isn't in your home folder. Choose it again in Connections.");
  const plain = replyFile(reply, now);
  // The block goes after the reply, keeping the reply's own leading newline (an appended plan entry starts with one).
  const file = images.length ? { ...plain, text: `${plain.text.trimEnd()}\n\n${withAttachments("", images)}\n` } : plain;
  const target = resolve(real, file.path);
  const rel = relative(real, target);
  if (!rel || rel.startsWith("..") || rel.startsWith(sep)) throw new ReplyError("Refused a reply path outside the replies folder.");

  // Each folder between the replies folder and the file: create it 0700, or
  // check the one there is a real folder (not a link) and tighten it.
  const parts = rel.split(sep);
  let dir = real;
  for (const part of parts.slice(0, -1)) {
    dir = join(dir, part);
    const st = lstatOrNull(dir);
    if (!st) mkdirSync(dir, { mode: 0o700 });
    else if (st.isSymbolicLink() || !st.isDirectory())
      throw new ReplyError("Refused: something in the replies folder is a link, not a folder.");
    chmodSync(dir, 0o700);
  }

  // O_NOFOLLOW: a link planted where the file goes is refused, not followed.
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | (file.append ? constants.O_APPEND : constants.O_EXCL);
  let fd: number;
  try {
    fd = openSync(target, flags, 0o600);
  } catch (e) {
    const code = e instanceof Error && "code" in e ? e.code : "";
    if (code === "EEXIST") throw new ReplyError("A reply with that name is already there; try again in a moment.");
    if (code === "ELOOP") throw new ReplyError("Refused: the reply file is a link.");
    throw e;
  }
  try {
    fchmodSync(fd, 0o600);
    writeSync(fd, file.text);
  } finally {
    closeSync(fd);
  }
  return join(real, file.path);
}
