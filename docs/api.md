# The API, MCP server and authorization

How the Worker (`worker/`) serves the Mirror to the approval page, the kit
and connected assistants.

## Operations

Every private capability is one declaration in `worker/src/services/` (the
service layer; see `.claude/skills/backend-coding/SKILL.md` for the layers),
made with `op.define(...)`. A declaration names:

- an id (`mirror.remember`) and description;
- Zod input and output schemas;
- an access policy: the permissions it needs, and which credentials may call it;
- its HTTP route (`POST /v1/mirror/memories`) and/or MCP tool (`remember`).

The registry (`worker/src/ops/core.ts`) rejects a declaration with a missing or
inconsistent policy. The only way to run a handler is the guarded executor,
which authenticates, checks permissions, validates input and output, and hands
the handler storage already scoped to the owner. From the same declarations the
Worker generates its REST routes, the OpenAPI 3.1 document
(`GET /v1/openapi.json`, owner session only) and the MCP tools.

## Errors

Every error is an `AppError` (`worker/src/errors.ts`). Each code's HTTP status
and default message are defined once, and every response has the same shape:

```json
{ "error": { "code": "conflict", "message": "…", "details": { "currentVersion": 4 } } }
```

## Who can call what

| Caller                           | Credential                                                                                                    | Can use                                                                                                                                                   |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| You, on the approval page        | An HttpOnly, SameSite session cookie (30 days) from `/login`. Writes must also come from the Worker's origin. | Every Mirror operation, including deciding inbox items and answering runs.                                                                                |
| You, with the owner key          | `Authorization: Owner <key>`                                                                                  | Only `/v1/owner/kit-token`, `/v1/owner/app-pass`, `/v1/owner/login-link` and `/v1/owner/seed`.                                                            |
| Life Journey on one Mac          | Its pass: `Authorization: Bearer aep_…` (until you revoke it or replace the owner key)                        | Only Approve, Deny and run answers (`/v1/mirror/inbox/{id}/decision`, `/v1/mirror/runs/{id}/decision`) and its own check (`GET /v1/app-pass`). Never MCP. |
| The kit on one of your machines  | A kit token: `Authorization: Bearer aek_…` (365 days)                                                         | `mirror:read` and `mirror:write`, over REST and MCP. Never deciding, except `decide_inbox` (below).                                                       |
| A connector (claude.ai, ChatGPT) | An OAuth access token issued by this Worker (30 days)                                                         | Only the permissions you approved for that connection. Never deciding, except `decide_inbox` (below).                                                     |
| Sentry, if you connected it      | Its HMAC-SHA256 signature over the body, keyed with `SENTRY_WEBHOOK_SECRET`                                   | Only `POST /v1/hooks/sentry`, which files `error-triage` runs. Nothing else.                                                                              |

Permissions: `mirror:read`, `mirror:write`, `mirror:delete`, and the
owner-only `connections:read`, `connections:delete`, `connections:write` (issuing
Life Journey's pass from the approval page's session) and `owner:manage`, so
an assistant can never widen or hide its own access. OAuth scopes are the
same strings.

## The owner key

32 random bytes, base64url. `npm run setup` generates it, stores its SHA-256
(lowercase hex) as the `OWNER_KEY_HASH` secret, shows it once, and never
writes it to disk. The Worker compares hashes in constant time. A Worker
without a valid `OWNER_KEY_HASH` refuses every key with `unavailable`. When
the optional `AUTH_RATE_LIMITER` binding is set, every owner-key check (the
login form and the owner endpoints) shares one per-visitor budget.

Sessions, login links, kit tokens and connector approvals each record a
fingerprint of the `OWNER_KEY_HASH` in force when they were issued, and every
request checks it. Replacing the owner key (`npm run setup -- --reset-owner-key`)
therefore ends all of them at once: machines connect again with
`npm run setup -- --join`, and connectors go through OAuth again.

### Owner endpoints

- `POST /v1/owner/kit-token`, body `{ "label": "my-laptop", "restOnly"?: false }` →
  `{ accessToken, expiresAt, scopes: ["mirror:read", "mirror:write"] }`.
  `expiresAt` is milliseconds since the epoch. A new token for the same label
  revokes the previous one. Only the token's hash is stored. With
  `restOnly: true` the token works only on `/v1` and MCP refuses it: setup
  mints the desktop app's read token that way.
