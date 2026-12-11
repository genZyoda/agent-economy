# The kit

The client side of agent-economy. It is installed once per machine, at user level, so every Claude Code, Codex and OpenCode session in every repository starts as **Employee 0** with your memory loaded, can hand work to your departments, and has each turn captured to your back office (the Worker that `npm run setup` deploys to your Cloudflare account).

It has no npm dependencies. It is TypeScript run by Node 22.13 or later with `--experimental-strip-types --no-warnings`. Both flags are harmless on Node versions that strip types by default, and `--no-warnings` keeps hooks quiet.

## Getting started

You don't run the kit yourself: setup does it.

```sh
git clone <this repository> && cd agent-economy
npm run setup                 # deploy your back office and connect this machine
npm run setup -- --join       # on another machine: connect it to the back office you already deployed
npm run setup -- --dry-run    # print the plan without changing anything
```

`npm run setup` walks you through nine steps. It prints what it is doing in plain words, and if a step fails it tells you which step failed and what to do next. Rerunning is always safe: it reuses what it already made and never overwrites what you changed.

1. Checks Node is 22.13 or newer and runs `npm install` if wrangler isn't installed yet.
2. Signs you in to Cloudflare with `npx wrangler login` if you aren't signed in already. A free account is enough. If your login has several accounts, it asks which one once and remembers it in `worker/wrangler.local.jsonc`; pass `--choose-account` to pick again.
3. Creates or reuses the D1 database `agent-economy` and the KV namespace `agent-economy-oauth`. It writes their ids into `worker/wrangler.local.jsonc`, which is git-ignored and generated from `worker/wrangler.jsonc`.
4. Applies the database migrations remotely and deploys the Worker, both with `--config worker/wrangler.local.jsonc`.
5. Generates your **owner key** and stores only its SHA-256 on the Worker, as the `OWNER_KEY_HASH` secret. On a rerun it keeps the key you already have. Pass `--reset-owner-key` to replace it. Everything the old key granted then stops working: the key itself, approval-page sessions, unused login links, every kit token and every connector approval. Setup reconnects this machine; rerun `npm run setup -- --join` on your other machines and reconnect your connectors.
6. Mints this machine's **kit token** with the owner key and saves it to `~/.agent-economy/config.json`, readable only by you. The token lasts a year. Minting a new token for the same machine revokes the old one.
7. Installs into the engines it finds on this machine. Pass `--engines claude,codex,opencode` to choose them yourself.
8. Seeds the starter persona and departments as approved, but only into a Mirror that has no persona or departments yet; you chose them by running setup. Once seeded, or once you have your own, seeding changes nothing: it never rewrites a department, brings back one you removed, re-pins a section you unpinned or adds starter text next to yours. If an earlier run stopped before seeding, a rerun asks for the owner key and seeds then.
9. Shows the owner key **once**, so you can save it in your password manager. It shows a new key only in a terminal: when its output goes anywhere else (an agent running setup for you, a log), it stops before making one and asks you to run `npm run setup` in your own terminal, so the key never lands in an agent's transcript. CI can pass `--print-key`. Then it opens your approval page in the browser, already signed in.

The owner key is never written to disk or to a log. The agents on your machine can read files, and a key on disk would let them approve their own proposals. Keep the key in your password manager. You need it to sign in to the approval page and to connect another machine.

`--join` needs neither wrangler nor npm. It asks for your back-office URL (or takes it from `--api URL`; it must be https unless it is localhost) and your owner key, mints a token for this machine and installs. A machine connected with `--join` has no deployment of its own: run `npm run deploy` on the machine you deployed from.

Setup runs on macOS, Linux and WSL; native Windows isn't supported yet. On a headless or SSH machine, set `CLOUDFLARE_API_TOKEN` to a Cloudflare API token instead of signing in with `wrangler login`. An existing D1 database `agent-economy` or KV namespace `agent-economy-oauth` on the account is reused, and an existing Worker named `agent-economy` is replaced.

## Commands

After install, the kit's command-line tool lives at `~/.agent-economy/kit/bin/mirror.ts`. From a clone, `kit/bin/mirror.ts` is the same tool.

