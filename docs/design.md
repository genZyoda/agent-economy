# Design decisions

The choices that shape agent-economy, and what it deliberately is not.

- **The back office never calls a model.** It stores, serves and counts.
  Thinking happens in the engines you already pay for, so it holds no API
  keys and spends no one's credits.
- **Drizzle only.** Every query is a typed Drizzle builder and every schema
  change a generated migration; released migrations are frozen, since people
  have applied them to their own databases. A test fails on hand-written SQL.
- **The owner decides.** Changing the memory mode and undoing accept the
  owner's signed-in page and nothing else: no kit token, connector, MCP tool
  or the owner key itself. Inbox items are decided and runs answered there
  too, unless the owner turns on `decide_inbox` and `answer_run` (see
  [Letting your assistant apply your decisions](mirror.md#letting-your-assistant-apply-your-decisions-optional)): then their own assistant may
  apply the owner's decisions and answers, only on the owner's explicit
  instruction in the current conversation. Departments, routines and subagents never decide, and an
  agent never approves its own proposal on its own judgement.
- **A small front end, kept strict.** The owner page (`/` and `/more`) is a
  small React app built into the Worker's own assets, with a
  Content-Security-Policy of `script-src 'self'` and Trusted Types, and no
  inline scripts, CDN or `innerHTML`. Every other page (login, consent, a
  department's page, `/history`) is server-rendered HTML with plain forms and
  no scripts. There is no design system and no Next.js.

## What this deliberately is not

- **Not an agent or an agent framework.** It doesn't run or schedule
  sessions; your harnesses do. It never picks a model for you: a department
  runs on the model and effort you set, or your session's own.
- **Not a hosted service.** There is no shared server and no account with us.
  Each person deploys their own copy, and their data stays in their
  Cloudflare account.
- **Not a team tool.** One owner per deployment; departments are your own
  agents, not other people.
- **Not a place for secrets.** Memory is text your agents read; keep keys and
  passwords in a password manager.
