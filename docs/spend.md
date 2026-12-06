# Spend: what your agents cost

The spend page (`/spend` on your back office, and the Spend panel on the front page) answers one question: how much is this costing me
out of pocket? It counts three kinds of money:

1. **What you pay for**: subscriptions (Claude, ChatGPT, Grok, T3 Code, …), prepaid API credit and a cloud plan. You enter these once,
   on the page or by telling any session ("I pay $20 a month for ChatGPT Plus"); it saves them with `save_cost`. A monthly cost counts in
   full each month it runs, a yearly one a twelfth.
2. **Pay-per-token use**: sessions that ran on an API key. The engine's own reported cost when it gives one (OpenCode and Grok do),
   otherwise the tokens times the model's API price.
3. **Cloudflare beyond its allowance**: $0 on the Free plan (requests past the daily allowance fail rather than bill); on Workers Paid,
   anything past what the plan includes.

Beside the total, kept apart and labelled, is **covered by plans**: what your subscription sessions would have cost at API prices. It is
not money you spent; it tells you what the subscriptions are worth to you.

## Where the numbers come from

| Source        | How it is read                                                                                                         | Measured or estimated                          |
| ------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Claude Code   | `~/.claude/projects/*/<session>.jsonl` and its `subagents/`: the usage on each assistant reply, counted once per reply | Tokens measured; value estimated at API prices |
| Codex         | `~/.codex/sessions/**/rollout-*.jsonl`: the running `token_count` totals, split by the model in use                    | Tokens measured; value estimated               |
| OpenCode      | `~/.local/share/opencode/storage/message/<session>/*.json`: tokens and cost on each reply                              | Tokens and cost measured                       |
| Grok          | `~/.grok/sessions/<folder>/<session>/usage.json`: totals per model, with cost                                          | Tokens and cost measured                       |
| T3 Code       | Runs the engines above, so its work is in their logs                                                                   | Counted there, never twice                     |
| Subscriptions | You enter them                                                                                                         | Exact, as entered                              |
| Cloudflare    | Cloudflare's GraphQL Analytics API, if you store a token (below)                                                       | Requests and D1 rows measured                  |

The kit reads these logs on the machine where the engines run, during its hourly background `mirror sync` (and whenever you run
`mirror usage`). Only files that changed since the last send are read again. It sends **only numbers and names**: token counts, the model
id, the session id, the project's folder name, and the plan the engine is signed in with. Never conversation text. Each session's totals
replace the earlier ones on the back office, so a resend never counts twice.

How a session was paid for is read from the engine's sign-in on that machine: Claude Code signed in with a subscription (or an
`ANTHROPIC_API_KEY` in its environment, which means per token); Codex's `auth_mode` (ChatGPT sign-in or API key); Grok's sign-in (or an
`XAI_API_KEY`); OpenCode by whether it reported a cost (a session it says cost nothing is counted as unknown, since it may be a free model). It applies to every session the kit reads on that machine, so if you switched
between a subscription and a key, older sessions take the current setting.

API prices come from [LiteLLM's open price list](https://github.com/BerriAI/litellm) (MIT), trimmed to Anthropic, OpenAI, xAI and Google
models and checked in as `worker/src/models/pricing-data.ts`. Refresh it with `npm run prices:update`. A model with no price shows on
the page as unpriced, and adds nothing to the estimates.

The page attributes a session to a department when a department's run named that session with `sessionId` on `report_run`.

## The first time

- **Backfill**: the first sync reads the last 90 days of logs. To read further back, or to resend everything, run
  `node --experimental-strip-types ~/.agent-economy/kit/bin/mirror.ts usage --days 365 --all`. Add `--dry-run` to see what it found
  without sending.
- **Subscriptions**: the page lists the plans your engines are signed in to that no cost you entered covers, each with a form. Add what
  you pay; a free plan is never listed.

## Cloudflare (optional)

Without a token the page says the back office runs on your Cloudflare account and counts a Workers Paid plan only if you entered one. To
see its requests and database rows:

1. In the Cloudflare dashboard, create an API token with one permission: **Account → Account Analytics → Read**, for your account.
2. From your clone, store it and your account id as Worker secrets:

   ```sh
   npx wrangler secret put CF_ANALYTICS_TOKEN --config worker/wrangler.local.jsonc
   npx wrangler secret put CF_ACCOUNT_ID --config worker/wrangler.local.jsonc
   ```

The page then shows the month's requests, D1 rows read and written, the busiest day against the Free plan's daily allowance and, on
Workers Paid (enter it as a cloud cost named "Workers Paid"), any charge beyond what the plan includes. The token can only read
analytics. Cloudflare keeps 31 days of these numbers, so older months show less.

## Not covered yet

- OpenCode 2 keeps its sessions in a database the kit doesn't read yet; OpenCode 1's files are read.
- Other connectors (an MCP server you pay for, a hosted search API) aren't read automatically: enter them as a cost.
- Exact invoices: the page doesn't log in to any provider's billing. A subscription is what you entered; per-token money is the engine's
  figure or an estimate.
