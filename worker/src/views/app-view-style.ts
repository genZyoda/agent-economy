// The owner view's own layer (web/app-view/), inlined after the shared
// stylesheet (style.ts) and the owner page's (owner-style.ts) into the one
// ui:// resource a chat client draws in the conversation. It fits the owner
// page's look into a narrow frame that sizes itself to its content, and gives
// it a light layer for when the chat is light (the host says which; the owner
// page itself is dark only). Fonts fall back to the system stacks: the frame
// may load nothing from anywhere.
export const APP_VIEW_STYLE = `
:root[data-theme=light]{color-scheme:light;--bg:#faf8f5;--bg-1:#f4f1ec;--bg-2:#f7f4f0;--surface:#ffffff;--surface-hi:#f1ede7;--pane:#f6f3ee;--line:#1a191814;--line-strong:#1a191829;--fill:#1a19180a;--fill-hi:#1a191814;--fill-top:#1a19181f;--inset:#1a19180a;--fg:#1f1d1a;--fg-2:#5f5a53;--fg-3:#8a847b;--accent:#b4572f;--accent-fg:#fff8f3;--accent-soft:#b4572f1a;--primary-bg:#1f1d1a;--primary-fg:#faf8f5;--link:#1f5fbf;--link-hi:#174a96;--ok:#4f7a3a;--ok-soft:#4f7a3a1a;--warn:#8a6514;--warn-soft:#8a65141a;--bad:#b0442f;--bad-soft:#b0442f1a;--chart-bg:#f4f1ec;--chart-grid:#1a19180f}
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
.av .op-brief{margin:0;padding:0;border:0}
.av .card,.av .op-row{margin:0 0 12px}
.av-page{margin:10px 0 0}
`;