```sh
node --experimental-strip-types --no-warnings ~/.agent-economy/kit/bin/mirror.ts status     # kit token, install state; tests the token against the back office
node --experimental-strip-types --no-warnings ~/.agent-economy/kit/bin/mirror.ts sync       # pull the persona + roster now (hooks also do this hourly)
node --experimental-strip-types --no-warnings ~/.agent-economy/kit/bin/mirror.ts usage      # send what each engine session used, read from its logs (sync also does this); --dry-run to look first
node --experimental-strip-types --no-warnings ~/.agent-economy/kit/bin/mirror.ts remember cto "Prefer small pull requests"
node --experimental-strip-types --no-warnings ~/.agent-economy/kit/bin/mirror.ts doctor     # check every step of getting started; changes nothing
node --experimental-strip-types --no-warnings ~/.agent-economy/kit/bin/mirror.ts export     # memory, departments and persona as markdown + JSON in ~/agent-economy-export-DATE
node --experimental-strip-types --no-warnings ~/.agent-economy/kit/bin/mirror.ts pending --min 20   # exit 0 when 20+ owner turns wait for the gardener, 2 when not
node --experimental-strip-types --no-warnings ~/.agent-economy/kit/bin/mirror.ts install --dry-run   # see what would change
node --experimental-strip-types --no-warnings ~/.agent-economy/kit/bin/mirror.ts uninstall  # remove exactly what install added
```

From a clone, `npm run doctor` and `npm run export` run the same two commands. `doctor` exits 1 when a check fails; see [docs/getting-started.md](../docs/getting-started.md) for what each line means. `export` reads through the kit API with this machine's token (`GET /v1/mirror/memories`, page by page, and `GET /v1/mirror/persona`), never the database; it leaves out memories in the trash, writes owner-only files, refuses a folder that isn't empty, reads until two passes agree (and writes nothing, exiting 1, when memory keeps changing because an agent is writing), and by default writes outside any clone so your memory can't end up in a Git working tree.

`status` tells you plainly when this machine has no kit token, when the token has expired, or when the back office has stopped accepting it. In each case it tells you what to run: `npm run setup -- --join` from your clone. Every command takes `--home DIR` to work on another home directory; the tests use this with throwaway homes.

## What install changes

`install` first copies the kit's runtime (`bin`, `hooks`, `lib`, `persona`, `routines`, `templates`, `package.json`) to `~/.agent-economy/kit`. It swaps each part into place, so a session starting mid-install still finds a complete kit. Every hook and plugin points at that copy, so **moving or deleting your clone breaks nothing**. Then install merges into each engine's files and never overwrites anything it doesn't own:

| Engine      | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | `~/.claude/settings.json`: one command hook each for SessionStart, UserPromptSubmit, Stop, SubagentStop and SessionEnd, tagged `--mirror-kit`. `~/.claude/CLAUDE.md`: the persona between `<!-- mirror:begin -->` and `<!-- mirror:end -->`. `~/.claude/agents/mirror-<name>.md`: one subagent per department, marked `<!-- mirror:managed -->`. `~/.claude.json`: the MCP server `mirror` (`<back office>/mcp`) with an `Authorization` header carrying the kit token; the file is made owner-only (0600). |
| Codex       | `~/.codex/hooks.json`: the same five hooks (SessionEnd asks for 3 s, the most Codex allows it). `~/.codex/AGENTS.md`: the marker block. `~/.codex/config.toml`: `[mcp_servers.mirror]` with its `url` and an `http_headers` Authorization header carrying the kit token, between `# mirror:begin` and `# mirror:end`; the file is made owner-only (0600). Codex skips hooks you haven't trusted, so run `/hooks` in Codex once and trust them.                                                              |
| OpenCode    | `~/.config/opencode/AGENTS.md`: the marker block. `~/.config/opencode/plugins/mirror.ts`: the plugin that loads memory at session start and captures turns (OpenCode loads TypeScript plugins natively; one file serves OpenCode 2 and 1). `~/.config/opencode/opencode.json`: the MCP server `mirror` with `type: "remote"`, its `url`, an Authorization header carrying the kit token and `oauth: false`; the file is made owner-only (0600).                                                             |

Install plans every change before writing anything:

- If a settings file isn't valid JSON, install refuses and writes nothing.
- It leaves alone any `mirror-<name>.md` it didn't write, and any MCP server named `mirror` that it didn't add. In Codex's `config.toml` that includes every TOML spelling (`[mcp_servers.mirror]`, `mirror = { … }` under `[mcp_servers]`, dotted keys such as `mcp_servers.mirror.url`); if you define one after install added its own, install removes its block so the server isn't defined twice.
- It doesn't edit `opencode.jsonc`; it tells you what to add by hand.

Uninstall removes our hooks, blocks, managed files and MCP entries, plus the runtime copy. It deletes a file only when install created it and nothing else is left in it. It keeps `~/.agent-economy/config.json` and any spooled events.

