// Images the owner drops or pastes into a message box. T3 Code's `t3 thread
// send` and `thread start` take text only (no attachment flag as of t3
// 0.1.13), so main saves each image in the app's own folder and the message
// carries its path in a block the agent reads: a local agent opens the file
// itself. The window shows that block as a row of image chips, never as raw
// paths. Pure, tested.

/** What the app accepts: still images a coding agent can open, by their first bytes. */
export const IMAGE_TYPES = ["png", "jpeg", "gif", "webp"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGES = 6;

const EXT: Record<ImageType, string> = { png: "png", jpeg: "jpg", gif: "gif", webp: "webp" };

/** An attachment as main stores it: a random id and the image's own extension. */
export const ATTACHMENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:png|jpg|gif|webp)$/;

export const attachmentName = (uuid: string, type: ImageType) => `${uuid}.${EXT[type]}`;

const starts = (b: Uint8Array, sig: readonly number[], at = 0) => sig.every((x, i) => b[at + i] === x);

/** The image type from the file's first bytes; undefined for anything else, whatever its name says. */
export function sniffImage(b: Uint8Array): ImageType | undefined {
  if (starts(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (starts(b, [0xff, 0xd8, 0xff])) return "jpeg";
  if (starts(b, [0x47, 0x49, 0x46, 0x38]) && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) return "gif";
  if (starts(b, [0x52, 0x49, 0x46, 0x46]) && starts(b, [0x57, 0x45, 0x42, 0x50], 8)) return "webp";
  return undefined;
}

/** Why an image can't be attached, in the owner's words; undefined when it can. */
export function refuseImage(b: Uint8Array, already: number): string | undefined {
  if (already >= MAX_IMAGES) return `Up to ${MAX_IMAGES} images per message.`;
  if (b.byteLength > MAX_IMAGE_BYTES) return "That image is over 10 MB.";
  if (!sniffImage(b)) return "Only PNG, JPEG, GIF and WebP images can be attached.";
  return undefined;
}

const head = (app: string) => `Attached images (saved on this Mac by ${app}; open each file to see it):`;
const HEAD = head("Life Journey");
/** Messages sent before the rename carry the old name; they still show their images. */
const HEADS = [HEAD, head("Life Alert")] as const;

/** The message with its images' paths in a block at the end; the text alone when there are none. */
export function withAttachments(text: string, paths: readonly string[]): string {
  const t = text.trim();
  if (!paths.length) return t;
  const block = [HEAD, ...paths.map((p) => `- ${p}`)].join("\n");
  return t ? `${t}\n\n${block}` : block;
}

/** A message split into the owner's words and the images it carried (their file names). */
export function splitAttachments(message: string): { text: string; images: string[] } {
  const found = HEADS.map((h) => ({ h, at: message.lastIndexOf(h) })).reduce((a, b) => (b.at > a.at ? b : a));
  const at = found.at;
  if (at < 0) return { text: message, images: [] };
  const lines = message
    .slice(at + found.h.length)
    .trim()
    .split("\n");
  const images: string[] = [];
  for (const l of lines) {
    const m = /^- (\/.+)$/.exec(l.trim());
    if (!m?.[1]) return { text: message, images: [] };
    images.push(m[1].split("/").at(-1) ?? m[1]);
  }
  return { text: message.slice(0, at).trim(), images };
}
