# Getting started, with a check after every step

The [README](../README.md#quickstart) has the short version. This page walks
the same path one step at a time, and after each step says how to see that it
worked, so a problem shows up where it happened instead of three steps later.

One command checks everything at once and changes nothing:

```sh
npm run doctor
```

It checks Node, the kit token file and its permissions, whether your back
office answers, whether it accepts this machine's token, and whether each
engine's hooks and `mirror` MCP entry are what install would write. Every
line that isn't `ok` comes with what to run. Fix the first `FAIL` and run it
again: later failures usually follow from the first. After install the same
check is `node --experimental-strip-types --no-warnings ~/.agent-economy/kit/bin/mirror.ts doctor`,
which works without the clone.

## 1. Node and the clone

```sh
node --version                    # v22.13.0 or later
git clone https://github.com/genZyoda/agent-economy.git && cd agent-economy
```

**Check:** `node --version` prints 22.13 or later. macOS, Linux and WSL are
supported; on Windows, use WSL.

## 2. A Cloudflare account

Sign up at [dash.cloudflare.com](https://dash.cloudflare.com/sign-up). The
free plan is enough for one person's agents and asks for no card.

**Check:** you can sign in to the Cloudflare dashboard.

## 3. Setup

```sh
npm run setup
```

Setup signs you in to Cloudflare in the browser, creates a D1 database and a
KV namespace, deploys the back office to your `workers.dev` address, mints a
kit token for this machine and installs into the engines it finds. At the end
it shows your **owner key** once: put it in your password manager.

**Check:** setup ends by opening your approval page, already signed in. Then:

```sh
npm run doctor
```

Everything down to `Kit installed` should be `ok`. If `Back office` fails,
the deploy didn't finish: run `npm run setup` again (it reuses what it made).

## 4. Your engines

Setup installed into each of Claude Code, Codex and OpenCode it found.

**Check:** `npm run doctor` shows `ok` for each engine's files. Then start a
session in any of them and ask it what it remembers about you: the starter
persona answers as Employee 0, and it can call the `mirror` tools (try "list
my departments").

**Codex only:** Codex runs only hooks you trust. Open Codex once, run
`/hooks` and trust the five agent-economy hooks. The doctor reminds you,
since it can't see that from outside Codex.

## 5. Teach it something

In a session, give a correction or a preference ("from now on, prefer small
pull requests"). The agent saves it with `remember`.

**Check:** open your approval page. By default, a rule or preference meant for
every session waits in the inbox; approve it, and the next session starts with it.
The memory log on the same page shows the write.

## 6. Another machine (optional)

```sh
git clone https://github.com/genZyoda/agent-economy.git && cd agent-economy
npm run setup -- --join
```

It asks for your back-office address and your owner key, mints a token for
that machine and installs.

**Check:** `npm run doctor` on that machine.

## 7. Take your memory with you

```sh
npm run export
```

This writes your memories (one markdown file per namespace), your departments,
your persona and one `mirror.json` with everything to
`~/agent-economy-export-<date>`, readable only by you. Pass `-- --out DIR` to
choose the folder. It reads through the same API the kit uses, so it works
from any connected machine. If an agent is writing to memory while it reads,
it writes nothing and asks you to try again when your agents are idle.

**Check:** open `README.md` in that folder. Keep the folder private: it is
your memory.

## When something is wrong

| Doctor says                                                | What to do                                                                             |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `Kit token file ... is missing`                            | `npm run setup` (or `npm run setup -- --join` on another machine)                      |
| `Kit token file ... readable by others`                    | Run the `chmod` it prints                                                              |
| `Kit token ... expired`                                    | `npm run setup -- --join`                                                              |
| `Back office ... unreachable`                              | Check your connection; on the machine you deployed from, `npm run deploy`              |
| `Token accepted ... refused`                               | A newer token or a new owner key replaced it: `npm run setup -- --join`                |
| `<Engine> files ... would change`                          | Something rewrote the hooks or the MCP entry: `npm run setup -- --join` puts them back |
| `instructions or department files are older than this kit` | Fine to ignore for a while; `npm run setup -- --join` refreshes them                   |
