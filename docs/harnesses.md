# Supported harnesses

`npm run setup` installs into every harness it finds. What each one gets, and
how it was checked (`npm run test:system`, which connects a throwaway home
through setup and runs one real non-interactive session per harness with only
what setup installed):

| Harness           | Persona (Employee 0)                                              | Memory at session start                                                                    | Turns captured                                                    | The `mirror` tools, no sign-in                                                                            | Departments                                              |
| ----------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Claude Code (2.1) | `~/.claude/CLAUDE.md`. Model reply: needs sign-in¹                | SessionStart hook. **Verified** (logged for the `claude -p` session)                       | Hooks. Prompt **verified**; reply needs sign-in¹                  | `headers` in `~/.claude.json`. **Verified** (connected, tools in the session)                             | Subagents `mirror-<name>`; department job needs sign-in¹ |
| Codex (0.166)     | `~/.codex/AGENTS.md`. Model reply: needs sign-in¹                 | SessionStart hook, after `/hooks`². **Verified** (logged for the `codex exec` session)     | Hooks, after `/hooks`². Prompt **verified**; reply needs sign-in¹ | `http_headers` in `config.toml`. **Verified** (`codex mcp list`: bearer token); model call needs sign-in¹ | Inline: Employee 0 works as the department               |
| OpenCode 2 (2.4)  | `~/.config/opencode/AGENTS.md`. **Verified** (model names itself) | Plugin, `context` hook. **Verified** (logged, model repeats a word only that memory holds) | Plugin, `experimental.idle` hook. **Verified** (prompt and reply) | `headers` + `oauth: false`. **Verified** (model called `list_agents`)                                     | Inline                                                   |
| OpenCode 1 (1.19) | Same file. **Verified**                                           | Plugin, `experimental.chat.system.transform`. **Verified**                                 | Plugin, `session.idle` event. **Verified**                        | Same entry. **Verified**                                                                                  | Inline                                                   |
| T3 Code           | Inferred: same files                                              | Inferred: same hooks / plugin                                                              | Inferred                                                          | Inferred: same entries                                                                                    | Agent's choice: a subagent, inline, or a T3 thread       |

¹ The throwaway home is signed out. Claude Code's model steps run with
`CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` set, the opt-in Keychain item
`agent-economy-system-test`, or else the Claude Code already signed in on that
machine (its current access token, for that run only); Codex's with
`CODEX_API_KEY` or `AE_TEST_CODEX_AUTH` set. Without one, the test
reports these as NOT RUN and exits 2. OpenCode's steps run on OpenCode's free
`opencode/big-pickle` model, which needs no key. The versions are the ones
last checked; see [AGENTS.md](../AGENTS.md) for how to run it.

² **Codex needs one step from you.** Codex runs only hooks you have trusted:
open Codex once and run `/hooks`, then trust the five agent-economy hooks.
Until then Codex starts without your memory and captures nothing (the
`mirror` tools work already). Codex asks again if an update changes the hooks.
Setup says so when it installs into Codex.

**T3 Code needs no install of its own.** T3 Code runs Claude Code, Codex and
OpenCode as its providers by starting their own binaries with your normal
user configuration (observed with T3 Code (Beta): a T3 Claude session is the same `claude`
binary in stream-json mode, with no `--setting-sources` or `--mcp-config` of
T3's, and its Codex provider is that CLI's `codex app-server`). So a T3 thread
loads the same `CLAUDE.md` / `AGENTS.md`, hooks, OpenCode plugin and `mirror`
entry as the harness on its own, and the header means the Agent SDK's missing
`/mcp` sign-in doesn't matter. What was verified is each harness on its own
(above) and how T3 launches Claude Code and Codex; that a T3 thread then gets
the same memory, capture and tools is inferred from that, not tested end to
end. The kit's rules don't depend on the harness: Employee 0 may run a
department job in T3 as its own thread when the owner would want to watch it,
or as a subagent, under the same run invariants.
