// Names for the sources the app knows how to label. Any other slug a queue
// brief uses still works: it gets a capitalised name and a neutral mark.
import type { SourceId } from "./model.ts";

const KNOWN: Record<string, string> = {
  agents: "Agents",
  planner: "Planner",
  gmail: "Gmail",
  mail: "Mail",
  calendar: "Calendar",
  x: "X",
  slack: "Slack",
  github: "GitHub",
  linear: "Linear",
  hubspot: "HubSpot",
  notion: "Notion",
};

export function sourceName(id: SourceId): string {
  return KNOWN[id] ?? id.charAt(0).toUpperCase() + id.slice(1).replace(/-/g, " ");
}

/** Rail order: agents first, then the planner, then known apps, then the rest alphabetically. */
export function sourceOrder(a: SourceId, b: SourceId): number {
  const keys = Object.keys(KNOWN);
  const ia = keys.indexOf(a),
    ib = keys.indexOf(b);
  if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  return a.localeCompare(b);
}
