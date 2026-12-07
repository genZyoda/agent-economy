// One stylesheet for every page: inlined into the server-rendered pages by
// html.ts, and built into the front page's stylesheet file by
// web/vite.config.ts. The look: dark only, warm near-black layers (no blue, no navy), ivory text, one
// muted clay accent for what needs the owner, status colours used sparingly.
// Inter for the interface and Newsreader for headings; the front page loads
// both from /assets/ (web/src/fonts.css), the server-rendered pages fall back
// to the system stacks. No images and no CDNs.
export const STYLE = `
:root{color-scheme:dark;--bg:#161514;--bg-1:#1a1918;--bg-2:#181716;--surface:#201f1d;--surface-hi:#292725;--pane:#191817;--line:#ffffff12;--line-strong:#ffffff26;--fill:#ffffff0b;--fill-hi:#ffffff17;--fill-top:#ffffff24;--inset:#00000033;--fg:#ede9e3;--fg-2:#a8a39b;--fg-3:#75706a;--accent:#d9825b;--accent-fg:#1a0f0a;--accent-soft:#d9825b1f;--primary-bg:#ede9e3;--primary-fg:#161514;--link:#8ab4f8;--link-hi:#aecbfa;--ok:#9db58a;--ok-soft:#9db58a1f;--warn:#d4b06a;--warn-soft:#d4b06a1f;--bad:#d9735f;--bad-soft:#d9735f1f;--ink:var(--fg);--muted:var(--fg-2);--rule:var(--line);--strong:var(--line-strong);--sunken:var(--inset);--serif:Newsreader,"New York",ui-serif,Georgia,serif;--sans:Inter,-apple-system,system-ui,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;--mono:ui-monospace,"SF Mono",Menlo,Consolas,monospace}
/* A department's colour: --hue is a warm dark layer (white text reads on it), --wall its house on the quay. One accent, so departments differ only in shade. */
.hue-0{--hue:#2b2724;--wall:#6b625a}.hue-1{--hue:#272725;--wall:#5d5953}.hue-2{--hue:#2a2826;--wall:#77706a}.hue-3{--hue:#2c2726;--wall:#625a57}.hue-4{--hue:#282826;--wall:#6f6a62}.hue-5{--hue:#2d2925;--wall:#7d7366}.hue-6{--hue:#2b2627;--wall:#5a5452}.hue-7{--hue:#272626;--wall:#6a6664}
/* The lighthouse's own colour, for what no department did. */
.sea{--hue:#252423;--wall:#55514c}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 var(--sans);-webkit-font-smoothing:antialiased;overflow-x:clip}
main{max-width:760px;margin:0 auto;padding:28px 20px 72px}
main.paper{max-width:none;padding:0 0 72px}
main.paper>section,main.paper>.columns,main.paper>.index,main.paper>.colophon{width:min(1080px,100% - 40px);margin-inline:auto}
h1,h2,h3{font-family:var(--serif);font-weight:500;letter-spacing:-.012em;line-height:1.1;margin:0}
h1{font-size:clamp(30px,4vw,46px);letter-spacing:-.035em;margin:0 0 10px;overflow-wrap:anywhere}
h2{font-size:26px;margin:0 0 6px}
h3{font-size:20px;line-height:1.25;overflow-wrap:anywhere}
h2 .muted{font:600 13px/1 var(--sans);letter-spacing:0;vertical-align:.3em;margin-left:4px}
p{margin:0 0 10px}
a{color:var(--link);text-underline-offset:3px;text-decoration-thickness:1px}
a:hover{color:var(--link-hi)}
code{font-family:var(--mono);font-size:.85em;background:var(--fill-hi);padding:1px 5px;border-radius:5px}
.muted{color:var(--fg-2)}
.small{font-size:13.5px}
.kicker{display:block;font-size:12px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--accent);margin:0 0 6px}
.kicker.quiet{color:var(--fg-3)}
.meta-line{font-size:12.5px;color:var(--fg-3);margin:0}
.pre{white-space:pre-wrap;overflow-wrap:anywhere}
.text{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--inset);border-radius:10px;padding:10px 14px;margin:0;color:var(--fg)}
.quote{white-space:pre-wrap;overflow-wrap:anywhere;margin:0;font:400 18px/1.5 var(--serif);color:var(--fg)}
.label{font-size:11.5px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--fg-3);display:block;margin-bottom:6px}
header.top{margin:8px 0}
header.top .back{font-size:13.5px;margin:0 0 22px}
header.top .dek{font-size:17px;line-height:1.5;margin:0;color:var(--fg-2)}
.banner{display:flex;gap:24px;align-items:flex-end;justify-content:space-between;background:var(--bg-1);border:1px solid var(--line);border-radius:14px;color:var(--fg);padding:24px 28px 0;overflow:hidden}
.banner>div{padding-bottom:28px;min-width:0}
.banner>svg{flex:0 0 auto;width:clamp(72px,16vw,120px);display:block}
section{margin:56px 0 0}
section>p.muted:first-of-type{margin-bottom:16px}
article{border-top:1px solid var(--line);padding:18px 0 6px;display:flex;flex-direction:column;gap:10px}
article>p{margin:0}
/* Cards: panes, one warm surface with a hairline edge. A question for the owner wears the accent on its edge. */
.card{background:var(--surface);color:var(--fg);border:1px solid var(--line);border-radius:14px;padding:18px 22px 14px;margin:14px 0 0}
.card.asks{box-shadow:inset 3px 0 0 var(--accent)}
.card.asks h3{font-size:clamp(22px,2.6vw,28px);line-height:1.2;max-width:30em}
.card.asks.long h3{font:500 15.5px/1.55 var(--sans);letter-spacing:0;max-width:52em}
.card h3 .subject{display:block;margin-top:6px;font:400 15.5px/1.5 var(--sans);letter-spacing:0;color:var(--fg-2)}
.card-head{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:baseline;justify-content:space-between}
.card-head .kicker{margin:0}
.card .body{display:flex;flex-direction:column;gap:10px}
.tags{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center}
.tag{display:inline-block;padding:2px 9px;border-radius:999px;font-size:11.5px;font-weight:600;background:var(--fill-hi);color:var(--fg-2);white-space:nowrap}
.tag.attention{background:var(--accent-soft);color:var(--accent)}
.tag.done{background:var(--ok-soft);color:var(--ok)}
.notice{font-size:14px;padding:10px 14px;border-radius:10px;margin:0}
.warn{background:var(--warn-soft);color:var(--warn)}
.bad{background:var(--bad-soft);color:var(--bad)}
.ok{background:var(--ok-soft);color:var(--ok)}
.notice a{color:inherit;font-weight:600}
main>.notice{margin:0 0 20px}
main.paper>.notice{margin:0;border-radius:0;padding-inline:max(20px,4vw)}
/* A decision on a server-rendered page returns to its own section, so its confirmation follows there and the section's heading stays clear of it. */
main>.notice.ok{position:sticky;top:8px;z-index:1;background:#232a1f}
main.paper>.notice.ok{top:0}
h2[id]{scroll-margin-top:72px}
ul.plain{list-style:none;padding:0;margin:4px 0 0}
ul.plain>li{padding:12px 0;border-top:1px solid var(--line)}
ul.plain>li:first-child{border-top:0}
dl.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px;margin:18px 0 0}
dl.stats>div{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:14px 16px}
dl.stats dt{font-size:12.5px;font-weight:600;color:var(--fg-2)}
dl.stats dd{margin:4px 0 0;font:500 34px/1.1 var(--serif);color:var(--fg);font-variant-numeric:lining-nums}
dl.stats dd.hint{font:12.5px/1.4 var(--sans);color:var(--fg-3)}
dl.meta{display:grid;grid-template-columns:max-content 1fr;gap:4px 14px;margin:8px 0 4px;font-size:12.5px}
dl.meta dt{color:var(--fg-3)}
dl.meta dd{margin:0;overflow-wrap:anywhere;color:var(--fg-2)}
label.field{display:flex;flex-direction:column;gap:6px;font-weight:600;font-size:13px;color:var(--fg-2)}
textarea,select,input[type=password],input[type=text]{font:15px/1.45 var(--sans);width:100%;padding:10px 12px;border:1px solid var(--line-strong);border-radius:10px;background:var(--inset);color:var(--fg);color-scheme:dark}
textarea:focus,select:focus,input:focus{outline:none;border-color:var(--accent)}
textarea[readonly]{color:var(--fg-2);border-color:var(--line)}
select{width:auto;min-height:40px}
.actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:12px}
/* Buttons: rounded, with a quiet fill; the main one ivory. */
button{display:inline-flex;align-items:center;justify-content:center;gap:8px;font:600 13.5px/1.2 var(--sans);min-height:40px;padding:10px 15px;cursor:pointer;border:0;border-radius:10px;background:var(--fill-hi);color:var(--fg);transition:background .15s,color .15s,opacity .2s}
button:hover{background:var(--fill-top)}
button.primary,button.approve{background:var(--primary-bg);color:var(--primary-fg)}
button.primary:hover,button.approve:hover{background:#fff}
button.danger,button.reject{color:var(--bad)}
button.quiet{min-height:32px;padding:6px 12px;border-radius:999px;font-size:12.5px;background:var(--fill);color:var(--fg-2)}
button.quiet:hover{background:var(--fill-hi);color:var(--fg)}
.decide .actions button{min-width:9.5em}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
details>summary{cursor:pointer;min-height:36px;padding:8px 0;font-size:13.5px;font-weight:600;color:var(--fg-2);list-style-position:inside}
details>summary:hover{color:var(--fg)}
details.more>summary{color:var(--fg-3);font-weight:500}
fieldset{border:1px solid var(--line);border-radius:12px;padding:14px 16px;margin:20px 0}
legend{padding:0 6px;color:var(--fg-2);font-size:13.5px}
fieldset label{display:flex;gap:10px;align-items:flex-start;padding:8px 0;cursor:pointer}
fieldset label small{display:block;color:var(--fg-2);font-size:12.5px}
input[type=checkbox]{margin-top:3px;width:18px;height:18px;accent-color:var(--accent)}
.decide .field+.muted{margin-top:10px}
.visually-hidden{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
/* A change in memory: its department's house (or the lighthouse), opening to all of it. */
.changes{display:grid;gap:12px;margin-top:16px}
.card.change{margin:0;padding:0;min-width:0}
.change>summary{display:grid;grid-template-columns:52px minmax(0,1fr);gap:4px 18px;padding:16px 20px 14px;list-style:none;font-weight:400;color:var(--fg)}
.change>summary::-webkit-details-marker{display:none}
.change .who{grid-row:1/5;align-self:end;display:flex;align-items:flex-end;height:100%;max-height:120px}
.change .who svg{width:100%;max-height:120px;display:block}
.change .what{font:500 clamp(19px,2vw,23px)/1.22 var(--serif);overflow-wrap:anywhere}
.change .said{font-size:14px;line-height:1.5;color:var(--fg-2);overflow-wrap:anywhere}
.change .toggle{justify-self:start;margin-top:8px;padding:5px 11px;border-radius:999px;background:var(--fill);color:var(--fg-2);font-size:12.5px;font-weight:600}
.change>summary:hover .toggle{background:var(--fill-hi);color:var(--fg)}
.change .shut,.change[open] .see{display:none}.change[open] .shut{display:inline}
.change .all{padding:4px 20px 18px;display:grid;gap:12px}
.change .all .meta{margin:0}
.change.undone .what,.change.undone .said{opacity:.6}
p.look{margin:20px 0 0!important}
/* The setting: both choices side by side, the one in force lit. */
.choices{display:grid;gap:14px;margin:20px 0}
.choice{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:20px 22px;display:flex;flex-direction:column;gap:10px;align-items:flex-start}
.choice p{margin:0;color:var(--fg-2)}
.choice h3{font-size:24px}
.choice form{margin-top:auto;padding-top:8px}
.gate{--hue:#262523}.open-water{--hue:#2b2523}
.choice.now{border-color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent)}
/* The harbour: a calm header with each department a house on the quay, lit by its week. Only the houses and their words, no sky. */
.harbour{--water:0px;position:relative;isolation:isolate;display:flex;flex-direction:column;background:var(--bg);border-bottom:1px solid var(--line);overflow:hidden}
.stars,.orb,.far,.water,.reflection,.boat,.beam,.defs{display:none}
.over{display:flex;flex-direction:column;padding:0 max(20px,calc((100% - 1080px)/2))}
.masthead{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:4px 24px;padding:16px 0;border-bottom:1px solid var(--line)}
.nameplate{font-size:22px;line-height:1.2;margin:0}
.ears{display:flex;align-items:center;gap:16px;font-size:13px;color:var(--fg-2)}
.ears button{min-height:32px;padding:6px 12px;font-size:12.5px;border-radius:999px;background:var(--fill)}
.lead{border:0;padding:clamp(24px,5svh,44px) 0 22px;gap:10px;max-width:760px}
.lead .kicker{margin:0}
.lead .headline{font-size:clamp(30px,4vw,46px);line-height:1.08;letter-spacing:-.035em;margin:0;text-wrap:balance}
.lead .dek{font-size:15.5px;line-height:1.55;max-width:40em;color:var(--fg-2)}
.jump{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px!important}
.jump a{display:inline-flex;align-items:center;min-height:32px;padding:6px 13px;border-radius:999px;background:var(--fill-hi);color:var(--fg);text-decoration:none;font-weight:600;font-size:12.5px}
.jump a:first-child{background:var(--primary-bg);color:var(--primary-fg)}
.jump a:hover{background:var(--fill-top);color:var(--fg)}
.jump a:first-child:hover{background:#fff;color:var(--primary-fg)}
.town{position:relative;z-index:1;overflow:auto hidden;scrollbar-width:none;padding:0 max(12px,calc((100% - 1080px)/2))}
.town ul{display:flex;justify-content:flex-start;align-items:flex-end;gap:4px;list-style:none;margin:0;padding:0}
.town li{position:relative;flex:0 1 96px;min-width:56px}
.town a{display:block;color:var(--fg);text-decoration:none}
.town a>svg{display:block;width:70%;margin:0 auto;transition:transform .25s;transform-origin:bottom}
.town a:hover>svg{transform:scale(1.05)}
.town a:focus-visible{outline-offset:-2px}
.sign{display:flex;flex-direction:column;padding:8px 2px 12px;text-align:center;font-size:12px;line-height:1.35;color:var(--fg-3);border-top:1px solid var(--line-strong)}
.sign *{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sign strong{color:var(--fg-2);font-weight:600}
.sign .asking{color:var(--accent);font-weight:600}
.town a:hover strong{color:var(--fg)}
.wall{fill:var(--wall)}.shade{fill:#0000002e}.door{fill:#161514}.shop{fill:#3a3734}.attic{fill:#1f1e1c}
.dim rect{fill:#1f1e1c}.lit rect{fill:#e9b48f}
.dim path,.lit path{fill:none;stroke:#ffffff30;stroke-width:1.4}
.lantern circle{fill:var(--accent)}.lantern .halo{fill:var(--accent);opacity:.45;filter:blur(7px);animation:pulse 3s ease-in-out infinite}
/* The lighthouse end of the harbour, at the top of the memory history. */
.harbour.point{display:flex;padding-bottom:12px}
.point .lead{display:flex;flex-direction:column;max-width:min(760px,78%)}
.point .lead p{margin:0}
.point .lead a{color:var(--link);font-weight:600}
.light-end{position:absolute;right:max(20px,calc((100% - 1080px)/2));bottom:0;width:clamp(48px,6vw,72px);z-index:-1;opacity:.8}
.tower{display:block;width:100%}
.tower .rock{fill:#24221f}.tower .pale{fill:#5d5953}.tower .band{fill:var(--accent)}.tower .iron{fill:#161514}.tower .lamp{fill:#e9b48f}.tower .pane{fill:none;stroke:#161514;stroke-width:2}
.point .windows{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 0;padding:0}
.point .windows>*{display:inline-flex;align-items:center;min-height:32px;padding:6px 13px;border-radius:999px;font-weight:600;font-size:12.5px;color:var(--fg-2);background:var(--fill);text-decoration:none}
.point .windows>a:hover{background:var(--fill-hi);color:var(--fg)}
.point .windows>strong{background:var(--primary-bg);color:var(--primary-fg)}
@keyframes pulse{50%{opacity:.15}}
@keyframes spin{to{transform:rotate(360deg)}}
/* Under the header: the way around, then the sections. */
.index ol{list-style:none;display:flex;flex-wrap:wrap;gap:6px;margin:0;padding:18px 0 0}
.index li{display:flex;align-items:center;gap:6px;min-height:32px;padding:0 12px 0 0;border-radius:999px;background:var(--fill);font-size:12.5px;font-weight:600}
.index a{display:inline-flex;align-items:center;min-height:32px;padding:6px 0 6px 12px;color:var(--fg-2);text-decoration:none}
.index li:hover{background:var(--fill-hi)}
.index li:hover a{color:var(--fg)}
.index li>.muted{color:var(--fg-3)}
.briefs{margin-top:32px}
.brief{gap:8px}
.brief .items>li{padding:12px 0}
/* A brief's Markdown: headings under the card's title, lists, code and quotes, all in the body's size. */
.md{overflow-wrap:anywhere;color:var(--fg)}
.md>:last-child{margin-bottom:0}
.md p,.md ul,.md ol,.md pre,.md blockquote,.md .md-table{margin:0 0 10px}
.md h4,.md h5{font-family:var(--sans);letter-spacing:0;line-height:1.35;margin:16px 0 6px}
.md h4{font-size:12px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--fg-2)}
.md h5{font-size:1em;font-weight:600}
.md>h4:first-child,.md>h5:first-child{margin-top:0}
.md ul,.md ol{padding-left:22px}
.md li{margin:2px 0}
.md li.task{list-style:none;margin-left:-18px}
.md li>p{margin:4px 0}
.md pre{background:var(--inset);border-radius:10px;padding:10px 14px;overflow-x:auto;white-space:pre}
.md pre code{background:none;padding:0}
.md blockquote{margin-left:0;padding-left:12px;border-left:2px solid var(--line-strong);color:var(--fg-2)}
.md hr{border:0;border-top:1px solid var(--line);margin:14px 0}
.md .md-table{overflow-x:auto}
.md table{border-collapse:collapse;font-size:inherit}
.md th,.md td{border-bottom:1px solid var(--line);padding:4px 10px 4px 0;text-align:left;vertical-align:top}
.brief>details>.md{margin-top:4px}
/* The same Markdown wherever agents' words show: on a sunken ground, as a quote, muted. Its own blocks set the spacing, not the source's line ends. */
.md.text,.md.quote{white-space:normal}
.md.muted{color:var(--fg-2)}
.md.quote h4,.md.quote h5{font-family:var(--sans)}
.md .md-task{margin-right:2px}
.md a{overflow-wrap:anywhere}
.card.asks .ask-more{font-size:15.5px;line-height:1.55;max-width:52em}
.why .label{display:block;margin-bottom:2px}
.react{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:8px 0 0}
.whole{margin-top:6px;padding-top:12px;border-top:1px dashed var(--line)}
.whole .react{margin-top:0}
.columns{display:grid;gap:0 40px}
.columns>section{min-width:0}
.columns>section:first-child{grid-column:1/-1}
ul.roster{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,240px),1fr));gap:12px}
ul.roster>li,ul.roster>li:first-child{border:1px solid var(--line);border-radius:14px;background:var(--surface);color:var(--fg);padding:18px 18px 8px;display:flex;flex-direction:column}
ul.roster h3{font-size:24px;margin-bottom:6px}
ul.roster h3 a{color:var(--fg);text-decoration:none}
ul.roster h3 a:hover{text-decoration:underline}
ul.roster .meta-line{margin-top:auto}
ul.log>li{border-top:0;border-left:2px solid var(--wall);padding:4px 0 4px 14px;margin:0 0 14px}
.colophon{margin-top:72px;font-size:12.5px;color:var(--fg-3);max-width:none}
/* The spend page: the month's money in a quiet ledger, a coin in the accent, and bars of what the tokens were worth (the paid part brighter). */
.ledger{--hue:#24231f}
.ledger .coin{flex:0 0 auto;align-self:center;display:grid;place-items:center;width:clamp(72px,14vw,120px);aspect-ratio:1;margin-bottom:24px;border-radius:50%;background:var(--accent-soft);color:var(--accent);font:500 clamp(40px,8vw,72px)/1 var(--serif);box-shadow:inset 0 0 0 2px var(--accent)}
.ledger .months{display:flex;flex-wrap:wrap;gap:8px 18px;margin:14px 0 0;font-size:13.5px}
ul.bars>li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 14px;align-items:baseline}
ul.bars .what{font-weight:600;overflow-wrap:anywhere}
ul.bars .nums,li.cost .nums{font-size:13.5px;text-align:right;font-variant-numeric:tabular-nums}
ul.bars .meta-line{grid-column:1/-1}
.bar{grid-column:1/-1;display:block;height:8px;border-radius:999px;overflow:hidden;background:var(--fill)}
.bar>span{display:block;height:100%;background:var(--fg-3)}
.bar .paid{display:block;height:100%;background:var(--accent)}
li.cost{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px 14px;align-items:baseline}
li.cost .actions{grid-column:1/-1;margin-top:4px}
.cost-form .row{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px;margin-top:12px}
.cost-form select{width:100%}
.plans .plan-forms{display:grid;gap:0 18px}
.plans fieldset{background:var(--surface)}
.plans legend{background:var(--accent-soft);color:var(--accent);font-weight:600;padding:2px 10px;border-radius:999px}
@media (min-width:860px){.plans .plan-forms{grid-template-columns:1fr 1fr}}
/* The sign-in page's nameplate. */
.masthead.door{display:block;text-align:center;padding:12svh 0 20px;border:0}
.door .nameplate{font-size:clamp(44px,9vw,76px);line-height:1;letter-spacing:-.035em}
.door .motto{margin:28px 0 0;color:var(--fg-2)}
/* The front page's in-place results. The button the owner clicked says what happened; its card fades where it is, at
   the same height, so nothing on the page moves. No scroll anchoring either: the page never scrolls on its own. */
html{overflow-anchor:none}
.spin{width:13px;height:13px;flex:none;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:spin .7s linear infinite}
button[aria-busy=true]{cursor:progress}
button[aria-disabled=true]{cursor:default}
button[aria-disabled=true]:not([aria-busy=true]):not(.done):not([aria-pressed=true]){opacity:.45}
button.done,button.done:hover{background:var(--ok-soft);color:var(--ok)}
button.reject.done,button.danger.done{background:var(--fill-hi);color:var(--fg-2)}
button.failed,button.failed:hover{background:var(--bad-soft);color:var(--bad)}
button[aria-pressed=true],button[aria-pressed=true]:hover{background:var(--accent-soft);color:var(--accent)}
.card.settled>.card-head,.card.settled>h3,.card.settled>.body,.card.settled .decide details,.card.settled .decide label,.card.settled>details.more{opacity:.5;transition:opacity .25s}
.connection.settled .tags{opacity:.5}
.loading-list ul.plain{opacity:.45;transition:opacity .2s}
.failure{display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center;font-size:13.5px;color:var(--bad);margin:2px 0 0;flex-basis:100%}
.failure a{color:inherit;font-weight:600}
.loading{min-height:60svh;display:grid;place-items:center;color:var(--fg-3)}
@media (min-width:860px){
.choices{grid-template-columns:1fr 1fr}
.columns{grid-template-columns:1fr 1fr}
}
@media (max-width:600px){.change>summary{grid-template-columns:40px minmax(0,1fr);gap:4px 14px;padding:16px}.change .all{padding:4px 16px 16px}.change dl.meta{grid-template-columns:1fr}.change dl.meta dd{margin-bottom:6px}.point .lead{max-width:none;padding-bottom:96px}.card{padding:16px 16px 12px}.banner{padding:18px 18px 0}.ears{display:contents}.dateline{order:3;width:100%}section{margin-top:44px}.decide .actions button{flex:1 1 0;min-width:0}}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}*{animation:none!important;transition:none!important}}
`;
