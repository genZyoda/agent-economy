// Each department's face in the standup: an original anime-style portrait,
// generated once and shipped with the app (src/renderer/characters/, small
// WebP files). The roster is the owner's own and changes, so art is looked
// up by department name, and any department without its own portrait gets
// the generic one. Only names in this list ever become a file path.

/** Departments that have their own portrait, by roster name. */
export const PORTRAITS = [
  "employee-0",
  "cto",
  "product",
  "gtm",
  "routine",
  "sales",
  "writing",
  "x",
  "fund-manager",
  "dream",
  "soul",
] as const;

const OWN = new Set<string>(PORTRAITS);
export const GENERIC_PORTRAIT = "characters/generic.webp";

/** The portrait for a department, as a path under the renderer's folder. */
export function portraitOf(name: string): string {
  return OWN.has(name) ? `characters/${name}.webp` : GENERIC_PORTRAIT;
}

/** How a department's name reads: short names are acronyms (CTO, GTM, X), the rest are words. */
export function departmentLabel(name: string): string {
  if (name === "employee-0") return "Employee 0";
  if (/^[a-z]{1,3}$/.test(name)) return name.toUpperCase();
  const words = name.replace(/[-_]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : name;
}
