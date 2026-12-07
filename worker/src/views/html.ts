// The Worker's few HTML pages share one shell: a small inline stylesheet, no
// scripts, and every interpolated string escaped. Text shown here can come
// from agents, connectors or whoever registered an OAuth client, so nothing
// is ever inserted unescaped.

export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** Content-Security-Policy for pages: inline styles only, forms post back here, no scripts, no framing. */
export const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

// One stylesheet for every page. The front page opens on a harbour under the
// owner's own sky; everything below it is lit against deep water, in solid
// colours. System font stacks only (no web fonts, no images, no CDNs).
const STYLE = `
:root{color-scheme:dark;--paper:#07222c;--sunken:#0d303b;--card:#0b2a35;--ink:#eef5ef;--muted:#a9c3c3;--rule:#24505b;--strong:#4d7f88;--accent:#ffc164;--link:#ffd796;--approve:#1b6b43;--on-approve:#fff;--reject:#a8321f;--warn-bg:#ffd877;--warn-fg:#3a2600;--bad-bg:#ffc9bd;--bad-fg:#63170b;--ok-bg:#b9ecc6;--ok-fg:#0c3a1f;--field:#fffaf0;--field-ink:#1d1a14;--serif:"Bodoni 72","Bodoni MT",Didot,"Iowan Old Style",Palatino,Georgia,serif;--sans:system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;--mono:ui-monospace,"SF Mono",Menlo,Consolas,monospace}
/* A department's colour: --hue is dark enough for white text, --wall is its house. */
.hue-0{--hue:#b03a1c;--wall:#d8502a}.hue-1{--hue:#0f6a5f;--wall:#1f9484}.hue-2{--hue:#1d4fc4;--wall:#3b74ea}.hue-3{--hue:#7a2b6b;--wall:#a8468f}.hue-4{--hue:#2f6b2c;--wall:#57944a}.hue-5{--hue:#8a5600;--wall:#e2a02c}.hue-6{--hue:#a3244e;--wall:#dc6684}.hue-7{--hue:#443ea6;--wall:#7a74da}
/* The lighthouse's own colour, for what no department did. */
.sea{--hue:#0b5a73;--wall:#3a93a8}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{margin:0;background:#07222c;color:var(--ink);font:17px/1.55 var(--sans);overflow-x:clip}
main{max-width:760px;margin:0 auto;padding:28px 20px 72px}
main.paper{max-width:none;padding:0 0 72px}
main.paper>section,main.paper>.columns,main.paper>.index,main.paper>.colophon{width:min(1160px,100% - 40px);margin-inline:auto}
h1,h2,h3{font-family:var(--serif);font-weight:400;letter-spacing:-.015em;margin:0}
h1{font-size:clamp(38px,7vw,60px);line-height:1.04;margin:0 0 12px;overflow-wrap:anywhere}
h2{font-size:clamp(32px,4.4vw,46px);line-height:1.08;margin:0 0 6px}
h3{font-size:24px;line-height:1.22;overflow-wrap:anywhere}
h2 .muted{font-size:.5em;font-family:var(--sans);letter-spacing:0;vertical-align:.35em}
p{margin:0 0 12px}
a{color:var(--link);text-underline-offset:3px;text-decoration-thickness:1px}
code{font-family:var(--mono);font-size:.85em;background:var(--sunken);padding:1px 5px;border-radius:3px}
.muted{color:var(--muted)}
.small{font-size:15px}
.kicker{display:block;font-size:15px;font-weight:600;color:var(--accent);margin:0 0 6px}
.kicker.quiet{color:inherit}
.meta-line{font-size:14px;color:var(--muted);margin:0}
.pre{white-space:pre-wrap;overflow-wrap:anywhere}
.text{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--sunken);padding:12px 16px;margin:0}
.quote{white-space:pre-wrap;overflow-wrap:anywhere;margin:0;font-size:19px;line-height:1.5}
.label{font-size:14px;font-weight:600;color:var(--muted);display:block;margin-bottom:6px}
header.top{margin:8px 0}
header.top .back{font-size:15px;margin:0 0 22px}
header.top .dek{font-size:20px;line-height:1.45;margin:0}
.banner{display:flex;gap:24px;align-items:flex-end;justify-content:space-between;background:var(--hue);color:#fff;padding:24px 28px 0;--link:#fff;--accent:#fff;overflow:hidden}
.banner>div{padding-bottom:30px;min-width:0}
.banner>svg{flex:0 0 auto;width:clamp(84px,20vw,150px);display:block}
section{margin:64px 0 0}
section>p.muted:first-of-type{margin-bottom:18px}
article{border-top:1px solid var(--rule);padding:20px 0 6px;display:flex;flex-direction:column;gap:12px}
article>p{margin:0}
/* Cards are solid colour: a question wears its department's, everything else is lamp-lit paper. */
.card{color-scheme:light;--ink:#1d1a14;--muted:#645a47;--rule:#d3c19a;--strong:#1d1a14;--accent:#8f3412;--link:#7c2d12;--sunken:#f1e3c2;background:#fbf0d8;color:var(--ink);border:0;padding:24px 26px 20px;margin:18px 0 0}
.card.asks,.card.change,.choice{color-scheme:dark;--ink:#fff;--muted:#fffd;--rule:#fff6;--strong:#fff;--accent:#fff;--link:#fff;--sunken:#0003;background:var(--hue)}
.card.asks h3{font-size:clamp(27px,3.8vw,40px);line-height:1.14;max-width:24em}
.card.asks.long h3{font:500 18px/1.5 var(--sans);letter-spacing:0;max-width:44em}
.card.asks .approve{background:#fff;border-color:#fff;color:#14181a}
.card-head{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:baseline;justify-content:space-between}
.card-head .kicker{margin:0}
.tags{display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center}
.tag{display:inline-block;padding:1px 8px;font-size:13px;font-weight:600;background:#cfe0e4;color:#10272f;white-space:nowrap}
.tag.attention{background:var(--warn-bg);color:var(--warn-fg)}
.tag.done{background:var(--ok-bg);color:var(--ok-fg)}
.notice{font-size:16px;padding:12px 16px;margin:0}
.warn{background:var(--warn-bg);color:var(--warn-fg)}
.bad{background:var(--bad-bg);color:var(--bad-fg)}
.ok{background:var(--ok-bg);color:var(--ok-fg)}
.notice a{color:inherit;font-weight:600}
main>.notice{margin:0 0 20px}
main.paper>.notice{margin:0;padding-inline:max(20px,4vw)}
/* A decision returns to its own section, so its confirmation follows there and the section's heading stays clear of it. */
main>.notice.ok{position:sticky;top:8px;z-index:1}
main.paper>.notice.ok{top:0}
h2[id]{scroll-margin-top:88px}
button:active{opacity:.6}
ul.plain{list-style:none;padding:0;margin:4px 0 0}
ul.plain>li{padding:14px 0;border-top:1px solid var(--rule)}
ul.plain>li:first-child{border-top:0}
dl.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:22px;margin:22px 0 0}
dl.stats dt{font-size:15px;color:var(--ink)}
dl.stats dd{margin:0;font:400 clamp(34px,4vw,50px)/1.1 var(--serif);color:var(--accent);font-variant-numeric:lining-nums}
dl.stats dd.hint{font:14px/1.4 var(--sans);color:var(--muted)}
dl.meta{display:grid;grid-template-columns:max-content 1fr;gap:4px 14px;margin:8px 0 4px;font-size:14px}
dl.meta dt{color:var(--muted)}
dl.meta dd{margin:0;overflow-wrap:anywhere}
label.field{display:flex;flex-direction:column;gap:6px;font-weight:600;font-size:15px}
textarea,select,input[type=password],input[type=text]{font:17px/1.45 var(--sans);width:100%;padding:12px 14px;border:1px solid #0003;border-radius:0;background:var(--field);color:var(--field-ink);color-scheme:light}
select{width:auto;min-height:46px}
.actions{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;margin-top:12px}
button{font:600 16px/1.2 var(--sans);min-height:48px;padding:10px 24px;cursor:pointer;border:1.5px solid var(--strong);border-radius:0;background:transparent;color:var(--ink)}
button:hover{text-decoration:underline;text-underline-offset:3px}
button.primary,button.approve{background:var(--approve);border-color:var(--approve);color:var(--on-approve)}
button.danger,button.reject{color:var(--reject);border-color:var(--reject)}
article:not(.card) button.danger{color:#ffb3a4;border-color:#ffb3a4}
button.quiet{border-color:var(--rule);font-weight:500;min-height:44px;padding:8px 16px;font-size:15px}
.decide .actions button{flex:1 1 140px}
:focus-visible{outline:3px solid var(--accent);outline-offset:3px}
details>summary{cursor:pointer;min-height:44px;padding:10px 0;font-size:15px;font-weight:600;color:var(--link);list-style-position:inside}
details.more>summary{color:var(--muted);font-weight:500}
fieldset{border:1px solid var(--rule);padding:14px 16px;margin:20px 0}
legend{padding:0 6px;color:var(--muted);font-size:15px}
fieldset label{display:flex;gap:10px;align-items:flex-start;padding:8px 0;cursor:pointer}
fieldset label small{display:block;color:var(--muted);font-size:14px}
input[type=checkbox]{margin-top:4px;width:20px;height:20px;accent-color:var(--accent)}
.decide .field+.muted{margin-top:10px}
.visually-hidden{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
/* A change in memory: its department's colour and house (or the lighthouse), opening to all of it. */
.changes{display:grid;gap:16px;margin-top:18px}
.card.change{margin:0;padding:0;min-width:0}
.change>summary{display:grid;grid-template-columns:64px minmax(0,1fr);gap:4px 20px;padding:20px 24px 18px;list-style:none;font-weight:400;color:#fff}
.change>summary::-webkit-details-marker{display:none}
.change .who{grid-row:1/5;align-self:end;display:flex;align-items:flex-end;height:100%;max-height:150px}
.change .who svg{width:100%;max-height:150px;display:block}
.change .what{font:400 clamp(23px,2.5vw,30px)/1.18 var(--serif);overflow-wrap:anywhere}
.change .said{font-size:17px;line-height:1.45;overflow-wrap:anywhere}
.change .toggle{justify-self:start;margin-top:8px;padding:8px 16px;border:1.5px solid #fff;font-size:15px;font-weight:600}
.change>summary:hover .toggle{background:#fff;color:#14181a}
.change .shut,.change[open] .see{display:none}.change[open] .shut{display:inline}
.change .all{padding:4px 24px 22px;display:grid;gap:14px}
.change .all .meta{margin:0}
.change .all button{background:#fff;border-color:#fff;color:#8f2413}
.change.undone{background:#12343f}
p.look{margin:22px 0 0!important}
/* The setting: both choices side by side, the one in force lit. */
.choices{display:grid;gap:16px;margin:22px 0}
.choice{padding:24px 26px;display:flex;flex-direction:column;gap:12px;align-items:flex-start}
.choice p{margin:0}
.choice h3{font-size:30px}
.choice form{margin-top:auto;padding-top:8px}
.choice button{background:#fff;border-color:#fff;color:#14181a}
.gate{--hue:#1d4fc4}.open-water{--hue:#b03a1c}
.choice.now{outline:4px solid #ffc164;outline-offset:-4px}
/* The harbour: sky, houses on the quay, and the water that mirrors them. */
.harbour{--water:clamp(150px,25svh,250px);--s1:#071a3a;--s2:#174a68;--s3:#c9784d;--w1:#1c4b5c;--hill1:#12303f;--hill2:#1c4557;--orb:#fff0cf;--dim:#16303f;position:relative;isolation:isolate;display:flex;flex-direction:column;min-height:max(100svh,700px);overflow:hidden;background:linear-gradient(var(--s1),var(--s2) 48%,var(--s3) 78%)}
.sky-dawn{--s1:#1c2f66;--s2:#7d4f7c;--s3:#ffb27c;--w1:#59506d;--hill1:#39335a;--hill2:#664a72}
.sky-day{--s1:#0b4f88;--s2:#1f7fa8;--s3:#b7e3dd;--w1:#1d6f86;--hill1:#1d5f68;--hill2:#4590a0;--orb:#fffbe6;--dim:#274b5c}
.sky-dusk{--s1:#171a4a;--s2:#6a2f63;--s3:#ff8a4c;--w1:#4c3558;--hill1:#2a2147;--hill2:#54305c;--orb:#ffd08a}
.sky-night{--s1:#030b1f;--s2:#0a2740;--s3:#1e5a6b;--w1:#0f3848;--hill1:#071c2a;--hill2:#0d2e3f}
.stars{position:absolute;inset:0 0 45%;z-index:-3;opacity:0;background:radial-gradient(1.5px 1.5px at 30px 40px,#fff,#0000),radial-gradient(1px 1px at 120px 130px,#fffc,#0000),radial-gradient(1.5px 1.5px at 210px 70px,#fffb,#0000),radial-gradient(1px 1px at 260px 190px,#fff,#0000),radial-gradient(1px 1px at 75px 220px,#fff9,#0000);background-size:290px 250px}
.sky-night .stars{opacity:.9}.sky-dusk .stars,.sky-dawn .stars{opacity:.4}
.orb{position:absolute;z-index:-3;right:15%;top:20%;width:clamp(70px,9vw,128px);aspect-ratio:1;border-radius:50%;background:var(--orb);box-shadow:0 0 60px 12px color-mix(in srgb,var(--orb) 45%,#0000),0 0 220px 70px color-mix(in srgb,var(--orb) 24%,#0000)}
.sky-dusk .orb,.sky-dawn .orb{top:42%}
.far{position:absolute;z-index:-2;left:0;bottom:var(--water);width:100%;height:30%}
.hill-1{fill:var(--hill1)}.hill-2{fill:var(--hill2)}
.over{flex:1;display:flex;flex-direction:column;padding:0 max(20px,4vw)}
.masthead{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:4px 24px;padding:18px 0}
.nameplate{font-size:30px;line-height:1.2;margin:0}
.ears{display:flex;align-items:center;gap:20px;font-size:15px}
.ears button{min-height:44px;padding:8px 18px;font-size:15px;border-color:#fffa}
.lead{border:0;padding:clamp(16px,5svh,64px) 0 28px;gap:14px;max-width:780px;text-shadow:0 1px 24px #0007}
.lead .kicker{margin:0;color:#fff}
.lead .headline{font-size:clamp(42px,6.6vw,88px);line-height:1;letter-spacing:-.025em;margin:0;text-wrap:balance}
.lead .dek{font-size:clamp(17px,1.5vw,20px);line-height:1.5;max-width:34em}
.jump{display:flex;flex-wrap:wrap;gap:10px;margin-top:6px!important}
.jump a{display:inline-flex;align-items:center;min-height:48px;padding:10px 22px;background:#fff4dc;color:#1d1a14;text-decoration:none;font-weight:600;text-shadow:none}
.jump a:hover{background:#fff}
.town{position:relative;z-index:1;min-height:120px;padding-bottom:var(--water);margin-bottom:calc(var(--water)*-1);overflow:auto hidden;scrollbar-width:none}
.town::after{content:"";position:absolute;z-index:-1;inset:auto 0 var(--water);height:62px;background:#10222b;border-top:3px solid #4d6670}
.town ul{display:flex;justify-content:safe center;align-items:flex-end;list-style:none;margin:0;padding:0 8px}
.town li{position:relative;flex:0 1 136px;min-width:52px}
.town a{display:block;color:#fff;text-decoration:none}
.town a>svg{display:block;width:100%;transition:transform .25s;transform-origin:bottom}
.town a:hover>svg{transform:scale(1.05)}
.town a:focus-visible{outline-offset:-3px}
.sign{display:flex;flex-direction:column;height:62px;padding:9px 4px 0;text-align:center;font-size:clamp(12px,1.25vw,15px);line-height:1.3;color:#cfe0e0;background:#10222b;border-top:3px solid #4d6670}
.sign *{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sign strong{color:#fff}
.sign .asking{color:#ffc164;font-weight:600}
.town a:hover strong{text-decoration:underline;text-underline-offset:3px}
.wall{fill:var(--wall)}.shade{fill:#0003}.door{fill:#221a17}.shop{fill:#ffcf7a}.attic{fill:var(--dim,#16303f)}
.dim rect{fill:var(--dim,#16303f)}.lit rect{fill:#ffdc8c}
.dim path,.lit path{fill:none;stroke:#fff7ea;stroke-width:1.6}
.lit rect{filter:drop-shadow(0 0 5px #ffc04d)}
.lantern circle{fill:#fff1c4}.lantern .halo{fill:#ffc44d;opacity:.75;filter:blur(7px);animation:pulse 3s ease-in-out infinite}
.sky-night .town svg{filter:brightness(.72)}.sky-dusk .town svg,.sky-dawn .town svg{filter:brightness(.88)}
.reflection{position:absolute;top:100%;left:0;right:0;transform:translateY(80%) scaleY(-.8);transform-origin:top;opacity:.7;pointer-events:none;filter:url(#ripple);-webkit-mask:linear-gradient(#0000 22%,#000);mask:linear-gradient(#0000 22%,#000)}
.reflection svg{display:block;width:100%}
.water{position:relative;height:var(--water);background:linear-gradient(var(--w1),#07222c)}
.glint{position:absolute;inset:0 -20%;background:repeating-linear-gradient(#0000 0 13px,#ffffff12 14px 15px,#0000 17px 29px);-webkit-mask:radial-gradient(60% 90% at 50% 20%,#000,#0000);mask:radial-gradient(60% 90% at 50% 20%,#000,#0000);animation:drift 9s ease-in-out infinite alternate}
.glint.two{animation-duration:14s;animation-direction:alternate-reverse;top:7px}
.boat{position:absolute;z-index:2;right:9%;top:2%;width:clamp(48px,6vw,92px);animation:bob 6s ease-in-out infinite}
.small-boat{right:auto;left:5%;top:-6%;width:clamp(30px,3.6vw,56px);animation-duration:8s}
.sail{fill:#f6e8cc}.hull{fill:#7d2b1b}.light{fill:#ffd27a}.boat svg{display:block;width:100%}
.defs{position:absolute}
/* The lighthouse end of the harbour, at the top of the memory history. */
.harbour.point{display:flex;min-height:max(78svh,600px)}
.point .lead{display:flex;flex-direction:column;max-width:min(780px,70%)}
.point .lead p{margin:0}
.point .lead a{color:#fff;font-weight:600}
.light-end{position:absolute;right:max(16px,8vw);bottom:calc(var(--water) - 14px);width:clamp(84px,12vw,164px);z-index:-1}
.tower{display:block;width:100%}
.tower .rock{fill:#10222b}.tower .pale{fill:#f6e8cc}.tower .band{fill:#c23a22}.tower .iron{fill:#221a17}.tower .lamp{fill:#ffdc8c}.tower .pane{fill:none;stroke:#221a17;stroke-width:2}
.beam{position:absolute;right:50%;top:17.3%;width:110vw;height:46vh;transform:translateY(-50%) rotate(-5deg);transform-origin:right center;background:linear-gradient(270deg,#ffe9aa 0,#ffe0934d 26%,#0000 82%);clip-path:polygon(100% 49%,0 0,0 100%,100% 51%);opacity:.5;animation:sweep 14s ease-in-out infinite alternate}
.sky-day .beam{opacity:.28}
.point .windows{display:flex;flex-wrap:wrap;gap:10px;margin:6px 0 0;padding:0}
.point .windows>*{display:inline-flex;align-items:center;min-height:48px;padding:10px 20px;font-weight:600;text-shadow:none;border:1.5px solid #fff4dc;color:#fff;background:#07222cb3;text-decoration:none}
.point .windows>a:hover{text-decoration:underline}
.point .windows>strong{background:#fff4dc;color:#1d1a14}
@keyframes sweep{to{transform:translateY(-50%) rotate(9deg)}}
@keyframes pulse{50%{opacity:.2}}
@keyframes drift{to{transform:translateX(6%)}}
@keyframes bob{50%{transform:translateY(5px) rotate(1.6deg)}}
/* Under the water: the way around, then the sections. */
.index ol{list-style:none;display:flex;flex-wrap:wrap;gap:4px 26px;margin:0;padding:18px 0}
.index li{display:flex;gap:7px;align-items:center;min-height:44px}
.index a{color:var(--ink);padding:10px 0}
.briefs{margin-top:28px}
.brief{gap:10px}
.react{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0 0}
.whole{margin-top:6px}
.whole .react{margin-top:0}
.columns{display:grid;gap:0 48px}
.columns>section{min-width:0}
.columns>section:first-child{grid-column:1/-1}
ul.roster{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,262px),1fr));gap:14px}
ul.roster>li{border:0;background:var(--hue);color:#fff;padding:22px 22px 10px;--muted:#fffd;--link:#fff;display:flex;flex-direction:column}
ul.roster h3{font-size:34px;margin-bottom:6px}
ul.roster .meta-line{margin-top:auto}
ul.log>li{border-top:0;border-left:6px solid var(--wall);padding:4px 0 4px 16px;margin:0 0 16px}
.colophon{margin-top:80px;font-size:15px;color:var(--muted);max-width:none}
/* The spend page: a ledger in deep green, a big coin, and bars of what the tokens were worth (the paid part in gold). */
.ledger{--hue:#0f5a3a}
.ledger .coin{flex:0 0 auto;align-self:center;display:grid;place-items:center;width:clamp(84px,18vw,150px);aspect-ratio:1;margin-bottom:24px;border-radius:50%;background:#ffc164;color:#5a3a00;font:400 clamp(52px,11vw,96px)/1 var(--serif);box-shadow:inset 0 0 0 7px #e2a02c,0 10px 40px #0006}
.ledger .months{display:flex;flex-wrap:wrap;gap:8px 22px;margin:14px 0 0;font-size:15px}
ul.bars>li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 14px;align-items:baseline}
ul.bars .what{font-weight:600;overflow-wrap:anywhere}
ul.bars .nums,li.cost .nums{font-size:15px;text-align:right;font-variant-numeric:tabular-nums}
ul.bars .meta-line{grid-column:1/-1}
.bar{grid-column:1/-1;display:block;height:12px;background:var(--sunken)}
.bar>span{display:block;height:100%;background:#3a93a8}
.bar .paid{display:block;height:100%;background:#1f5866}
li.cost{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px 14px;align-items:baseline}
li.cost .actions{grid-column:1/-1;margin-top:4px}
.cost-form .row{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px;margin-top:12px}
.cost-form select{width:100%}
.plans .plan-forms{display:grid;gap:0 18px}
.plans fieldset{background:#0f5a3a;border-color:#0f5a3a}
.plans legend{background:#ffc164;color:#3a2600;font-weight:600;padding:2px 10px}
@media (min-width:860px){.plans .plan-forms{grid-template-columns:1fr 1fr}}
/* The sign-in page's nameplate, mirrored. */
.masthead.door{display:block;text-align:center;padding:9svh 0 20px}
.door .nameplate{font-size:clamp(58px,13vw,120px);line-height:1;-webkit-box-reflect:below -.16em linear-gradient(#0000 35%,#fff5)}
.door .motto{margin:clamp(44px,9vw,90px) 0 0;color:var(--muted)}
@media (min-width:1100px){
.harbour{display:grid;min-height:max(100svh,820px);grid-template-rows:1fr var(--water)}
.over,.town{grid-area:1/1}
.over{z-index:2;pointer-events:none}.over a,.over button{pointer-events:auto}
.town{align-self:end}
.town ul{justify-content:safe flex-end;margin-left:auto;width:62%;padding-right:4vw}
.lead{max-width:34vw}
.lead .headline{font-size:clamp(44px,4.7vw,76px)}
.orb{right:44%;top:13%}.sky-dusk .orb,.sky-dawn .orb{right:22%;top:24%}
}
@media (min-width:860px){
.choices{grid-template-columns:1fr 1fr}
.columns{grid-template-columns:1fr 1fr}
.decide .actions button{flex:0 1 200px}
}
@media (max-width:600px){.change>summary{grid-template-columns:44px minmax(0,1fr);gap:4px 14px;padding:18px}.change .all{padding:4px 18px 18px}.change dl.meta{grid-template-columns:1fr}.change dl.meta dd{margin-bottom:6px}.point .lead{max-width:none;padding-bottom:190px}.card{padding:20px 18px 16px}.sign{font-size:11.5px;padding-inline:1px}.banner{padding:20px 18px 0}.ears{display:contents}.dateline{order:3;width:100%;font-size:15px}.orb{right:8%;top:46%}section{margin-top:52px}}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}*{animation:none!important;transition:none!important}}
`;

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
