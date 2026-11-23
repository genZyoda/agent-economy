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
node --experimental-strip-types --no-warnings ~/.agent-economy/kit/bin/mirror.ts remember cto "Prefer small pull requests"
node --experimental-strip-types --no-warnings ~/.agent-economy/kit/bin/mirror.ts install --dry-run   # see what would change
node --experimental-strip-types --no-warnings ~/.agent-economy/kit/bin/mirror.ts uninstall  # remove exactly what install added
```

`status` tells you plainly when this machine has no kit token, when the token has expired, or when the back office has stopped accepting it. In each case it tells you what to run: `npm run setup -- --join` from your clone. Every command takes `--home DIR` to work on another home directory; the tests use this with throwaway homes.

## What install changes

`install` first copies the kit's runtime (`bin`, `hooks`, `lib`, `persona`, `templates`, `package.json`) to `~/.agent-economy/kit`. It swaps each part into place, so a session starting mid-install still finds a complete kit. Every hook and plugin points at that copy, so **moving or deleting your clone breaks nothing**. Then install merges into each engine's files and never overwrites anything it doesn't own:

| Engine      | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | `~/.claude/settings.json`: one command hook each for SessionStart, UserPromptSubmit, Stop, SubagentStop and SessionEnd, tagged `--mirror-kit`. `~/.claude/CLAUDE.md`: the persona between `<!-- mirror:begin -->` and `<!-- mirror:end -->`. `~/.claude/agents/mirror-<name>.md`: one subagent per department, marked `<!-- mirror:managed -->`. `~/.claude.json`: the MCP server `mirror` (`<back office>/mcp`) with an `Authorization` header carrying the kit token; the file is made owner-only (0600). |
| Codex       | `~/.codex/hooks.json`: the same five hooks. `~/.codex/AGENTS.md`: the marker block. `~/.codex/config.toml`: `[mcp_servers.mirror]` with its `url` and an `http_headers` Authorization header carrying the kit token, between `# mirror:begin` and `# mirror:end`. Codex skips untrusted hooks, so run `/hooks` in Codex once to trust them.                                                                                                                                                                 |
| OpenCode    | **Experimental**: the capture plugin hasn't been verified against a live OpenCode. `~/.config/opencode/AGENTS.md`: the marker block. `~/.config/opencode/plugins/mirror.ts`: posts new messages when a session goes idle. OpenCode loads TypeScript plugins natively. `~/.config/opencode/opencode.json`: the MCP server `mirror`.                                                                                                                                                                          |

Install plans every change before writing anything:

- If a settings file isn't valid JSON, install refuses and writes nothing.
- It leaves alone any `mirror-<name>.md` it didn't write, and any MCP server named `mirror` that it didn't add. In Codex's `config.toml` that includes every TOML spelling (`[mcp_servers.mirror]`, `mirror = { … }` under `[mcp_servers]`, dotted keys such as `mcp_servers.mirror.url`); if you define one after install added its own, install removes its block so the server isn't defined twice.
- It doesn't edit `opencode.jsonc`; it tells you what to add by hand.

Uninstall removes our hooks, blocks, managed files and MCP entries, plus the runtime copy. It deletes a file only when install created it and nothing else is left in it. It keeps `~/.agent-economy/config.json` and any spooled events.

