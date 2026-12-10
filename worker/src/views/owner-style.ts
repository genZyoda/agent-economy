// The owner page's own stylesheet, built after the shared one (style.ts) into
// the front page's stylesheet file by web/vite.config.ts; the server-rendered
// pages don't carry it. Life Journey's look on the web: the warm dark layers
// and clay accent of the shared tokens (tokens.ts), Newsreader set large for
// the headline, the greeting and the brief's reading column, Inter for
// everything you act on, and the sky over the page tinted by the hour.
export const OWNER_STYLE = `
.op{position:relative;isolation:isolate;min-height:100svh;--glow:#d9825b14;--glow-2:#e9b38f0a}
.op::before{content:"";position:absolute;z-index:-1;inset:0 0 auto;height:min(720px,90svh);background:radial-gradient(120% 70% at 78% -10%,var(--glow),transparent 62%),radial-gradient(90% 60% at 0% 0%,var(--glow-2),transparent 70%);pointer-events:none}
.op.sky-dawn{--glow:#e9a07a2e;--glow-2:#f2c45a12}
.op.sky-day{--glow:#e9b38f1c;--glow-2:#ffffff08}
.op.sky-dusk{--glow:#d9825b33;--glow-2:#c58af914}
.op.sky-night{--glow:#c58af912;--glow-2:#8ab4f80a}
html{background:var(--bg)}
.op>*{width:min(1200px,100% - 32px);margin-inline:auto}
.op-top{display:grid;gap:0}
@media (min-width:1100px){.op-top{grid-template-columns:minmax(0,1.45fr) minmax(0,1fr);gap:0 56px;align-items:start}.op-top>.op-done-section{position:sticky;top:64px;max-height:calc(100svh - 80px);overflow:auto;scrollbar-width:thin}}
.op-bar{position:sticky;top:0;z-index:5;width:100%!important;padding:12px max(16px,calc((100% - 1200px)/2));background:color-mix(in srgb,var(--bg) 82%,transparent);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px)}
.op-bar .nameplate{color:var(--fg);text-decoration:none;font:500 21px/1.2 var(--serif);letter-spacing:-.01em}
.op-bar .ears a{color:var(--fg-2);text-decoration:none;font-weight:600}
.op-bar .ears a:hover{color:var(--fg)}
main.paper>.op-bar,main.paper .op>.op-bar{margin:0}
.op-lead{padding:clamp(28px,6svh,64px) 0 4px;display:flex;flex-direction:column;gap:12px}
.op-lead .kicker{margin:0}
.op-headline{font:500 clamp(42px,6.4vw,80px)/1.02 var(--serif);letter-spacing:-.04em;margin:0;text-wrap:balance;max-width:14em}
.op-index{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}
.op-index a{display:inline-flex;align-items:center;gap:8px;min-height:36px;padding:6px 14px;border-radius:999px;background:var(--fill);color:var(--fg-2);font-weight:600;font-size:13px;text-decoration:none;border:1px solid var(--line)}
.op-index a:hover{background:var(--fill-hi);color:var(--fg)}
.op-index a span{color:var(--fg-3);font-variant-numeric:tabular-nums}
.op-index a:first-child{background:var(--accent-soft);color:var(--accent);border-color:transparent}
.op-index a:first-child span{color:var(--accent)}
.op-section{margin-top:clamp(48px,7svh,80px)}
.op-section>h2{font:500 clamp(28px,3vw,36px)/1.1 var(--serif);letter-spacing:-.02em}
.op-section>h2+p.muted{margin:6px 0 18px}
.op-empty{padding:22px 24px;border:1px dashed var(--line-strong);border-radius:16px;color:var(--fg-2);margin:0}
.op-needs-list{display:grid;gap:14px}
.op-needs-list>.card{margin:0}
.op-blocks{margin:0;font-size:14px;color:var(--fg-2)}
.op-blocks .label{display:inline-block;margin:0 6px 0 0;color:var(--accent)}
.op-row{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:16px 20px;display:flex;flex-direction:column;gap:8px}
.op-row.asks{box-shadow:inset 3px 0 0 var(--accent)}
.op-row h3{font:500 21px/1.3 var(--serif)}
.op-row h3 a{color:var(--fg);text-decoration:none}
.op-row h3 a:hover{text-decoration:underline;text-decoration-color:var(--accent)}
.op-row-head{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center}
.op-app{font:600 11px/1 var(--sans);letter-spacing:.1em;text-transform:uppercase;color:var(--fg-2)}
/* Done: one line each, opening in place. */
.op-done-list{list-style:none;margin:0;padding:0;border-top:1px solid var(--line)}
.op-done{border-bottom:1px solid var(--line)}
.op-done>details>summary{display:grid;grid-template-columns:92px minmax(0,1fr) auto;gap:4px 14px;align-items:baseline;padding:13px 4px;list-style:none;color:var(--fg);font-weight:400;font-size:15px;min-height:0}
.op-done>details>summary::-webkit-details-marker{display:none}
.op-done>details>summary:hover{background:var(--fill)}
.op-done-kind{font:600 11px/1.6 var(--sans);letter-spacing:.1em;text-transform:uppercase;color:var(--fg-3)}
.op-done.k-change .op-done-kind{color:var(--accent)}
.op-done.k-run .op-done-kind{color:var(--ok)}
.op-done-line{overflow-wrap:anywhere}
.op-done-when{font-size:12.5px;color:var(--fg-3);white-space:nowrap}
.op-done.undone .op-done-line{opacity:.55;text-decoration:line-through;text-decoration-color:var(--fg-3)}
.op-done-all{display:grid;gap:10px;padding:2px 4px 18px 106px}
.op-done-end{display:flex;gap:8px;align-items:baseline;justify-self:end}
.op-done-said{display:block;margin-top:3px;font:400 italic 15px/1.45 var(--serif);color:var(--fg-2)}
.op-done.loud .op-done-kind{color:var(--warn)}
.op-done-all .meta{margin:0}
/* Briefs: Life Journey's reader on the page. */
.op-brief{position:relative;margin:22px 0 0;padding:clamp(28px,5vw,56px) clamp(20px,5vw,64px) 32px;border-radius:24px;background:linear-gradient(180deg,var(--surface) 0,var(--bg-1) 420px);border:1px solid var(--line);overflow:hidden}
.op-brief::before{content:"";position:absolute;inset:0 0 auto;height:280px;background:radial-gradient(80% 100% at 85% 0%,#e9a07a24,transparent 70%);pointer-events:none}
.op-brief.night::before{background:radial-gradient(80% 100% at 85% 0%,#c58af91c,transparent 70%)}
.op-brief>*{position:relative}
.op-brief-head{display:flex;flex-direction:column;gap:6px;max-width:760px}
.op-greeting{font:500 clamp(44px,7vw,88px)/1 var(--serif);letter-spacing:-.045em;margin:4px 0 2px;color:var(--fg)}
.op-brief-title{font:400 italic clamp(19px,2vw,23px)/1.35 var(--serif);color:var(--fg-2);letter-spacing:0}
.op-brief-meta{display:flex;flex-wrap:wrap;gap:4px 16px;font-size:13px;color:var(--fg-3);margin:6px 0 0}
.op-jumps{display:flex;flex-wrap:wrap;gap:6px;margin-top:14px}
.op-jumps a{padding:5px 12px;border-radius:999px;background:var(--fill);color:var(--fg-2);font-weight:600;font-size:12.5px;text-decoration:none}
.op-jumps a:hover{background:var(--fill-hi);color:var(--fg)}
.op-jumps a.visual{background:var(--accent-soft);color:var(--accent)}
.op-lead-text{max-width:680px;margin-top:28px;font:400 clamp(19px,1.9vw,22px)/1.55 var(--serif);color:var(--fg)}
.op-lead-text p{margin:0 0 14px}
.op-visuals{display:grid;gap:22px;margin-top:32px}
.op-visual{border-radius:18px;background:var(--bg);border:1px solid var(--line);padding:20px 22px 18px;scroll-margin-top:80px}
.op-visual header{margin-bottom:14px}
.op-visual-kind{display:inline-block;font:600 11px/1 var(--sans);letter-spacing:.1em;text-transform:uppercase;color:var(--accent)}
.op-visual h3{margin:6px 0 4px;font:500 25px/1.15 var(--serif);letter-spacing:-.01em}
.op-visual-cap{margin:0;max-width:70ch;color:var(--fg-2);font-size:14px;line-height:1.5}
.op-syms{list-style:none;margin:0 0 12px;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px}
.op-syms li{display:grid;gap:1px;padding:10px 12px;border-radius:12px;background:var(--fill);box-shadow:inset 0 2px 0 var(--c)}
.op-sym{font:700 14px/1.2 var(--sans);letter-spacing:.02em}
.op-sym-name{font-size:12px;color:var(--fg-3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.op-sym-last{font:500 22px/1.2 var(--serif);font-variant-numeric:tabular-nums lining-nums}
.op-sym-move{font-size:12.5px;font-weight:600;font-variant-numeric:tabular-nums}
.op-sym-move.up{color:var(--up)}.op-sym-move.down{color:var(--down)}.op-sym-move.flat{color:var(--fg-3)}
.c-0{--c:var(--line-0)}.c-1{--c:var(--line-1)}.c-2{--c:var(--line-2)}.c-3{--c:var(--line-3)}.c-4{--c:var(--line-4)}.c-5{--c:var(--line-5)}
.op-plot{position:relative;margin:0;padding:8px 0 0;border-radius:12px;background:var(--chart-bg)}
.op-plot svg{display:block;width:100%;height:clamp(180px,26vw,260px)}
.op-grid{stroke:var(--chart-grid);stroke-width:1}
.op-line{fill:none;stroke-width:2;stroke-linejoin:round;stroke-linecap:round}
.ln-0{stroke:var(--line-0)}.ln-1{stroke:var(--line-1)}.ln-2{stroke:var(--line-2)}.ln-3{stroke:var(--line-3)}.ln-4{stroke:var(--line-4)}.ln-5{stroke:var(--line-5)}
.stop-0{stop-color:var(--line-0);stop-opacity:.32}.stop-1{stop-color:var(--line-1);stop-opacity:.32}.stop-2{stop-color:var(--line-2);stop-opacity:.32}.stop-3{stop-color:var(--line-3);stop-opacity:.32}.stop-4{stop-color:var(--line-4);stop-opacity:.32}.stop-5{stop-color:var(--line-5);stop-opacity:.32}
.stop-clear{stop-color:var(--chart-bg);stop-opacity:0}
.op-axis{position:absolute;right:10px;font-size:11.5px;color:var(--fg-3);font-variant-numeric:tabular-nums;background:var(--chart-bg);padding:0 4px;border-radius:4px}
.op-axis.hi{top:10px}.op-axis.lo{bottom:38px}
.op-plot figcaption{display:flex;flex-wrap:wrap;gap:4px 16px;padding:10px 12px;font-size:12px;color:var(--fg-3);border-top:1px solid var(--line)}
.op-feed-list{list-style:none;margin:0;padding:0;display:grid;gap:2px}
.op-feed-list>li{display:grid;grid-template-columns:36px minmax(0,1fr);gap:14px;padding:12px 6px;border-top:1px solid var(--line)}
.op-feed-list>li:first-child{border-top:0}
.op-initial{display:grid;place-items:center;width:36px;height:36px;border-radius:10px;background:color-mix(in srgb,var(--t) 22%,transparent);color:var(--t);font:700 15px/1 var(--sans)}
.op-feed-meta{display:flex;flex-wrap:wrap;gap:2px 10px;margin:0 0 3px;font-size:12px;color:var(--fg-3)}
.op-feed-kind{font-weight:700;color:var(--t);letter-spacing:.04em;text-transform:uppercase;font-size:11px}
.op-topic{color:var(--t)}
.op-feed-list h4{margin:0;font:500 18px/1.3 var(--serif)}
.op-feed-list h4 a{color:var(--fg);text-decoration:none}
.op-feed-list h4 a:hover{text-decoration:underline;text-decoration-color:var(--t)}
.op-why{margin:4px 0 0;font-size:14px;line-height:1.5;color:var(--fg-2)}
.tone-0{--t:var(--tone-0)}.tone-1{--t:var(--tone-1)}.tone-2{--t:var(--tone-2)}.tone-3{--t:var(--tone-3)}.tone-4{--t:var(--tone-4)}.tone-5{--t:var(--tone-5)}.tone-6{--t:var(--tone-6)}.tone-7{--t:var(--tone-7)}
.op-bs{max-width:680px;margin:30px 0 0;padding:20px 0 0;border-top:1px solid var(--line);scroll-margin-top:80px}
.op-bs-h{margin:0 0 14px;font:600 12px/1.2 var(--sans);letter-spacing:.1em;text-transform:uppercase;color:var(--accent)}
.op-reading{font:400 17.5px/1.65 var(--serif);color:var(--fg-2)}
.op-reading strong,.op-reading em{color:var(--fg)}
.op-reading h4{font:600 11.5px/1.2 var(--sans);letter-spacing:.08em;color:var(--fg-3)}
.op-reading ol,.op-reading ul{padding-left:24px}
.op-reading li{margin:4px 0 8px}
.op-reading li::marker{color:var(--fg-3)}
.op-brief .whole{max-width:680px;margin-top:30px}
.op-more{margin-top:80px;padding:28px 0 0;border-top:1px solid var(--line)}
.op-more h2{font:600 12px/1.2 var(--sans);letter-spacing:.1em;text-transform:uppercase;color:var(--fg-3);margin:0 0 12px}
.op-more ul{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:8px}
.op-more li{display:flex;align-items:center;gap:6px}
.op-more a{display:inline-flex;align-items:center;min-height:36px;padding:6px 14px;border-radius:999px;background:var(--fill);color:var(--fg-2);font-weight:600;font-size:13px;text-decoration:none}
.op-more a:hover{background:var(--fill-hi);color:var(--fg)}
.op-more li.attention a{background:var(--accent-soft);color:var(--accent)}
/* An agent's request, waiting on the owner's press (web/src/agent-confirm.tsx). */
.op-agent{position:fixed;z-index:20;right:max(16px,calc((100vw - 1200px)/2));bottom:16px;width:min(440px,calc(100vw - 32px));max-height:calc(100svh - 32px);overflow:auto;padding:20px 22px;border-radius:18px;background:var(--surface);border:1px solid var(--accent);box-shadow:0 18px 48px rgba(0,0,0,.55)}
.op-agent h2{margin:6px 0 8px;font-family:var(--serif);font-size:22px;line-height:1.2;color:var(--fg)}
.op-agent p{margin:0 0 10px;color:var(--fg-2)}
.op-agent-words{margin:0 0 12px;padding:10px 14px;border-left:3px solid var(--accent);background:var(--fill);border-radius:8px}
.op-agent .actions{display:flex;gap:10px;flex-wrap:wrap}
.op-agent.failed{border-color:var(--warn)}
@media (max-width:640px){
.op-done>details>summary{grid-template-columns:minmax(0,1fr) auto;gap:2px 10px}
.op-done-kind{grid-column:1/-1}
.op-done-all{padding:2px 4px 16px}
.op-brief{border-radius:18px;padding:24px 18px}
.op-axis.lo{bottom:56px}
.op-bar .ears{display:flex;gap:10px}
.op-bar .dateline{display:none}
}
`;