Every engine's MCP entry signs in with this machine's kit token, as an `Authorization: Bearer …` header, so no engine starts a sign-in:

- Claude Code: `headers` in `~/.claude.json`.
- Codex: [`http_headers`](https://developers.openai.com/codex/config-reference), "Static HTTP headers included with each MCP HTTP request", in `config.toml`.
- OpenCode: `headers`, "String HTTP headers sent to the endpoint", and `oauth: false`, since "OAuth is enabled for remote servers unless `oauth` is `false`" ([MCP servers](https://opencode.ai/docs/mcp-servers/)). OpenCode 2 nests servers under `mcp.servers` and still reads OpenCode 1's `mcp.<name>`, so install writes `mcp.mirror` unless the file already keeps its servers under `mcp.servers`.

Sessions run through the Agent SDK, such as T3 Code's, can't run an engine's `/mcp` sign-in, so without the header they would get the hooks and persona but none of the `mirror` tools. The token already sits in `~/.agent-economy/config.json` (owner-only), so this adds no new reach; install makes `~/.claude.json`, `~/.codex/config.toml` and `~/.config/opencode/opencode.json` owner-only (0600) as well, and says so when it changes one. It also removes the `mirror` entry from Claude Code's `~/.claude/mcp-needs-auth-cache.json` (keeping the others), where a sign-in that failed earlier is remembered. Running install, `mirror sync` or setup again (after `--join` or `--reset-owner-key`, say) writes the current token; uninstall removes the entries, header included, and leaves the files owner-only. A machine with no kit token yet gets entries without the header (and, for OpenCode, without `oauth: false`, so OpenCode can fall back to its OAuth sign-in).

Install merges into the `mirror` entry it wrote before rather than replacing it: it sets only `type`, `url` and the sign-in (the Authorization header, and OpenCode's `oauth`), so a `timeout` or another header you added stays. In Codex's block, lines you add below `http_headers` (`startup_timeout_sec = 30`, say) stay too.

Engines rewrite their own config files while they run (Claude Code rewrites `~/.claude.json` often, and the hourly background `mirror sync` installs while a session is open). So just before replacing a file, install reads it again; if it no longer holds what install planned from, install plans again from the new content and keeps both changes. A file that keeps changing is reported and left alone.

Everything an assistant writes through MCP that would shape later sessions waits in your inbox for your approval, unless you let memory changes apply at once (on your page, under "Memory history"; see [docs/mirror.md](../docs/mirror.md)). `mirror sync` renders the instructions to match the choice.

## Supported harnesses

| Harness     | Persona     | Memory at session start                      | Turns captured                                         | `mirror` tools, no sign-in | Departments    | How it was checked                                                                                                                                                            |
| ----------- | ----------- | -------------------------------------------- | ------------------------------------------------------ | -------------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | `CLAUDE.md` | SessionStart hook                            | Hooks                                                  | `headers`                  | Subagents      | `npm run test:system`: tools, hook and prompt capture verified signed out; the model steps use a Claude sign-in it finds itself (env, Keychain, or the signed-in Claude Code) |
| Codex       | `AGENTS.md` | SessionStart hook (after `/hooks`)           | Hooks (after `/hooks`)                                 | `http_headers`             | Inline         | Config read, hook and prompt capture verified signed out; the model steps need `CODEX_API_KEY` or `AE_TEST_CODEX_AUTH`                                                        |
| OpenCode 2  | `AGENTS.md` | Plugin: `context` session hook               | Plugin: `experimental.idle` hook, `session.idle` event | `headers`, `oauth: false`  | Inline         | All verified end to end with the free `opencode/big-pickle` model                                                                                                             |
| OpenCode 1  | `AGENTS.md` | Plugin: `experimental.chat.system.transform` | Plugin: `session.idle` event                           | Same                       | Inline         | All verified end to end with the free model                                                                                                                                   |
| T3 Code     | Same files  | Same hooks / plugin                          | Same                                                   | Same                       | Agent's choice | Inferred: T3 starts the same binaries with your user config (see the top-level README)                                                                                        |

## OpenCode plugin

`templates/opencode-plugin.ts` is installed as `~/.config/opencode/plugins/mirror.ts`, with its imports pointed at the installed kit and the Node that ran install filled in for the hourly `mirror sync`. Its only export is the default one (OpenCode 1 treats other exported functions as plugins too), an object that both plugin APIs accept:

- **OpenCode 2** calls `setup(ctx)` ([server plugins](https://opencode.ai/docs/build/plugins/server/)). The `context` session hook runs before every model call of the agent loop and may add to its `system` parts (the docs' example pushes `{ type: "text", text }`): the first call of a session fetches the session-start memory (the same `GET /v1/mirror/context` as the SessionStart hook, logged as that session's injection) and every call pushes it into `system`. The `experimental.idle` session hook "Runs when a Session finishes model work and has no pending input, just before it goes idle" (its type declaration in `@opencode/plugin` 2.4), so `opencode run` waits for the capture; the `session.idle` event (`data.sessionID`) is the fallback. Messages come from `ctx.session.context({ sessionID })`: `{ id, type: "user", text }` and `{ id, type: "assistant", content: [{ type: "text", text }] }`.
- **OpenCode 1** calls `server(input)`. `experimental.chat.system.transform` pushes the same memory onto `output.system`; the `event` hook's `session.idle` (`properties.sessionID`) captures through `client.session.messages`, whose messages are `{ info: { id, role }, parts }`.

Each session's start is recorded as a `session_start` event. A session the plugin sees for the first time posts only its latest exchange; later idles post only new messages. Nothing it does can throw into OpenCode.

## Hooks

`hooks/claude.ts` and `hooks/codex.ts` share `hooks/core.ts` (as does the OpenCode plugin, for memory at session start). Engines start them through `bin/hook.sh`, a few lines of `sh` that use the Node that ran install and fall back to `node` on your PATH when that one is gone (after an nvm or Homebrew upgrade). A hook never breaks or slows a session:

- A turn is capped at 1.2 s; session start, which fetches memory over the internet, at 4 s.
- Errors are swallowed and the exit code is always 0.
- Nothing is printed except the SessionStart context.

**Session start.** SessionStart loads `GET /v1/mirror/context?namespaces=global,self,repo:<repo>` (with the session id, the engine, how the session started, `as=employee-0` and `inject=true`, so the back office's memory log records the injection) and prints it as `hookSpecificOutput.additionalContext`. A resumed session this machine already printed memory into gets nothing again and makes no request, since its transcript still holds the first block; the hook notes such sessions in `~/.agent-economy/delivered-sessions` (0600) only after printing, so a start that timed out still gets memory on its next resume. With `AGENT_ECONOMY_TRAFFIC=eval` (or `test`) in the engine's environment, the session is tagged as eval or test traffic and counted apart from real use in `mirror_metrics`. It also starts `mirror sync` in the background, at most once an hour. The repo's name comes from its git remote, so clones and worktrees share one memory.

**Every turn.** Every turn goes to the spool in `~/.agent-economy/spool/` (owner-only) first, then to `POST /v1/mirror/events`. Each append is a new small file, so a turn captured while another session is flushing is never lost. The spool is flushed oldest first, under a lock, in batches of at most 20 events and 400 KB. Session start waits up to about four seconds for memory. Other turns spend at most half a second and leave the rest in the spool for later.

**Without a usable token.** If the kit token is missing or expired, the hooks do nothing, and `status` says why.

## Departments

Each department's definition in the back office has a `mode` (`spawned` or `inline`), an `approval` rule (`standard` or `strict`) and named `routines`. Install and `mirror sync` render them:

- The roster in each instructions block lists every department with its mode, approval, namespace and routines, followed by "Department jobs": the goal and the few invariants every job keeps, then ways to run one. The invariants: file the run (`report_run` with `running`, `agent`, `job` and a one-line summary) before the job starts and put its id in the brief; the department closes that same run and never opens a second one; mirror calls for the job pass the id as `runId`; writes stay within the department's scope; only the owner decides (a department never decides; the owner's own assistant may apply their inbox decisions with `decide_inbox` on their explicit instruction, where they turned it on); and once it has its run id, the department recalls its own namespace before any other work (nothing else loads it). How to run it is the agent's call: a subagent, its own thread (in T3 Code, for example) when the owner would want to watch, or inline. A thread link is optional, and a `report_run` with only the `id`, `agent` and `threadUrl` changes nothing else, even after the run is done. The block is the same for every engine: nothing in it depends on knowing the harness.
- Each spawned department gets `~/.claude/agents/mirror-<name>.md`: its prompt, then a "Standing setup" section the kit writes from its definition (mode, approval, routines, its run, the `as` to pass, and how to ask other departments). Inline departments get no subagent file: Employee 0 takes the role on.
- `mirror remember <namespace> <text…> --as <department>` writes as a department.

## Make the persona yours

`persona/employee-0.md`, `persona/agents/*.md` (cto, engineer, product, gtm, routine), `persona/personal/*.md` (planner, inbox, money, health-and-habits, reflection, learning) and `routines/*.md` are **starter templates**; `persona/optional/*.md` (writing, x) are templates setup doesn't seed, to add by proposing one. They contain nothing about anyone in particular. Setup seeds them into your back office, and from then on the back office is the source of truth (`GET /v1/mirror/persona`). The kit falls back to these files only until the first sync.

To change them, ask any session to propose a change: "From now on, the writing department should…". The proposal waits in your inbox; you approve or reject it on your approval page (the page decides, it doesn't edit), and once approved, every machine picks it up on its next sync.

## Routines that run themselves

A department routine with a cadence (the weekly review, say) runs on its own. Install registers one schedule with the operating system: a launchd agent on macOS (`~/Library/LaunchAgents/com.agent-economy.routines.plist`) or a systemd user timer on Linux (`agent-economy-routines.timer`). It runs `mirror routines run` every hour, at login, and once on wake for a check missed while the machine slept. That check asks the back office which routines are due (`mirror due` shows the same list) and starts no model when none is. For each one that is due, it files the run first, then starts one headless session in the first installed engine it finds on this machine (Claude Code, then Codex, then OpenCode), with a brief that carries the run id. The department recalls its memory, does the routine, publishes what you should read and closes that run. If the session ends without closing it, the check closes it as failed and tries again after 6 hours.

- `mirror routines` shows whether it's on, `mirror routines off` removes the schedule and `mirror routines on` puts it back. `mirror routines on --engine codex` picks the engine.
- `mirror routines run --only routine/weekly-review` runs one routine now, due or not.
- Each session's output is kept in `~/.agent-economy/routines/<run id>.log`.
- A headless Claude Code session may use the back office's tools and subagents without asking, and nothing else. To let a routine use another tool (a CLI it needs, for example), add it to `allowedTools` in `~/.agent-economy/routines.json`, in Claude Code's permission-rule syntax.
- Running on more than one machine works: a routine with a run in flight isn't started again, and each machine waits a random few minutes before its hourly check so they rarely ask at the same moment. Two machines can still, rarely, start the same routine at once; to rule it out, turn routines off on all but one (`mirror routines off`).
- A headless Codex session keeps Codex's default sandbox. A headless OpenCode session uses OpenCode's own permission settings, which may let it run commands and edit files without asking: set `engine` to another engine, or tighten OpenCode's permissions, if that matters to you.
- Windows has no schedule yet: run `mirror routines run` from Task Scheduler.

The other routines (morning brief, evening check-in, gardener) are prompts to schedule in your harness, for example as Claude Code scheduled tasks. Install copies them to `~/.agent-economy/kit/routines/`, so a schedule can read them from there; `docs/gardener.md` shows how to schedule the gardener in each harness, and `mirror pending --min N` lets a schedule skip the run until a batch is due.

The approval rule is built in. Only you, on the approval page:

- Decide inbox items and answer runs.
- Undo changes and choose how memory is saved.

By default, pinned memories, persona sections and department definitions change at once and land in a history where you can undo any of them; a change you turned down or undid before is dropped. You can choose to approve each change first instead, and only your page session can change that choice.

## Tests

```sh
node --experimental-strip-types --no-warnings --test kit/test/*.test.ts
```

The tests run against a fake back office on `node:http`, use a fake command runner in place of wrangler and npm, and use throwaway home and repository directories. Nothing touches your real `~/.claude`, `~/.codex`, `~/.config/opencode` or `~/.agent-economy`. The tests cover:

- Install, merge and uninstall, including hooks that survive the clone being deleted.
- Hook timing and spooling.
- The OpenCode plugin, in both API shapes: memory into the system prompt once per session, capture on idle without duplicates, and never throwing.
- Merging into the `mirror` entries, OpenCode 2's `mcp.servers`, and re-planning when an engine writes its config mid-install.
- Rendering departments: mode, approval, routines, inline departments without subagent files, and the session-start query the memory log needs.
- Setup's plan, idempotency, failure messages and account choice.
- Join mode.
- The owner key never reaching disk, a command or the output, apart from the one display. The test spies on every fs write and on the terminal.

## Updates

At session start the kit adds one line when a newer release of agent-economy is out. The check behind it runs at most once a day, in the background, against GitHub's releases only, so a session never waits for it; it finds nothing while the repository is private. `mirror updates` shows what it last found, `mirror updates check` checks now, and `mirror updates off` (or `AGENT_ECONOMY_NO_UPDATE_CHECK=1`) turns it and the notice off. Updating itself is `npm run update` in your clone (see [docs/updating.md](../docs/updating.md)).