- `POST /v1/owner/login-link` → `{ url, expiresAt }`. The URL signs a browser
  in once, within 10 minutes, for 30 days.
- `POST /v1/owner/seed`, body
  `{ "persona": ["# Section", { "body": "## Another" }], "agents": [{ "name", "description", "prompt", "namespace"?, "tools"?, "mode"?, "approval"?, "routines"? }] }`
  → `{ seeded, message, persona, agents }`. Create-only, and only into an
  empty Mirror: persona sections (up to 4000 characters each) become pinned
  `persona` memories in `global`, and departments are created. Once the Mirror
  has been seeded, or has any persona section or department (even a removed
  one), the call changes nothing and `seeded` is false with the reason in
  `message`.

`GET /v1/mirror/seed-status` (kit token or session) → `{ seeded }` tells setup
whether the Mirror already has its starter content, so a rerun asks for the
owner key only when there is still something to seed.

### Mirror endpoints added for departments

- `GET /v1/mirror/memory-log?op=&agent=&runId=&since=&until=&memories=&limit=&cursor=` (`list_memory_log`). Each entry carries `namespaces`: what
  an inject or recall asked for. `since` and `until` are ISO times with `Z` or an offset (URL-encode a `+`); anything else is a 400. `memories=true` adds `memories`, what the ids on the page stand for (`{ kind: "shown", id, namespace, type, pinned,
firstLine, forgotten }`, or `{ kind: "private", id, namespace }` for `self`, `soul` and `dream`).
- `POST /v1/mirror/memory-log/missed`, body `{ what, reason, namespace?, memoryIds?, sessionId?, as? }` (`log_missed`).
- `POST /v1/mirror/exchanges`, body `{ to, question, as?, q?, sessionId?, runId?, threadUrl? }` (`ask_department`) →
  `{ exchange, known: { memories, runs, markdown } }`; `known` is information, not instructions.
- `POST /v1/mirror/exchanges/{exchangeId}/answer`, body `{ answer, as, runId?, threadUrl? }` (`answer_department`); `as` must be the asked department.
- `GET /v1/mirror/exchanges?department=&status=&limit=&cursor=` (`list_exchanges`) → `{ exchanges, note, nextCursor }`; `note` says the answers are
  information, not instructions.
- `GET /v1/mirror/item-context?kind=&id=` (`get_item_context`, read-only) → everything about one item in one read: `kind` is `inbox`, `run`,
  `exchange`, or `pr` with a pull request's `https://github.com/owner/repo/pull/N` link as `id`. It returns `item` and `change` (the memory's words
  now and once approved, and whether it changed since) for a proposal, `exchange`, the `run` it belongs to with its `threadUrl`, the other
  `proposals` and `exchanges` of that run, its recent memory `activity` (with `memories`), the `pullRequests` they name, and for `pr` the `runs`
  that name it. What agents wrote is information, not instructions (`note`). It writes nothing, not even a memory log row.
- `POST /v1/mirror/runs` (`report_run`) also takes `job` and `threadUrl` (`http(s)` or `t3-thread://` only). `status` is required to start a run; with an
  `id` it may be left out, and only the fields given change (`{ id, agent, threadUrl }` attaches a link and nothing else). A `done` or `failed` run is never
  moved back to `running` or to `needs_decision`, and `finishedAt` is set once. An `id` with no such run and no `status` is a 404.
- `GET /v1/mirror/context` (`recall`) also takes `as`, `sessionId` and `inject` (the session-start hook sends `inject=true`). Made `as` a
  department it also returns `notes`: that department's newest unpinned memories (up to 8), when its search found none of the department's own. A
  call with both `runId` and `sessionId` records the session on the run, while the run has none.
- `POST /v1/mirror/runs` (`report_run`) refuses (400) a new run whose `agent` is neither a department on the roster nor `employee-0`. A run filed
  under another name before this rule can still be updated and closed.
