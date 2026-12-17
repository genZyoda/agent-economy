import { describe, it } from "node:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, matchesGlob } from "node:path";
import { expect } from "./expect.ts";
import {
  ATTACHMENT_ID,
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
  refuseImage,
  sniffImage,
  splitAttachments,
  withAttachments,
} from "../src/shared/attachments.ts";
import {
  AttachmentError,
  attachmentPaths,
  attachmentsFolder,
  formerAttachmentsFolder,
  copyAttachments,
  pruneAttachments,
  pruneFormerAttachments,
  saveAttachment,
} from "../src/main/attachments.ts";
import { APP_DATA_NAMES, claudeAppRules, opencodeAppPatterns } from "../../kit/lib/install.ts";
import { chatEntries } from "../src/shared/chat.ts";
import type { SessionView } from "../src/shared/sessions.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
const GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

const throwsAttachment = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect(e instanceof AttachmentError).toBe(true);
    return;
  }
  throw new Error("expected an AttachmentError");
};

describe("images the owner attaches", () => {
  it("knows an image by its first bytes, never by its name", () => {
    expect(sniffImage(PNG)).toBe("png");
    expect(sniffImage(JPEG)).toBe("jpeg");
    expect(sniffImage(GIF)).toBe("gif");
    expect(sniffImage(WEBP)).toBe("webp");
    expect(sniffImage(SVG)).toBe(undefined);
    expect(sniffImage(new Uint8Array([0x25, 0x50, 0x44, 0x46]))).toBe(undefined);
    expect(sniffImage(new Uint8Array())).toBe(undefined);
  });

  it("refuses too many, too big, or not an image, in the owner's words", () => {
    expect(refuseImage(PNG, 0)).toBe(undefined);
    expect(refuseImage(PNG, MAX_IMAGES)).toMatch(/Up to 6/);
    const big = new Uint8Array(MAX_IMAGE_BYTES + 1);
    big.set(PNG);
    expect(refuseImage(big, 0)).toMatch(/10 MB/);
    expect(refuseImage(SVG, 0)).toMatch(/PNG, JPEG, GIF and WebP/);
  });

  it("puts the paths in a block at the end, and the window reads them back as images", () => {
    const msg = withAttachments("  Look at this  ", ["/Users/someone/a/1.png", "/Users/someone/a/2.jpg"]);
    expect(msg).toMatch(
      /^Look at this\n\nAttached images \(saved on this Mac by Life Journey; open each file to see it\):\n- \/Users\/someone\/a\/1\.png\n- \/Users\/someone\/a\/2\.jpg$/,
    );
    expect(splitAttachments(msg)).toEqual({ text: "Look at this", images: ["1.png", "2.jpg"] });
    expect(withAttachments("just words", [])).toBe("just words");
    expect(splitAttachments(withAttachments("", ["/x/1.png"]))).toEqual({ text: "", images: ["1.png"] });
    // Words that only look like the block's heading stay words.
    const quoted = "Attached images (saved on this Mac by Life Journey; open each file to see it):\nnot a list";
    expect(splitAttachments(quoted)).toEqual({ text: quoted, images: [] });
    // Sent before the app was renamed: still the owner's words plus chips.
    const before = "Look\n\nAttached images (saved on this Mac by Life Alert; open each file to see it):\n- /x/3.png";
    expect(splitAttachments(before)).toEqual({ text: "Look", images: ["3.png"] });
  });

  it("shows the owner's message as their words plus image chips, and matches it once T3 Code has it", () => {
    const msg = withAttachments("What's wrong here?", ["/tmp/a/1.png"]);
    const v: SessionView = {
      threadId: "th_1",
      title: "Do it · x",
      link: "",
      from: { kind: "task", itemId: "i1" },
      state: "working",
      latest: "",
      messages: [{ role: "you", text: msg }],
      unread: false,
      updatedAt: "2026-12-07T10:00:00.000Z",
    };
    expect(chatEntries(v, [])).toEqual([{ role: "you", text: "What's wrong here?", images: ["1.png"] }]);
  });
});