The Claude Code and Codex MCP entries sign in with this machine's kit token, as a `Authorization: Bearer …` header (`headers` in `~/.claude.json`, Codex's documented [`http_headers`](https://developers.openai.com/codex/config-reference) in `config.toml`). Sessions run through the Agent SDK, such as T3 Code's, can't run an engine's `/mcp` sign-in, so without the header they get the hooks and persona but none of the `mirror` tools. The token already sits in `~/.agent-economy/config.json` (owner-only), so this adds no new reach; install makes `~/.claude.json` and `~/.codex/config.toml` owner-only (0600) as well, and says so when it changes one. It also removes the `mirror` entry from Claude Code's `~/.claude/mcp-needs-auth-cache.json` (keeping the others), where a sign-in that failed earlier is remembered. Running install, `mirror sync` or setup again (after `--join` or `--reset-owner-key`, say) writes the current token; uninstall removes the entries, header included, and leaves the files owner-only. A machine with no kit token yet gets entries without the header.

OpenCode's entry carries no token: the first time OpenCode uses the `mirror` server, it signs in through the back office's OAuth page, where you paste your owner key. Everything an assistant writes through MCP that would shape later sessions waits in your inbox for your approval.

## Hooks

`hooks/claude.ts` and `hooks/codex.ts` share `hooks/core.ts`. Engines start them through `bin/hook.sh`, a few lines of `sh` that use the Node that ran install and fall back to `node` on your PATH when that one is gone (after an nvm or Homebrew upgrade). A hook never breaks or slows a session:

- A turn is capped at 1.2 s; session start, which fetches memory over the internet, at 4 s.
- Errors are swallowed and the exit code is always 0.
- Nothing is printed except the SessionStart context.

**Session start.** SessionStart loads `GET /v1/mirror/context?namespaces=global,self,repo:<repo>` (with the session id, `as=employee-0` and `inject=true`, so the back office's memory log records the injection) and prints it as `hookSpecificOutput.additionalContext`. It also starts `mirror sync` in the background, at most once an hour. The repo's name comes from its git remote, so clones and worktrees share one memory.

**Every turn.** Every turn goes to the spool in `~/.agent-economy/spool/` (owner-only) first, then to `POST /v1/mirror/events`. Each append is a new small file, so a turn captured while another session is flushing is never lost. The spool is flushed oldest first, under a lock, in batches of at most 20 events and 400 KB. Session start waits up to about four seconds for memory. Other turns spend at most half a second and leave the rest in the spool for later.

**Without a usable token.** If the kit token is missing or expired, the hooks do nothing, and `status` says why.

## Departments

Each department's definition in the back office has a `mode` (`spawned` or `inline`), an `approval` rule (`standard` or `strict`) and named `routines`. Install and `mirror sync` render them:

- The roster in each instructions block lists every department with its mode, approval, namespace and routines, followed by "Starting a department job" and "How departments work". A job is filed before it starts: `report_run` with `running`, `agent`, `job` and a one-line summary returns the run id; the job then starts (in T3 Code with T3's delegation tool, `delegate_task`, titled `<Department> · <job> · run <first 8 characters of the run id>`; elsewhere as a subagent) with the run id in its brief; in T3 Code a second `report_run` with the same `id` files the thread's link as `threadUrl`. A department given a run id updates that run and never opens a second one. The rules also cover inline roles, memory scope through `as`, and `ask_department` / `answer_department`.
- Each spawned department gets `~/.claude/agents/mirror-<name>.md`: its prompt, then a "Standing setup" section the kit writes from its definition (mode, approval, routines, the `as` to pass, how to report and ask). Inline departments get no subagent file: Employee 0 takes the role on.
- `mirror remember <namespace> <text…> --as <department>` writes as a department.

## Make the persona yours

`persona/employee-0.md`, `persona/agents/*.md` (x, gtm, cto, product, sales, writing, routine) and `routines/*.md` are **starter templates**. They contain nothing about anyone in particular. Setup seeds them into your back office, and from then on the back office is the source of truth (`GET /v1/mirror/persona`). The kit falls back to these files only until the first sync.

To change them, ask any session to propose a change: "From now on, the writing department should…". The proposal waits in your inbox; you approve or reject it on your approval page (the page decides, it doesn't edit), and once approved, every machine picks it up on its next sync.

The routines (morning brief, evening check-in, gardener) are prompts to schedule in your harness, for example as Claude Code scheduled tasks.

The approval rule is built in. Only you approve the following, on the approval page:

- Inbox items and answers to runs.
- Pinned memories, persona sections and department definitions.

Assistants can only propose these changes.

## Tests

```sh
node --experimental-strip-types --no-warnings --test kit/test/*.test.ts
```

The tests run against a fake back office on `node:http`, use a fake command runner in place of wrangler and npm, and use throwaway home and repository directories. Nothing touches your real `~/.claude`, `~/.codex`, `~/.config/opencode` or `~/.agent-economy`. The tests cover:

- Install, merge and uninstall, including hooks that survive the clone being deleted.
- Hook timing and spooling.
- The OpenCode plugin.
- Rendering departments: mode, approval, routines, inline departments without subagent files, and the session-start query the memory log needs.
- Setup's plan, idempotency, failure messages and account choice.
- Join mode.
- The owner key never reaching disk, a command or the output, apart from the one display. The test spies on every fs write and on the terminal.
