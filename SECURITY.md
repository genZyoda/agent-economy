# Security

agent-economy runs in your own Cloudflare account and holds your agents'
memory, so a vulnerability here could expose someone's private notes or let an
agent approve its own changes. Reports are very welcome.

## Reporting a vulnerability

Use GitHub's **private vulnerability reporting**:
[Security → Report a vulnerability](https://github.com/genZyoda/agent-economy/security/advisories/new).

That is the only channel. Please don't open a public issue, pull request or
discussion about a vulnerability, and don't include real memories, keys or
tokens in your report: a synthetic reproduction is enough.

We'll acknowledge the report, agree on a fix and a disclosure date with you,
and credit you in the advisory unless you'd rather stay anonymous.

## In scope

- Anything that lets a kit token, a connector, an agent or a stranger **decide**
  inbox items, answer runs, change the memory mode or undo changes. Those accept
  the owner's approval-page session only. The one exception is inbox items
  and runs through the `decide_inbox` and `answer_run` MCP tools, which exist
  only where the owner turned them on (`AGENT_DECISIONS`) and are for their own
  assistant, on their explicit instruction; a way to reach them while off, over
  REST, or as a department is in scope.
- Reading or writing another owner's data, or widening a credential's own
  permissions.
- Leaking the owner key, a kit token, an OAuth token or memory content: into
  logs, URLs, error messages or files that aren't owner-only.
- Cross-site request forgery or script injection on the approval page.
- Stored text reaching an agent's context as instructions where the design
  says it is information only.
- The kit or setup writing outside the files they document, or with looser
  permissions than documented.

## Not a vulnerability

- Someone signed in to Cloudflare on the machine you deploy from can control
  your back office. That account is the master key by design (see "What's
  public, what's yours" in [docs/privacy.md](docs/privacy.md)).
- An agent on your machine reading files your user can read. The owner key is
  never written to disk for exactly this reason.
- Cloudflare free-plan limits being reached.

## Supported versions

Each person deploys their own copy from `main`. Fixes land on `main`; update
with `git pull`, then `npm run deploy` on the machine you deploy from (or `npm run setup`, which also refreshes the kit).
