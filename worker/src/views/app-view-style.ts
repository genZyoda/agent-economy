// The owner view's own layer (web/app-view/), inlined after the shared
// stylesheet (style.ts) and the owner page's (owner-style.ts) into the one
// ui:// resource a chat client draws in the conversation. It fits the owner
// page's look into a narrow frame that sizes itself to its content, and gives
// it a light layer for when the chat is light (the host says which; the owner
// page itself is dark only). Fonts fall back to the system stacks: the frame
// may load nothing from anywhere. The light colours are the shared LIGHT_TOKENS (tokens.ts).
import { LIGHT_TOKENS_CSS } from "./tokens.ts";

export const APP_VIEW_STYLE = `
${LIGHT_TOKENS_CSS}
:root[data-theme=light] .hue-0,:root[data-theme=light] .hue-1,:root[data-theme=light] .hue-2,:root[data-theme=light] .hue-3,:root[data-theme=light] .hue-4,:root[data-theme=light] .hue-5,:root[data-theme=light] .hue-6,:root[data-theme=light] .hue-7{--hue:var(--surface)}
:root[data-theme=light] textarea{color-scheme:light}
html,body{background:var(--bg);min-height:0}
body{font-size:14px}
.av-main{max-width:none;margin:0;padding:16px}
.op.av{min-height:0}
.op.av::before{height:220px}
.op.av>*{width:100%}
.av-nameplate{margin:0 0 6px}
.av-nameplate a{color:var(--fg-2);text-decoration:none;font:500 15px/1.2 var(--serif);letter-spacing:-.01em}
.av-head{display:flex;flex-direction:column;gap:6px;margin:0 0 14px}
.av-head .kicker{margin:0}
.av .op-headline{font-size:clamp(26px,5vw,38px);max-width:none}
.av .op-section{padding:0;margin:0;border:0}
.av .op-section>h2{display:none}
.av .op-brief{margin:0;padding:0;border:0;border-radius:0;overflow:visible}
.av .card,.av .op-row{margin:0 0 12px}
.av-page{margin:10px 0 0}
`;
