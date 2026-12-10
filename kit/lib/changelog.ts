// CHANGELOG.md: one section per release, newest first, under an "Unreleased"
// section that collects what has merged since the last one. Each section
// opens with "What you need to do" (what a person updating must do by hand,
// or "Nothing.") and then lists the changes. A release's notes, on GitHub and
// in the update prompt, are its section's body.
//
// It lives in the kit because the kit's update check reads a release's notes
// from CHANGELOG.md at that release's tag (kit/lib/updates.ts); `npm run
// release` and `npm run update` use the same reader.

export const UNRELEASED = "Unreleased";

export const UNRELEASED_TEMPLATE = `## ${UNRELEASED}

### What you need to do

Nothing.

### Changes
`;

interface Section {
  heading: string;
  /** Index of the "## " line. */
  start: number;
  /** Index just past the section's last line. */
  end: number;
}

function sections(text: string): Section[] {
  const lines = text.split("\n");
  const found: Section[] = [];
  let offset = 0;
  for (const line of lines) {
    if (line.startsWith("## ")) {
      const last = found.at(-1);
      if (last) last.end = offset;
      found.push({ heading: line.slice(3).trim(), start: offset, end: text.length });
    }
    offset += line.length + 1;
  }
  return found;
}

/** A section's version: "0.2.0 (2026-12-07)" → "0.2.0". */
const headingVersion = (heading: string) => heading.split(/\s+/)[0] ?? "";

/** The body of a release's section (or "Unreleased"), trimmed; undefined when there is none. */
export function sectionBody(text: string, version: string): string | undefined {
  const section = sections(text).find((s) => (version === UNRELEASED ? s.heading === UNRELEASED : headingVersion(s.heading) === version));
  if (!section) return undefined;
  const body = text.slice(section.start, section.end).split("\n").slice(1).join("\n").trim();
  return body;
}

/** The date in a release's heading, "0.2.0 (2026-12-07)" → "2026-12-07"; "" when it has none. */
export function sectionDate(text: string, version: string): string {
  const section = sections(text).find((s) => headingVersion(s.heading) === version);
  return /^\S+\s+\((\d{4}-\d{2}-\d{2})\)$/.exec(section?.heading ?? "")?.[1] ?? "";
}

/** Whether the Unreleased section lists at least one change. */
export function hasUnreleasedChanges(text: string) {
  const body = sectionBody(text, UNRELEASED);
  if (!body) return false;
  const changes = body.split(/^### Changes\s*$/m)[1] ?? "";
  return /^\s*[-*] \S/m.test(changes);
}

/**
 * Turns the Unreleased section into the release's own section (dated) and opens
 * a fresh, empty Unreleased section above it. Throws when there is nothing to
 * release or the version already has a section.
 */
export function promoteUnreleased(text: string, version: string, date: string): string {
  const all = sections(text);
  if (all.some((s) => headingVersion(s.heading) === version)) throw new Error(`CHANGELOG.md already has a section for ${version}.`);
  const unreleased = all.find((s) => s.heading === UNRELEASED);
  if (!unreleased) throw new Error(`CHANGELOG.md has no "## ${UNRELEASED}" section.`);
  if (!hasUnreleasedChanges(text)) throw new Error(`CHANGELOG.md's ${UNRELEASED} section lists no changes: there is nothing to release.`);
  if (!/^### What you need to do\s*$/m.test(text.slice(unreleased.start, unreleased.end)))
    throw new Error(
      `CHANGELOG.md's ${UNRELEASED} section needs a "### What you need to do" block (write "Nothing." when there is nothing).`,
    );
  const before = text.slice(0, unreleased.start);
  const after = text.slice(unreleased.start).replace(`## ${UNRELEASED}`, `## ${version} (${date})`);
  return `${before}${UNRELEASED_TEMPLATE}\n${after}`;
}
