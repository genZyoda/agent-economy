// The Worker's few HTML pages share one shell: a small inline stylesheet, no
// scripts, and every interpolated string escaped. Text shown here can come
// from agents, connectors or whoever registered an OAuth client, so nothing
// is ever inserted unescaped.

export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** Content-Security-Policy for pages: inline styles only, forms post back here, no scripts, no framing. */
export const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

// One stylesheet for every page: a calm, warm "personal newspaper". System font
// stacks only (no web fonts, no CDNs), light by default with a dark variant for
// people whose device asks for one. The front page adds a masthead and columns.
const STYLE = `
:root{color-scheme:light dark;--paper:#f6f1e7;--sunken:#ede6d7;--card:#fbf8f1;--ink:#1f1c17;--muted:#6a6256;--rule:#d9cfbd;--strong:#2a251d;--accent:#9a3412;--link:#7c2d12;--approve:#2f5b3f;--on-approve:#fff;--reject:#9f2a1d;--warn-bg:#f8e7c4;--warn-fg:#6b3d0a;--bad-bg:#f7d9d2;--bad-fg:#7a1d12;--ok-bg:#dcebd9;--ok-fg:#1f4a2c;--serif:"Iowan Old Style","Palatino Linotype",Palatino,"Book Antiqua",Charter,"Bitstream Charter","Sitka Text",Cambria,Georgia,serif;--sans:system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;--mono:ui-monospace,"SF Mono",Menlo,Consolas,monospace}
@media (prefers-color-scheme:dark){:root{--paper:#16140f;--sunken:#24201a;--card:#1d1a14;--ink:#ece5d6;--muted:#a89f8f;--rule:#3b352b;--strong:#d9d0bf;--accent:#f0987f;--link:#f4b39f;--approve:#8cc29c;--on-approve:#0f1a12;--reject:#f19a8a;--warn-bg:#3d2c0c;--warn-fg:#f6d9a0;--bad-bg:#43160f;--bad-fg:#f8c3b8;--ok-bg:#15301d;--ok-fg:#bfe3c8}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--paper);color:var(--ink);font:17px/1.6 var(--serif)}
main{max-width:720px;margin:0 auto;padding:28px 20px 72px}
main.paper{max-width:1080px}
h1,h2,h3{font-family:var(--serif);font-weight:700;letter-spacing:-.01em;margin:0}
h1{font-size:clamp(30px,6vw,42px);line-height:1.12;margin:0 0 10px}
h2{font-size:24px;line-height:1.2;margin:0 0 4px}
h3{font-size:19px;line-height:1.3;overflow-wrap:anywhere}
h2 .muted{font-size:.75em;font-weight:400;font-family:var(--sans)}
p{margin:0 0 12px}
a{color:var(--link);text-underline-offset:2px;text-decoration-thickness:1px}
code{font-family:var(--mono);font-size:.85em;background:var(--sunken);padding:1px 5px;border-radius:4px}
.muted{color:var(--muted)}
.small{font-size:14px}
.sans,.meta-line,.kicker,.tag,.label,button,label.field,legend,summary,.dateline,.index,dl.stats dt,dl.meta{font-family:var(--sans)}
.kicker{display:block;font-size:12px;font-weight:700;letter-spacing:.09em;text-transform:uppercase;color:var(--accent);margin:0 0 6px}
.kicker.quiet{color:var(--muted)}
.meta-line{font-size:13.5px;color:var(--muted);margin:0}
.pre{white-space:pre-wrap;overflow-wrap:anywhere}
.text{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--sunken);border-radius:6px;padding:10px 14px;margin:0}
.quote{white-space:pre-wrap;overflow-wrap:anywhere;margin:0;padding:2px 0 2px 16px;border-left:3px solid var(--accent);font-size:19px;line-height:1.5}
.label{font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);display:block;margin-bottom:6px}
/* Pages read as a journal: a dated heading, then quiet sections divided by rules. */
header.top{margin:8px 0 8px}
header.top .back{font-family:var(--sans);font-size:14px;margin:0 0 18px}
header.top .dek{font-size:19px;color:var(--muted);font-style:italic;margin:0}
section{margin:44px 0 0;padding-top:14px;border-top:1px solid var(--strong)}
section>p.muted:first-of-type{font-style:italic;margin-bottom:16px}
article{border-top:1px solid var(--rule);padding:18px 0 4px;display:flex;flex-direction:column;gap:12px}
article>h3+*{margin-top:-4px}
article>p{margin:0}
.card.asks h3{font-size:clamp(21px,3.4vw,26px);line-height:1.25}
.card{background:var(--card);border:1px solid var(--rule);border-radius:10px;padding:18px 18px 16px;margin:14px 0 0}
.card.asks{border-left:4px solid var(--accent)}
.card-head{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:baseline;justify-content:space-between}
.card-head .kicker{margin:0}
.tags{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center}
.tag{display:inline-block;border-radius:999px;padding:1px 9px;font-size:12px;font-weight:600;background:var(--sunken);color:var(--ink);white-space:nowrap}
.tag.attention{background:var(--warn-bg);color:var(--warn-fg)}
.tag.done{background:var(--ok-bg);color:var(--ok-fg)}
.notice{font-family:var(--sans);font-size:15px;border-radius:8px;padding:10px 14px;margin:0}
.warn{background:var(--warn-bg);color:var(--warn-fg)}
.bad{background:var(--bad-bg);color:var(--bad-fg)}
.ok{background:var(--ok-bg);color:var(--ok-fg)}
.notice a{color:inherit;font-weight:600}
main>.notice{margin:0 0 20px}
/* A decision returns to its own section, so its confirmation follows there and the section's heading stays clear of it. */
main>.notice.ok{position:sticky;top:8px;z-index:1}
h2[id]{scroll-margin-top:72px}
button:active{opacity:.6}
ul.plain{list-style:none;padding:0;margin:4px 0 0}
ul.plain>li{padding:12px 0;border-top:1px solid var(--rule)}
ul.plain>li:first-child{border-top:0}
dl.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:2px 18px;margin:8px 0 14px}
dl.stats div{padding:10px 0;border-bottom:1px solid var(--rule)}
dl.stats dt{font-size:12.5px;color:var(--muted)}
dl.stats dd{margin:0;font-size:28px;font-weight:700;line-height:1.15;font-variant-numeric:lining-nums tabular-nums}
dl.stats dd.hint{font-family:var(--sans);font-size:12px;font-weight:400;color:var(--muted);line-height:1.4}
dl.meta{display:grid;grid-template-columns:max-content 1fr;gap:4px 14px;margin:8px 0 4px;font-size:13px}
dl.meta dt{color:var(--muted)}
dl.meta dd{margin:0;overflow-wrap:anywhere}
label.field{display:flex;flex-direction:column;gap:6px;font-weight:600;font-size:14px}
textarea,select,input[type=password],input[type=text]{font:16px/1.45 var(--sans);width:100%;padding:10px 12px;border:1px solid var(--rule);border-radius:8px;background:var(--paper);color:var(--ink)}
select{width:auto;min-height:44px}
.actions{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end}
button{font-size:16px;font-weight:600;min-height:46px;border-radius:999px;padding:10px 22px;cursor:pointer;border:1.5px solid var(--strong);background:transparent;color:var(--ink)}
button.primary,button.approve{background:var(--approve);border-color:var(--approve);color:var(--on-approve)}
button.danger,button.reject{color:var(--reject);border-color:var(--reject)}
button.quiet{border-color:var(--rule);font-weight:500;min-height:40px;padding:8px 16px;font-size:14px}
.decide .actions button{flex:1 1 140px}
button:focus-visible,a:focus-visible,textarea:focus-visible,input:focus-visible,select:focus-visible,summary:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
details>summary{cursor:pointer;min-height:40px;padding:9px 0;font-size:14px;font-weight:600;color:var(--link);list-style-position:inside}
details.more>summary{color:var(--muted);font-weight:500;font-size:13px;min-height:36px;padding:6px 0}
fieldset{border:1px solid var(--rule);border-radius:10px;padding:14px 16px;margin:20px 0}
legend{padding:0 6px;color:var(--muted);font-size:14px}
fieldset label{display:flex;gap:10px;align-items:flex-start;padding:6px 0;cursor:pointer}
fieldset label small{display:block;color:var(--muted);font-size:13px}
input[type=checkbox]{margin-top:5px;width:18px;height:18px;accent-color:var(--approve)}
.visually-hidden{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
/* The front page: a masthead, the lead story, and columns. */
.masthead{text-align:center;border-bottom:4px double var(--strong);padding-bottom:14px;margin-bottom:26px}
.ears{display:flex;justify-content:space-between;align-items:center;gap:12px;border-bottom:1px solid var(--strong);padding-bottom:8px;margin-bottom:14px}
.dateline{font-size:12.5px;font-weight:700;letter-spacing:.08em;text-transform:uppercase}
.ears button{min-height:36px;padding:5px 14px;font-size:13px;border-color:var(--rule)}
.nameplate{font-size:clamp(46px,11vw,92px);line-height:1;letter-spacing:-.025em;margin:4px 0 8px}
.motto{font-style:italic;color:var(--muted);margin:0;font-size:16px}
.front{display:grid;gap:28px;grid-template-columns:minmax(0,1fr)}
.lead{border-top:0;padding-top:0}
.lead .headline{font-size:clamp(30px,5.4vw,50px);line-height:1.08;letter-spacing:-.02em;margin:0 0 12px}
.lead .dek{font-size:19px;line-height:1.55;margin:0 0 16px}
.jump{display:flex;flex-wrap:wrap;gap:10px;font-family:var(--sans);font-size:15px}
.jump a{display:inline-flex;align-items:center;min-height:44px;padding:8px 16px;border-radius:999px;background:var(--ink);color:var(--paper);text-decoration:none;font-weight:600}
.index{font-size:14px;border-top:1px solid var(--strong);padding-top:10px}
.index ol{list-style:none;margin:6px 0 0;padding:0}
.index li{display:flex;justify-content:space-between;gap:8px;padding:7px 0;border-top:1px dotted var(--rule)}
.index li:first-child{border-top:0}
.briefs{margin:0 0 28px;padding-top:10px}
.briefs h2{font-size:20px}
.brief{gap:8px}
.brief h3{font-size:18px}
ul.items>li{padding:10px 0}
ul.items p{margin:4px 0 0}
.react{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0 0}
.react button{min-height:38px;padding:5px 12px;font-size:13px}
.whole{margin-top:6px;padding-top:10px;border-top:1px dotted var(--rule)}
.whole .react{margin-top:0}
@media (max-width:859px){.front>div>.index{display:none}}
.columns{display:grid;grid-template-columns:minmax(0,1fr);gap:0 28px}
.columns>section{min-width:0}
.colophon{margin-top:56px;padding-top:12px;border-top:4px double var(--strong);text-align:center;font-family:var(--sans);font-size:13px;color:var(--muted)}
@media (min-width:860px){
main{padding-top:36px}
.front{grid-template-columns:minmax(0,2.2fr) minmax(0,1fr);align-items:start}
.front>:first-child{padding-right:28px;border-right:1px solid var(--rule)}
.front>div>.index{margin-top:28px}
.columns{grid-template-columns:repeat(3,minmax(0,1fr))}
.columns>section+section{padding-left:28px;border-left:1px solid var(--rule);margin-left:-14px}
.columns dl.stats{grid-template-columns:1fr 1fr}
.decide .actions button{flex:0 1 200px}
}
@media (max-width:520px){body{font-size:16.5px}main{padding:18px 16px 56px}.card{padding:16px 14px 14px}.quote{font-size:18px}}
`;

/** A whole page: the shell, the title and already-escaped body HTML. */
export function page(title: string, body: string, { wide = false } = {}) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="color-scheme" content="light dark"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><main${wide ? ' class="paper"' : ""}>${body}</main></body></html>`;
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