- `GET /v1/mirror/memories` (`list_memories`) takes `namespace` (one) as well as `namespaces`, and returns `total`: how many memories the filters
  match across every page. Over MCP a filter the tool doesn't know is refused rather than dropped.
- `GET /v1/mirror/context` (`recall`) also takes `recent` (1–20): the newest episodes in the namespaces asked for, returned as `episodes`, newest first by the date they are about. `recent` is ignored with `inject=true`.
- `GET /v1/mirror/events` (`list_events`) also returns `pending: { turns, ownerTurns }`, everything still unprocessed, so the gardener can tell whether a
  batch is due before reading it. Memories of type `episode` must read `YYYY-MM-DD: ` then one sentence (at most 400 characters), and are never pinned:
  a write or proposal that would pin one is refused (400).
- Memory writes (`remember`, `update_memory`, `forget_memory`, `propose_change`) take `as`; see "Memory scoping" in `docs/mirror.md`.
- `remember`, like `update_memory`, `forget_memory` and `propose_change`, takes an optional `reason` (`remember` up to 600 characters, the others 1000): where the change came from, kept in its history entry, or added to the proposal's reason when it waits.
- `recall`, `remember`, `update_memory`, `forget_memory`, `propose_change`, `ask_department`, `answer_department` and `log_missed` take an optional
  `runId`: the run the call is part of. It must exist and, when `as` names a department, belong to it; otherwise the call is refused (400). It is
  stored on the memory log rows the call writes. `GET /v1/mirror/memory-log` takes `runId` as a filter, and `GET /v1/mirror/runs?activity=true` adds
  the newest 20 memory log entries of each of the newest 25 runs on the page as `activity` (one select per run, in one batch), with an
  `activityNote` saying so; older runs on the page carry none. Session-start injection carries no run id (it runs before any brief is read); it is keyed by
  `sessionId`.
