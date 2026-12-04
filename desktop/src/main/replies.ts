// Writes a reply the owner typed into the folder their routines read (see
// shared/replies.ts for the names and text). Files are 0600 and folders 0700,
// and nothing is ever written outside the chosen folder.
import { appendFileSync, chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { replyFile, type Reply } from "../shared/replies.ts";

export class ReplyError extends Error {}

export function writeReply(root: string, reply: Reply, now: Date): string {
  if (!root || !isAbsolute(root)) throw new ReplyError("Choose a replies folder in Connections first.");
  if (!existsSync(root)) throw new ReplyError("The replies folder isn't there any more. Choose it again in Connections.");
  const file = replyFile(reply, now);
  const target = resolve(root, file.path);
  const rel = relative(resolve(root), target);
  if (rel.startsWith("..") || isAbsolute(rel)) throw new ReplyError("Refused a reply path outside the replies folder.");
  const folder = dirname(target);
  if (!existsSync(folder)) mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (file.append) appendFileSync(target, file.text, { mode: 0o600 });
  else writeFileSync(target, file.text, { mode: 0o600, flag: "wx" });
  chmodSync(target, 0o600);
  return join(root, file.path);
}
