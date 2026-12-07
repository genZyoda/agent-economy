// The Worker's server-rendered pages (login, departments, history, consent,
// messages) share one shell: the stylesheet inline, no scripts, and every
// interpolated string escaped. Text shown here can come from agents,
// connectors or whoever registered an OAuth client, so nothing is ever
// inserted unescaped. The front page is the React app in web/, under APP_CSP.
import { STYLE } from "./style.ts";

export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** Content-Security-Policy for server-rendered pages: inline styles only, forms post back here, no scripts, no framing. */
export const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

/**
 * Content-Security-Policy for the front page (the React app): its own bundled script and stylesheet only (no inline
 * script or style, no eval, no other host), requests only back to this Worker, no framing. Trusted Types are
 * required with no policy allowed, so no code on the page can write HTML into the DOM through innerHTML and the
 * like: agent text can only ever become text.
 */
export const APP_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "require-trusted-types-for 'script'",
  "trusted-types 'none'",
].join("; ");

/** A whole page: the shell, the title and already-escaped body HTML. */
export function page(title: string, body: string, { wide = false } = {}) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="color-scheme" content="dark"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><main${wide ? ' class="paper"' : ""}>${body}</main></body></html>`;
}

/** Headers every page is served with. */
export const pageHeaders = (csp = PAGE_CSP): Record<string, string> => ({
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy": csp,
  "Referrer-Policy": "same-origin",
});

/** A short page with one heading and one message. */
export function messagePage(title: string, message: string, status = 400) {
  return new Response(
    page(
      title,
      `<header class="top"><p class="back"><a href="/">← The Mirror</a></p><h1>${escapeHtml(title)}</h1><p class="dek">${escapeHtml(message)}</p></header>`,
    ),
    { status, headers: pageHeaders() },
  );
}