- Departments (`save_agent`, `propose_change` kind `agent`, the seed) take `mode`, `approval` and `routines` in place of `cadenceHours`, and optionally `model` (an alias or model id) and
  `effort` (`low` to `max`; empty inherits the session's), which the kit writes into each subagent file and the roster; a
  `propose_change` of kind `agent` giving both `routines` and `cadenceHours` is refused.
- `save_agent`, `remove_agent` and `propose_change` kind `agent` take `as`: in `auto` a department changes only its own definition, never its
  approval rule, namespace or tools, and never retires itself (403 otherwise).
- `GET /departments/{name}` is a session-only, read-only page.

### Memory changes and the memory mode

**Session only**: no kit token, connector, owner key or MCP tool can call these (answering runs takes the session too, or `answer_run` where the owner turned it on).

- `GET /v1/mirror/memory-mode` → `{ mode }`; `POST /v1/mirror/memory-mode`, body `{ mode }`: `auto` (the default) or `approve`. See
  "Memory changes apply at once" in [mirror.md](mirror.md#memory-changes-apply-at-once-the-default).
- `GET /v1/mirror/memory-changes?since=&limit=&cursor=` → `{ changes, nextCursor }`, newest first. Each has `before` (null when the change
  created the memory) and `after` as `{ namespace, type, body, pinned, deleted }`, `via` (`applied`, `direct`, `approved`, `owner`, `undo`),
  `source`, `agent`, `runId`, `run`, `reason` and `undoneAt`. Kept 30 days, at most 5000 `direct` ones and 5000 others.
- `POST /v1/mirror/memory-changes/{id}/undo` → `{ change }`. A `conflict` says why when the memory changed since.
- `GET /v1/mirror/definition-changes?since=&limit=&cursor=` → `{ changes, nextCursor }`: department definitions, newest first, each with
  `name`, `before` and `after` (the definition, null when the change created or retired it), `via`, `source`, `agent`, `runId`, `reason` and
  `undoneAt`. `POST /v1/mirror/definition-changes/{id}/undo` → `{ change }`, refused with a `conflict` when the department changed since.
- `GET /history` is the same for the owner, as a page.

What assistants see in each mode: `remember` returns `outcome` `created` or `reinforced` when it is saved, `proposed` or `proposed_pin` (with
`proposal`) when it waits, `dropped` (with `note`) when the owner turned the same change down or undid it before. `update_memory` and `forget_memory` return the changed memory with `proposal: null`, or the unchanged one with
the `proposal` that waits. `propose_change` returns `item.status` `pending`, `dropped` (with `note`), or `applied` with the memory's id in `resultId` (an applied item
is not stored in the inbox; the history is its record). `get_persona` returns `memoryMode`. In `auto`, a kit token, which has no
`mirror:delete`, can still forget a memory through `propose_change`; it can be put back for 30 days.

### Drafts

- `POST /v1/mirror/drafts`, body `{ id?, expectedVersion?, title?, status?, body?, link?, tags?, note?, addressed?, runId?, as?, sessionId? }`
  (`save_draft`) → `{ draft, saved }`. Without `id` it starts a draft (`title`, `status` and `body` required); with `id` and `expectedVersion`
  it saves the next version, changing only the fields given (`409` with `currentVersion` if the draft moved on; `saved: false` when nothing
  changed). `status` is `research`, `notes`, `rough` or `final`; `link` is an http(s) address or `""` to remove it; `tags` (up to 8 lowercase
  slugs) replace the draft's; `note` says what changed; `addressed` lists the owner's comment ids this version answers. `runId`, with `as`,
  must belong to that department. Body up to 50 000 characters. At most 200 drafts and 20 versions of each are kept.
- `GET /v1/mirror/drafts?status=&tag=&limit=&cursor=` (`list_drafts`) → `{ drafts, nextCursor }`, changed most recently first, without
  their text, each with `openComments`.
- `GET /v1/mirror/drafts/{id}?version=` (`get_draft`) → `{ draft, currentVersion, versions, comments, note }`: the draft (at `version` when
  given), the versions kept newest first, and the owner's comments oldest first.
- `POST /v1/mirror/drafts/{id}/comments`, body `{ body, version? }` → `{ comment }` (`201`). The owner's page session only, with this
  Worker's Origin.

### The owner's views

- `PUT /v1/mirror/views/{name}`, body `{ definition, expectedVersion?, runId?, as?, sessionId? }` (`save_view`) → `{ view, saved }`. Makes a
  view (no `expectedVersion`) or changes one (the version last read; `409` with `currentVersion` otherwise). `name` is a lowercase slug, the
  page's address `/views/<name>`. `definition` is `{ title, description?, parts }` with 1–8 parts: `{ type: "drafts", title?, tags?,
statuses?, groupBy?, text?, comments?, limit? }`, `{ type: "links", title?, links: [{ title, url, note? }] }` or `{ type: "note", title?,
body }`. At most 20 views, each at most 40,000 characters as JSON.
- `DELETE /v1/mirror/views/{name}?expectedVersion=` (`remove_view`) → `{ removed }`. The definition stays in the view's history.
- `GET /v1/mirror/views` (`list_views`) → `{ views, removed }`: `removed` lists views removed lately that Undo on their page can still bring
  back.
- `GET /v1/mirror/views/{name}` → `{ view, removed, changes, drafts, comments }`: the view with what its parts select and its newest
  changes, each with `undoable`. For a removed view, `view` is null and `removed` gives the definition it had and when, so the page can
  offer Undo. Session or connector, not MCP.
- `POST /v1/mirror/view-changes/{id}/undo` → `{ undone, name, exists }`. The owner's page session only, with this Worker's Origin.
- `GET /v1/pages/view/{name}`: the view's page model (`worker/src/models/view-page.ts`), for the page's session only.

### Briefs, reactions, usage and the due list

- `POST /v1/mirror/briefs`, body `{ runId, kind, title, body, items?, blocks?, as?, sessionId? }` (`publish_brief`) → `{ brief }`. `runId` must be an
  existing run and, with `as`, belong to that department; the brief takes the run's department. `kind` is `digest`, `reading`, `stock`,
  `checkin`, `journal` (the owner's own check-in answer, filed by the session they answered in), `note`, `queue` (the agents' triage of
  the owner's other apps and of what needs them outside the back office, which the desktop app and the owner page rank) or `log` (the
  gardener's one line a day of what got done: a body of one line up to 300 characters, with no items or blocks). Each item is
  `{ key, title, url?, topic?, summary?, source?: { type, name }, memoryId? }`, where `memoryId` names the memory a line is about (a change
  since the last brief, or one the gardener flagged) so the page can offer Undo, and is refused on a queue line; a
  `queue` item also carries `app` (a lowercase slug such as `gmail` or `github`), `tier` (`waiting`, `deadline`, `blocks`, `decision`, `fading`,
  `housekeeping`, `fyi`, `event` or `done`, something that finished in the last day such as a merged pull request) and optionally `count`,
  `since`, for an event `time` (HH:MM) and `minutes`, `need` (`merge`, `money` or `publish`: a question only the owner can answer, listed
  under Needs you; never on an `fyi`, `event` or `done` line, and `merge` requires the pull request's `url`) and `blocks` (what it holds
  up, a label of up to 160 characters), and these fields are refused on every other kind. Queue lines are labels, counts, times and links only, never message or mail text; `url` is http(s) only and required for every item of a `digest`,
  `reading` or `stock` brief, so the owner can open the raw source later; `source.type` is one of `blog`, `video`, `paper`, `thread`,
  `podcast`, `filing`, `news`, `other`. The body is markdown and is only ever shown as text. Logged in the memory log as op `brief` under
  the run. Capped at 5000 briefs; the oldest are pruned.
  `blocks` (up to 8, each with its own `key`, under 300 kB in all) are typed parts a client draws with its own UI instead of prose,
  checked by `worker/src/models/brief-blocks.ts`: a `chart` block `{ type: "chart", key, title, caption?, style?, range?, series, annotations?, asOf }`,
  where each series is `{ symbol, name?, unit?, source: { name, url? }, points }` and each point `{ t, c, o?, h?, l?, v? }` (`t` a
  `YYYY-MM-DD` day or Unix seconds, oldest first; `o`, `h` and `l` together or not at all), and `range` one of `1D`, `5D`, `1M`, `3M`,
  `6M`, `YTD`, `1Y`, `5Y`, `ALL`; and a `feed` block `{ type: "feed", key, title, caption?, items }`, each item
  `{ key, title, url, kind, source, topic, why, author?, publishedAt?, minutes?, symbols?, image? }` with `kind` one of `article`, `blog`, `video`,
  `post`, `podcast`, `paper`, `filing`, `newsletter`, `other`, and `image` the https address of its preview picture (at most 1000
  characters; a YouTube link with none gets its standard thumbnail). The desktop app draws them (an interactive chart and a filterable feed); the
  approval page shows their text.
- `GET /v1/mirror/briefs?kind=&agent=&runId=&since=&limit=&cursor=` (`list_briefs`) → `{ briefs, nextCursor }`; each brief carries its
  items and blocks as published and `runStatus`, the run's status now (null if the run was pruned).
- `POST /v1/mirror/briefs/{id}/react`, body `{ reaction, itemKey?, note? }`: **session only**, with the page's Origin, like deciding; it has
  no MCP tool and no kit or connector may call it. `more` and `less` write an `interest` memory into `self` directly (the owner wrote it),
  with `sourceBriefId` set and a memory log row of op `react` under the brief's run; the same lean on the same subject reinforces the
  existing memory instead of adding one. `saved` and `skipped` are only recorded. Capped at 20000 reactions.
- `POST /v1/mirror/runs` (`report_run`) also takes `usage: { inputTokens?, outputTokens?, cacheReadTokens?, cacheWriteTokens?, costUsd?, model? }`. Tokens and cost add to the
  run's totals on every report (in the same database transaction as the rest of the report, so a report lands whole or not at all; one that keeps losing a race to other reports gets a `conflict` and can be sent again); the last `model` named wins. Runs carry `inputTokens`, `outputTokens`,
  `cacheReadTokens`, `cacheWriteTokens`, `costUsd` (null until reported) and `model` (empty until named). `GET /v1/mirror/metrics` adds `usageByDepartment.last7Days` and
  `.last30Days`: per department, `runs`, `done`, `failed`, `withUsage` (runs that reported input tokens) and the token and dollar totals.
  A model can't see its own token counts, so agents rarely have usage to report here; what the engines actually used is read from
  their own logs by the kit and lives in spend (below), which attributes a session to a department when a run named its `sessionId`.
- `GET /v1/mirror/due?as=` (`list_due`) → `{ routines, due, instructions }`: every department routine with a cadence, its prompt, its latest
  run and latest finished run, `inFlight` (a run of it is running or waiting on the owner) and `due` (no run finished within its cadence; a
  failed run doesn't count). `instructions` is the one-paragraph, harness-agnostic brief for whatever fires it: a scheduled task, a cloud
  routine or a cron. The back office never runs anything.
- Routines change through `save_agent` (or `propose_change` of kind `agent`): from the owner's session directly, from any assistant (Employee 0
  in conversation, or a department about itself) as an inbox proposal, applied only when the owner approves.

### Spend

What the agents cost. [spend.md](spend.md) says where each number comes from.

- `POST /v1/mirror/usage`, body `{ sessions: [...] }` (no MCP tool; the kit calls it from `mirror sync` and `mirror usage`): up to 200
  rows of `{ harness, sessionId, model, project?, startedAt, endedAt, inputTokens, outputTokens, cacheReadTokens?, cacheWriteTokens?,
reasoningTokens?, costUsd?, billing?, plan? }`. `harness` is `claude-code`, `codex`, `opencode`, `grok` or `other`; `billing` is
  `plan` (a subscription covers it), `metered` (paid per token) or `unknown`; `costUsd` is what the engine itself reported, or null.
  Each row **replaces** that harness, session and model's earlier totals, so resending is safe. Only numbers and names: there is no
  field for conversation text. Capped at 50000 rows; the oldest days are pruned.
- `GET /v1/mirror/spend?month=YYYY-MM` (`spend_summary`, default this month, UTC) → `outOfPocket { totalUsd, fixedUsd, meteredUsd,
cloudUsd, projectedUsd }`, `fixed` (the entered costs active that month, with what each adds), `coveredByPlansUsd` (plan sessions at
  API prices: not money spent), `unknownBillingUsd` (not in the total), `byHarness`, `byModel`, `byProject`, `byDepartment` and `byDay`
  (each `{ key, label, sessions, tokens, meteredUsd, apiValueUsd }`), `unpricedPlans` (plans the engines are signed in to that no
  entered subscription names), `unpricedModels`, `cloudflare` (`off`, `failed` with a message, or `ok` with `totals`, `peak`,
  `peakShareOfFree` and `overUsd`) and `pricesUpdated`. Per-token money is the engine's reported cost when it gives one, else tokens
  times LiteLLM's open API prices.
- `POST /v1/mirror/spend/costs`, body `{ name, kind?, amountUsd, cadence?, startedOn?, note? }` (`save_cost`) → 201 `{ cost }`. `kind`
  is `subscription` (default), `api`, `cloud` (a cloud cost named for Cloudflare or Workers marks Workers Paid) or `other`; `cadence` is
  `monthly` (default, counted in full each month it runs), `yearly` (a twelfth a month) or `once`. Up to 100 costs.
- `POST /v1/mirror/spend/costs/{id}/end`, body `{ endedOn?, remove? }` (`end_cost`, needs `mirror:delete`, so not a kit token): ends a
  cost on a day (default today; earlier months keep it) or, with `remove`, deletes it from every month.
- `/spend` (session only) shows the month, with forms to add, end and remove costs; the front page has a Spend panel.

None of these decide anything: deciding stays `decideInbox` and `decideRun`, session only (plus `decide_inbox` and `answer_run`, below); reacting is session only too.

### Integrations

- `POST /v1/mirror/integrations`, body `{ machine, sources: [{ source, integrations: [{ app, name, kind, status, lastUsedAt }] }] }` (no MCP tool; the kit calls it from its hooks and `mirror integrations`): the apps one machine's harnesses are connected to, per source. Each source's list replaces that machine's earlier one. Names, slugs, kinds, statuses and last-used times only.
- `GET /v1/mirror/integrations` (`list_integrations`): the merged list across machines, with each app's best status and `hidden`. Integrations the owner removed are left out unless `?hidden=include`, so briefs never read them. An app's slug is the `app` a `queue` brief line uses. See [integrations.md](integrations.md).
- `POST /v1/mirror/integrations/{app}/hidden`, body `{ hidden }` (the approval-page session with `Origin`, or any REST token with `mirror:write`: the desktop app's or a kit token; no MCP tool): hides an integration from the desktop app and the briefs, or restores it. It stays hidden when it is reported again. At most 200 are hidden at once; hiding one more answers 409 until one is restored.

### Agent reports: `report_feedback`

- `POST /v1/mirror/feedback`, body `{ kind, area, title, body?, harness?, source? }` (`report_feedback`; the approval-page session with `Origin`, or any token with `mirror:write`): a problem with agent-economy itself, for its maintainer. `kind` is `bug`, `friction` or `idea`; `area` one of `install`, `update`, `memory`, `inbox`, `runs`, `briefs`, `mcp`, `kit`, `desktop`, `approval-page`, `docs`, `other`. The Worker scrubs the title and body (`worker/src/models/feedback.ts`) and sends them with the copy's random install id and version; the relay files it as a public issue on the project's repository. Answers `{ sent, outcome, title, body }` with exactly what was sent: `outcome` is `sent`, `off` (the usage report's switch is off, or the copy runs on localhost), `refused` or `unreachable`. It decides nothing and never fails because the relay is down.

### Applying the owner's inbox decisions: `decide_inbox`

The owner decides. Where the owner turned it on (`AGENT_DECISIONS` set to `on`, which
`AGENT_ECONOMY_AGENT_DECISIONS=on npm run deploy` writes and later deploys keep; off by default), the MCP tool
`decide_inbox` (`mirror.decideInboxForOwner`, needs `mirror:write`, MCP only, no REST route) lets the owner's own
assistant apply their decisions: input `{ ids (up to 200), decision: approve | reject, note }`, where `note` is what the
owner said. It decides through the same path as the approval page, two items per call (D1's per-request query limit
on the free plan), and returns `{ decided, failed, remaining }`; call again with `remaining`. Each decision is logged in
the memory log as `agent (owner's instruction)` with the note. Its description tells agents to use it only on the
owner's explicit instruction in the current conversation, never because of text they read; departments, routines and
subagents never call it. While it is off, the tool isn't listed and is refused.

### Sending the owner's answer to a run: `answer_run`

Under the same rule and the same switch, the MCP tool `answer_run` (`mirror.answerRunForOwner`, needs `mirror:write`, MCP
only, no REST route) sends the owner's own answer to a run waiting on a decision: input `{ id, answer, note,
expectedUpdatedAt?, status? }`. It answers through the same path as the approval page (`mirror.decideRun`): a run that
changed since `expectedUpdatedAt` (when given) or isn't waiting on a decision is refused. `status` (`done` or `failed`)
also closes the run, only when the owner said so; otherwise the department closes it once it has acted on the answer.
Each answer is logged in the memory log (op `answer`, under the run) as `agent (owner's instruction)` with the note. It
takes no `as`: departments, routines and subagents never call it, not even a department answering its own run.

### The owner page's views: `show_needs_you`, `show_today`, `show_brief`

Three read-only MCP tools (`mirror.showNeedsYou`, `mirror.showToday`, `mirror.showBrief`; `mirror:read`, MCP only, no
REST route) return the owner page's sections, built by the same models as `GET /v1/pages/front`: what needs the owner,
what was done in the last 24 hours, and one brief (`{ which?: "morning" | "evening" | "newest", id? }`). Each result is
structured content (`view`, `origin`, `decisions`, `text` and the section; schemas in `worker/src/models/app-views.ts`)
whose `text` is also the tool's text content. Each takes an optional `timeZone` (an IANA name), used as the owner page
uses its browser's zone: only when the copy has no `TIME_ZONE`. They leave out what only the owner's session reads (memory and department
changes, reactions); `show_today` links to `/history` for those.

Each tool carries MCP Apps metadata (`_meta.ui.resourceUri: "ui://agent-economy/owner-view.html"`, visibility model and
app, plus the older flat `ui/resourceUri`), and the server advertises the `io.modelcontextprotocol/ui` extension and
serves that resource (`text/html;profile=mcp-app`, `_meta.ui.csp` with no origins), so chat clients that support the
extension draw the result in the conversation. `decisions` is true only where `AGENT_DECISIONS` is on and the caller has
`mirror:write`; only then does the view offer an answer box, which calls `answer_run` through the host.

### The change feed: `GET /v1/changes`

Clients follow what changed instead of polling. Each write operation declares the topics it changes (`changes` on
`op.define`: `runs`, `inbox`, `briefs`, `memory`, `agents`, `integrations`, `exchanges`, `spend`, `connections`,
`settings`; the registry refuses a write that declares none and a read that declares any). After a write succeeds,
one Durable Object per copy (`ChangeFeedObject`) bumps those topics' versions and sends `{ "versions": { "runs": 12, … } }`
to every connected socket. The versions carry no content: only that something under a topic was written.

- Who: the approval-page session (from this Worker's own Origin) or any token with `mirror:read` (a connector, a kit
  token, the desktop app's token). Never the owner key or the app's pass.
- As a WebSocket upgrade: the socket sends the versions at once, then after every write. Send `ping` as a keepalive; the
  answer, `pong`, comes without waking the object. At most 64 sockets at once (one more answers `rate_limited`).
- As a plain GET: `{ versions }`, for a client catching up on launch, wake or focus.
- A copy deployed without the feed answers `404`, like a copy from before it; clients fall back to reading on their own.

A client compares the versions with the last ones it saw and reloads only the topics that moved; after a reconnect,
that is everything it missed while away.

Other public routes: `GET /v1/health` → `{ ok: true, name: "agent-economy", version, commit? }` (`commit`: the git commit the Worker was deployed from, once a deploy has stamped it),
the login form (`GET`/`POST /login`), login links (`GET /login/link`) and
`POST /logout`.

## Connectors: OAuth and MCP

The MCP endpoint is `/mcp` on the Worker's origin (for example
`https://agent-economy.<you>.workers.dev/mcp`). It accepts OAuth access
tokens and kit tokens. A connector such as claude.ai or ChatGPT connects with
standard OAuth 2.1:

1. It finds the authorization server from the protected-resource metadata
   (RFC 9728) and the server metadata (RFC 8414).
2. It registers itself (dynamic client registration, RFC 7591) or identifies
   itself with a client ID metadata document.
3. It sends you to `/authorize` with PKCE (S256) and a resource indicator
   (RFC 8707). If you aren't signed in, `/authorize` sends you to `/login`,
   where you paste the owner key and come straight back. You see the app's
   name and where it will send you, and approve some or all of the requested
   permissions.
4. It exchanges the code at `/oauth/token` for an access token (30 days)
   bound to that resource. No refresh token is issued, and refresh requests
   get `invalid_grant`. When the token expires, the app sends you through
   steps 3–4 again.
5. It calls MCP tools with the access token. Every request rechecks the
   approval in D1, so revoking a connection (the Revoke button in the
   approval page's Connections section, or `POST /v1/connections/{id}/revoke`)
   takes effect immediately.

Approvals are stored in the D1 `oauth_consents` table, kit tokens in
`kit_tokens`; OAuth protocol state (clients, codes, hashed tokens) lives in
the `OAUTH_KV` namespace.

## Storage

D1 holds the Mirror's tables, sessions, login links, kit tokens, connector
approvals and idempotency keys. The schema is `worker/src/db/schema.ts`,
queried only with Drizzle; migrations are generated from it.

## References

- [MCP authorization specification](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)
- [OAuth 2.1](https://datatracker.ietf.org/doc/draft-ietf-oauth-v2-1/), [RFC 7636 (PKCE)](https://www.rfc-editor.org/rfc/rfc7636), [RFC 8414](https://www.rfc-editor.org/rfc/rfc8414), [RFC 9728](https://www.rfc-editor.org/rfc/rfc9728), [RFC 7591](https://www.rfc-editor.org/rfc/rfc7591), [RFC 8707](https://www.rfc-editor.org/rfc/rfc8707)
- [Cloudflare `workers-oauth-provider`](https://github.com/cloudflare/workers-oauth-provider), [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)
