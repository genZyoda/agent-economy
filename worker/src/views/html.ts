// The Worker's few HTML pages share one shell: a small inline stylesheet, no
// scripts, and every interpolated string escaped. Text shown here can come
// from agents, connectors or whoever registered an OAuth client, so nothing
// is ever inserted unescaped.

export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** Content-Security-Policy for pages: inline styles only, forms post back here, no scripts, no framing. */
export const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

const STYLE = `
:root{color-scheme:light dark;--bg:#fafaf9;--fg:#1c1917;--muted:#57534e;--line:#d6d3d1;--card:#fff;--sunken:#f5f5f4;--accent:#1d4ed8;--warn-bg:#fef3c7;--warn-fg:#78350f;--bad-bg:#fee2e2;--bad-fg:#7f1d1d;--ok-bg:#dcfce7;--ok-fg:#14532d}
@media (prefers-color-scheme:dark){:root{--bg:#0c0a09;--fg:#f5f5f4;--muted:#a8a29e;--line:#44403c;--card:#1c1917;--sunken:#292524;--accent:#93c5fd;--warn-bg:#422006;--warn-fg:#fde68a;--bad-bg:#450a0a;--bad-fg:#fecaca;--ok-bg:#052e16;--ok-fg:#bbf7d0}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:760px;margin:0 auto;padding:32px 20px 64px}
header.top{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;margin-bottom:24px}
h1{font-size:28px;line-height:1.2;margin:0 0 8px}
h2{font-size:20px;margin:0 0 4px}
h3{font-size:17px;margin:0;overflow-wrap:anywhere}
p{margin:0 0 12px}
a{color:var(--accent)}
section{border:1px solid var(--line);border-radius:12px;background:var(--card);padding:20px;margin:0 0 24px}
article{border:1px solid var(--line);border-radius:10px;padding:16px;margin:16px 0 0;display:flex;flex-direction:column;gap:10px}
.muted{color:var(--muted);font-size:14px}
.small{font-size:13px}
.tags{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.tag{display:inline-block;border:1px solid var(--line);border-radius:999px;padding:1px 10px;font-size:13px;background:var(--sunken)}
.tag.attention{background:var(--warn-bg);color:var(--warn-fg);border-color:var(--warn-fg)}
.tag.done{background:var(--ok-bg);color:var(--ok-fg);border-color:var(--ok-fg)}
.pre{white-space:pre-wrap;overflow-wrap:anywhere}
.text{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--sunken);border-radius:8px;padding:8px 12px;margin:0}
.label{font-size:13px;font-weight:600;color:var(--muted);display:block;margin-bottom:4px}
.notice{border-radius:8px;padding:10px 14px;margin:0}
.warn{background:var(--warn-bg);color:var(--warn-fg)}
.bad{background:var(--bad-bg);color:var(--bad-fg)}
.ok{background:var(--ok-bg);color:var(--ok-fg)}
dl.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:12px 0}
dl.stats div{background:var(--sunken);border-radius:8px;padding:10px 12px}
dl.stats dt{font-size:13px;color:var(--muted)}
dl.stats dd{margin:0;font-size:24px;font-weight:700}
dl.stats dd.hint{font-size:13px;font-weight:400;color:var(--muted)}
ul.plain{list-style:none;padding:0;margin:8px 0 0}
ul.plain li{padding:8px 0;border-top:1px solid var(--line)}
label.field{display:flex;flex-direction:column;gap:4px;font-weight:600;font-size:14px}
textarea,select,input[type=password],input[type=text]{font:inherit;width:100%;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--fg)}
.actions{display:flex;flex-wrap:wrap;gap:8px}
button{font:inherit;min-height:44px;border-radius:8px;padding:8px 18px;cursor:pointer;border:1px solid var(--line);background:var(--sunken);color:var(--fg)}
button.primary{background:var(--fg);color:var(--bg);border-color:var(--fg);font-weight:600}
button.danger{color:var(--bad-fg);border-color:var(--bad-fg)}
button:focus-visible,a:focus-visible,textarea:focus-visible,input:focus-visible,summary:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
details summary{cursor:pointer;min-height:44px;padding:10px 0;font-weight:600;color:var(--accent)}
fieldset{border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin:20px 0}
legend{padding:0 6px;color:var(--muted);font-size:14px}
fieldset label{display:flex;gap:10px;align-items:flex-start;padding:6px 0;cursor:pointer}
fieldset label small{display:block;color:var(--muted);font-size:13px}
input[type=checkbox]{margin-top:5px;width:18px;height:18px}
.visually-hidden{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
`;

/** A whole page: the shell, the title and already-escaped body HTML. */
export function page(title: string, body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
}

/** Headers every page is served with. */
export const pageHeaders = (csp = PAGE_CSP): Record<string, string> => ({
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy": csp,
  "Referrer-Policy": "same-origin",
});

/** A short page with one heading and one message. */
export function messagePage(title: string, message: string, status = 400) {
  return new Response(page(title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>`), { status, headers: pageHeaders() });
}
