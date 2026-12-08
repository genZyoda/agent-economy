// Images dropped or pasted into a message box: main saves each one (checking
// it really is an image) and the box shows a row of small previews, each with
// a remove button, until the message is sent. The previews are downscaled
// data: images the window draws itself; nothing else is loaded.
import { MAX_IMAGES } from "../shared/attachments.ts";
import type { LifeJourneyApi } from "../shared/ipc.ts";

export interface Attached {
  id: string;
  path: string;
  name: string;
  /** A small preview as a data: URL, or "" when it couldn't be drawn. */
  thumb: string;
}

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c] ?? c);
const THUMB = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;

/** The image files in a drop or a paste; everything else in it is ignored. */
export function imageFiles(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  const files = [...dt.files];
  const fromItems = files.length
    ? []
    : [...dt.items].filter((i) => i.kind === "file").flatMap((i) => (i.getAsFile() ? [i.getAsFile()] : []));
  return [...files, ...fromItems].filter((f): f is File => !!f && f.type.startsWith("image/"));
}

/** Whether a drag carries files, so the box can show it takes them. */
export const carriesFiles = (dt: DataTransfer | null) => !!dt && [...dt.types].includes("Files");

async function thumbOf(file: File): Promise<string> {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 112 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bmp.width * scale));
    canvas.height = Math.max(1, Math.round(bmp.height * scale));
    canvas.getContext("2d")?.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    const url = canvas.toDataURL("image/png");
    return THUMB.test(url) ? url : "";
  } catch {
    return "";
  }
}

/** Saves the images through main; returns what was attached and, if some were refused, why. */
export async function attachFiles(
  api: LifeJourneyApi,
  files: readonly File[],
  already: number,
): Promise<{ added: Attached[]; error?: string }> {
  const added: Attached[] = [];
  let error: string | undefined;
  for (const f of files) {
    if (already + added.length >= MAX_IMAGES) {
      error = `Up to ${MAX_IMAGES} images per message.`;
      break;
    }
    const r = await api.attach(new Uint8Array(await f.arrayBuffer())).catch(() => ({ ok: false as const, message: "Couldn't attach it." }));
    if (!r.ok || !("id" in r)) {
      error = r.message ?? "Couldn't attach it.";
      continue;
    }
    added.push({ id: r.id, path: r.path, name: f.name || "Pasted image", thumb: await thumbOf(f) });
  }
  return { added, error };
}

/** The previews row for a box: empty when nothing is attached. */
export function chipsHtml(key: string, list: readonly Attached[]): string {
  return list
    .map(
      (a) =>
        `<span class="att-chip" title="${esc(a.name)}">${a.thumb ? `<img src="${esc(a.thumb)}" alt="">` : '<span class="att-ic" aria-hidden="true">▣</span>'}<span class="att-nm">${esc(a.name)}</span><button type="button" class="att-x" data-unattach="${esc(a.id)}" data-att-key="${esc(key)}" aria-label="Remove ${esc(a.name)}">×</button></span>`,
    )
    .join("");
}

/** The images a sent message carried, by file name, as chips under its words. */
export function sentImagesHtml(names: readonly string[] | undefined): string {
  if (!names?.length) return "";
  return `<div class="att sent">${names.map(() => `<span class="att-chip"><span class="att-ic" aria-hidden="true">▣</span><span class="att-nm">Image</span></span>`).join("")}</div>`;
}
