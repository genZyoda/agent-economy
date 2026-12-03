// One mark per app, so every folder and line says where it came from at a
// glance. Static SVG strings; nothing user-supplied goes in here.
const KNOWN_PANES = new Set(["agents", "planner", "gmail", "mail", "calendar", "x", "slack", "github", "linear", "hubspot", "notion"]);

/** The detail pane's colour class: the app's own colour, or a neutral one for apps the app doesn't know. */
export const paneClass = (id: string) => (KNOWN_PANES.has(id) ? `src-${id}` : "src-other");

export function logo(id: string, day = new Date().getDate()): string {
  switch (id) {
    case "all":
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><rect width="24" height="24" rx="6" fill="#ff6f59"/><path d="M6 8h12M6 12h12M6 16h8" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/></svg>';
    case "agents":
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10.5" fill="#ff6f59"/><circle cx="12" cy="12" r="4.2" fill="#fff"/><circle cx="12" cy="12" r="7.4" fill="none" stroke="#fff" stroke-opacity=".45" stroke-width="1.2"/></svg>';
    case "gmail":
    case "mail":
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="1" y="4" width="22" height="16" rx="2" fill="#fff"/><path d="M1 6.5V19a1 1 0 0 0 1 1h3.5V10.2z" fill="#4285F4"/><path d="M23 6.5V19a1 1 0 0 1-1 1h-3.5V10.2z" fill="#34A853"/><path d="M5.5 10.2 12 15l6.5-4.8V5.6L12 10.4 5.5 5.6z" fill="#EA4335"/><path d="M1 6.5 5.5 10.2V5.6L3.6 4.2A1.6 1.6 0 0 0 1 5.5z" fill="#C5221F"/><path d="M23 6.5 18.5 10.2V5.6l1.9-1.4A1.6 1.6 0 0 1 23 5.5z" fill="#FBBC04"/></svg>';
    case "x":
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x=".5" y=".5" width="23" height="23" rx="5" fill="#000" stroke="#555"/><path transform="translate(4.5 4.5) scale(.62)" fill="#fff" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>';
    case "calendar":
      return `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="1.5" y="2.5" width="21" height="20" rx="4" fill="#fff"/><path d="M1.5 6.5a4 4 0 0 1 4-4h13a4 4 0 0 1 4 4V8h-21z" fill="#EA4335"/><text x="12" y="19.2" text-anchor="middle" font-family="Inter Tight, Inter, sans-serif" font-weight="800" font-size="${day > 9 ? 9.5 : 10.5}" fill="#1a73e8">${Number(day) || 1}</text></svg>`;
    case "planner":
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="2" width="20" height="20" rx="5" fill="#7c4dff"/><path d="m7 12.5 3.2 3.2L17.5 8" stroke="#fff" stroke-width="2.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    case "slack":
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><rect width="24" height="24" rx="5" fill="#fff"/><rect x="10" y="4" width="3" height="8" rx="1.5" fill="#36C5F0"/><rect x="12" y="10" width="8" height="3" rx="1.5" fill="#2EB67D"/><rect x="11" y="12" width="3" height="8" rx="1.5" fill="#ECB22E"/><rect x="4" y="11" width="8" height="3" rx="1.5" fill="#E01E5A"/></svg>';
    default: {
      const letter = (id.charAt(0) || "?").toUpperCase().replace(/[^A-Z0-9]/g, "?");
      return `<svg viewBox="0 0 24 24" aria-hidden="true"><rect width="24" height="24" rx="6" fill="#0f6b6b"/><text x="12" y="16.5" text-anchor="middle" font-family="Inter Tight, Inter, sans-serif" font-weight="800" font-size="13" fill="#fff">${letter}</text></svg>`;
    }
  }
}
