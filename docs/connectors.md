# Connect claude.ai or ChatGPT

Add a custom connector (MCP server) in claude.ai or ChatGPT with your
Worker's MCP address:

```
https://agent-economy.<your-subdomain>.workers.dev/mcp
```

The app sends you to your Worker to approve it. If you're not signed in,
paste your owner key on the login page; then choose what the app may do
(read, write, forget) and allow it. Access lasts 30 days, then the app asks
again. To see what can reach your Mirror, open the **Connections** section of
your approval page: it lists each machine's kit token and each connector you
approved, with a Revoke button that cuts it off at once (the same action is
`POST /v1/connections/{id}/revoke` from your signed-in session; see
[api.md](api.md)).

## Your page inside the chat (MCP Apps)

Ask a connected chat "what needs me?", "what got done today?" or "show me
my morning brief", and the assistant calls `show_needs_you`, `show_today`
or `show_brief`. In a chat client that supports MCP Apps (the
`io.modelcontextprotocol/ui` extension), the answer is your page's own
section, drawn in the conversation: the questions waiting on you with what
each holds up, what finished in the last day, or a brief with its charts
and sections. Clients without it get the same thing as text.

The view is read-only. A question links to your page to answer it, unless
you turned on [`answer_run`](mirror.md#letting-your-assistant-apply-your-decisions-optional):
then it carries an answer box whose Send answer calls that same tool,
through the chat's own connection. Memory and department changes, and
Undo, stay on your history page, which the view links to. The view runs in
the chat's sandboxed frame and is declared able to load or reach nothing.

Which chat clients draw MCP Apps changes quickly; the extension's
[supported clients](https://github.com/modelcontextprotocol/ext-apps#supported-clients)
(at the time of writing ChatGPT, Claude, VS Code, Goose, Postman and
MCPJam) and the
[client matrix](https://modelcontextprotocol.io/extensions/client-matrix)
keep the current list. Specification:
[MCP Apps, 2026-01-26](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx).