describe("saving attached images in the app's own folder", () => {
  it("saves 0600 in a 0700 folder under a random id and resolves only ids it made", () => {
    const root = mkdtempSync(join(tmpdir(), "la-att-"));
    const dir = join(root, "attachments");
    const id = saveAttachment(dir, PNG);
    expect(ATTACHMENT_ID.test(id)).toBe(true);
    expect(id.endsWith(".png")).toBe(true);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, id)).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(dir, id)).equals(Buffer.from(PNG))).toBe(true);
    expect(attachmentPaths(dir, [id, id])).toEqual([join(dir, id)]);
    throwsAttachment(() => attachmentPaths(dir, ["../../etc/passwd"]));
    throwsAttachment(() => attachmentPaths(dir, ["00000000-0000-0000-0000-000000000000.png"]));
    throwsAttachment(() => saveAttachment(dir, SVG));
    rmSync(root, { recursive: true });
  });

  it("refuses a folder or a file that is a link", () => {
    const root = mkdtempSync(join(tmpdir(), "la-att-"));
    mkdirSync(join(root, "elsewhere"));
    symlinkSync(join(root, "elsewhere"), join(root, "attachments"));
    throwsAttachment(() => saveAttachment(join(root, "attachments"), PNG));
    const dir = join(root, "real");
    const id = saveAttachment(dir, PNG);
    const linked = id.replace(/^./, id.startsWith("a") ? "b" : "a");
    symlinkSync(join(dir, id), join(dir, linked));
    throwsAttachment(() => attachmentPaths(dir, [linked]));
    rmSync(root, { recursive: true });
  });

  it("clears its own images after two weeks and leaves everything else", () => {
    const root = mkdtempSync(join(tmpdir(), "la-att-"));
    const old = saveAttachment(root, PNG);
    const fresh = saveAttachment(root, JPEG);
    writeFileSync(join(root, "notes.txt"), "keep");
    const past = new Date(Date.now() - 15 * 24 * 3_600_000);
    utimesSync(join(root, old), past, past);
    utimesSync(join(root, "notes.txt"), past, past);
    pruneAttachments(root);
    expect(existsSync(join(root, old))).toBe(false);
    expect(existsSync(join(root, fresh))).toBe(true);
    expect(existsSync(join(root, "notes.txt"))).toBe(true);
    pruneAttachments(join(root, "missing"));
    rmSync(root, { recursive: true });
  });
});

describe("where attachments are kept", () => {
  const home = "/Users/someone";
  const claudeGlobs = claudeAppRules().map((rule) => rule.replace(/^Read\(~\//, `${home}/`).replace(/\)$/, ""));
  const refused = (path: string) =>
    claudeGlobs.some((glob) => matchesGlob(path, glob)) || opencodeAppPatterns(home).some((glob) => matchesGlob(path, glob));

  it("keeps them where agents can open them, while the app's data folder stays refused", () => {
    for (const name of APP_DATA_NAMES) {
      const userData = join(home, "Library", "Application Support", name);
      expect(refused(join(userData, "tokens.json"))).toBe(true);
      expect(refused(join(formerAttachmentsFolder(userData), "a.png"))).toBe(true);
      const dir = attachmentsFolder(userData);
      expect(dir).toBe(join(home, "Library", "Application Support", `${name} Attachments`));
      expect(refused(join(dir, "00000000-0000-4000-8000-000000000000.png"))).toBe(false);
    }
  });

  it("copies images from the former folder, keeping the originals and their time, never overwriting", () => {
    const root = mkdtempSync(join(tmpdir(), "la-att-"));
    const userData = join(root, "Life Journey");
    const from = formerAttachmentsFolder(userData);
    const to = attachmentsFolder(userData);
    const copied = saveAttachment(from, PNG);
    const kept = saveAttachment(from, JPEG);
    const past = new Date(Date.now() - 3 * 24 * 3_600_000);
    utimesSync(join(from, copied), past, past);
    saveAttachment(to, GIF);
    writeFileSync(join(to, kept), "already here");
    writeFileSync(join(from, "notes.txt"), "keep");
    writeFileSync(join(to, `.${copied}.part`), "truncated by an interrupted copy");
    copyAttachments(from, to);
    expect(existsSync(join(to, `.${copied}.part`))).toBe(false);
    expect(readFileSync(join(from, copied))).toEqual(Buffer.from(PNG));
    expect(readFileSync(join(to, copied))).toEqual(Buffer.from(PNG));
    expect(Math.round(statSync(join(to, copied)).mtimeMs / 1000)).toBe(Math.round(past.getTime() / 1000));
    expect(statSync(join(to, copied)).mode & 0o777).toBe(0o600);
    expect(statSync(to).mode & 0o777).toBe(0o700);
    expect(readFileSync(join(to, kept), "utf8")).toBe("already here");
    expect(existsSync(join(to, "notes.txt"))).toBe(false);
    copyAttachments(join(root, "missing"), to);
    rmSync(root, { recursive: true });
  });

  it("clears the former folder on the same clock, and the folder once it is empty", () => {
    const root = mkdtempSync(join(tmpdir(), "la-att-"));
    const from = formerAttachmentsFolder(join(root, "Life Journey"));
    const old = saveAttachment(from, PNG);
    const fresh = saveAttachment(from, JPEG);
    const past = new Date(Date.now() - 15 * 24 * 3_600_000);
    utimesSync(join(from, old), past, past);
    pruneFormerAttachments(from);
    expect(existsSync(join(from, old))).toBe(false);
    expect(existsSync(join(from, fresh))).toBe(true);
    pruneFormerAttachments(from, Date.now() + 15 * 24 * 3_600_000);
    expect(existsSync(from)).toBe(false);
    pruneFormerAttachments(from);
    rmSync(root, { recursive: true });
  });
});
