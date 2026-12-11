# agent-economy

One shared memory, approval inbox and run queue for all your coding agents:
Claude Code, Codex and OpenCode (and T3 Code, which runs them). It is
self-hosted for free on your own Cloudflare account. Open source, MIT.

## Why I built it

I work across Claude Code and T3 Code all day, and every new session started
from zero. I'd correct an agent, and the next session, or the same session in
another harness, made the same mistake. Teaching the same thing over and over
across tools was the part of the work I wanted gone.

So I built one place that every session reads from and writes to. It runs on
my own Cloudflare account, it doesn't call a model itself, and I decide what
it keeps. I built it first for developers like me who live in T3 Code and
Claude Code, and I'm sharing it because it might help you too.

## What you get

- **Sessions start with what you've taught them**, in every harness.
- **Corrections are remembered.** Say it once; every later session knows.
- **One page to approve or undo.** Every change lands in a history you can
  undo with one press.
- **You see what agents did and what it costs**: a queue of runs, a memory
  log and a spend page.

## Architecture

```mermaid
flowchart LR
  you(["You"])
  subgraph machine["Your machine"]
    agents["Claude Code · Codex · OpenCode<br/>+ kit hooks"]
    app["Life Journey<br/>(optional macOS app)"]
  end
  subgraph cf["Your Cloudflare account"]
    worker["Back office (Worker)<br/>memory · inbox · runs"]
    page["Owner page<br/>approve · undo"]
  end
  chat["claude.ai · ChatGPT"]

  agents <-->|"hooks + MCP"| worker
  chat <-->|"MCP over OAuth"| worker
  you --> page
  app -.-> page
  page --> worker
```

The back office never calls a model. All thinking happens in the agents you
already pay for.

## Install

Paste this into Claude Code, Codex or OpenCode:

```text
Install agent-economy from github.com/genZyoda/agent-economy (follow its INSTALL.md)
```

Your agent does the rest. It stops only when it needs you: to sign in to
Cloudflare, and to save your owner key (shown in your browser, never to the
agent). Or do it by hand, in your own terminal:

```sh
git clone https://github.com/genZyoda/agent-economy.git && cd agent-economy
npm run setup
```

You need macOS, Linux or WSL, Node 22.13+ and a free Cloudflare account.
Setup details and a check after every step:
[docs/getting-started.md](docs/getting-started.md).

### Day to day

1. **Use your agents as usual.** Each session starts with your memory loaded.
2. **Correct them once.** "From now on, keep pull requests small." It's saved.
3. **Check your page now and then.** See what needs you, what got done, and
   undo anything you don't want kept.

That's it. `npm run doctor` checks the install, and `npm run export` takes
all your memory with you as markdown.

## With or without the app

**Everything works without the desktop app.** Your agents in a terminal plus
your owner page in any browser are the full system: memory, approvals, undo,
runs, briefs and spend.

**Life Journey**, the optional macOS app, opens the same owner page and adds
what a web page can't: a menu-bar count of what needs you, a card when a new
brief lands, a floating companion that shows agents' replies, one-click
Approve, Deny and answers, pull request merges you confirm in a dialog, and
sessions with your agents (through T3 Code) started from the app. Setup offers to install it. See [desktop/README.md](desktop/README.md).

## How it works

- **A persona and departments.** The kit installs Employee 0, your chief of
  staff, plus departments (CTO, product, and so on) with their own memory and
  runs.
- **Hooks do the remembering.** Session start loads your pinned memory; each
  turn is captured, and a gardener routine turns what you said into memory.
- **Changes apply with a history.** Memory, persona and department changes
  apply at once and land in a history where you undo them. You can switch to
  approving each one first.
- **Runs queue up.** Every agent job is a run you can follow; questions for
  you wait on your page.
- **Only you hold the owner key.** It's the one way to sign in to your page.
  It is never written to disk, so no agent can approve its own proposal.

More: [docs/mirror.md](docs/mirror.md).

## Supported harnesses

| Harness     | Memory at start | Turns captured | `mirror` tools | Departments          |
| ----------- | --------------- | -------------- | -------------- | -------------------- |
| Claude Code | Yes             | Yes            | Yes            | Subagents            |
| Codex       | Yes             | Yes            | Yes            | Inline               |
| OpenCode    | Yes             | Yes            | Yes            | Inline               |
| T3 Code     | Yes             | Yes            | Yes            | Threads or subagents |

T3 Code runs the harnesses above, so it needs nothing of its own. Codex needs
one step from you: open it once, run `/hooks` and trust the agent-economy
hooks. How each was tested: [docs/harnesses.md](docs/harnesses.md).

## Optional extras

- **Desktop app (macOS):** [desktop/README.md](desktop/README.md).
- **claude.ai and ChatGPT** as connectors, with your page drawn in the chat
  (MCP Apps): [docs/connectors.md](docs/connectors.md).
- **Deploy on merge** from your own fork:
  [docs/updating.md](docs/updating.md#deploy-on-merge-optional).
- **Error reports** from Sentry become agent runs:
  [docs/alerts.md](docs/alerts.md#error-reports-optional).
- **Outage alerts** that work even when the database is down:
  [docs/alerts.md](docs/alerts.md#outage-alerts-optional).
- **Let your assistant apply your decisions** (`decide_inbox` and
  `answer_run`, off by default):
  [docs/mirror.md](docs/mirror.md#letting-your-assistant-apply-your-decisions-optional).

## Privacy

The code is public. Your data isn't: memories, runs and captured turns live in
your own Cloudflare account, and your owner key stays in your password
manager. Anonymous usage counts and scrubbed agent reports about problems with
agent-economy itself are on by default;
[docs/privacy.md](docs/privacy.md) lists every field and how to turn them off.

## Docs

- [docs/getting-started.md](docs/getting-started.md): setup, step by step, with checks
- [docs/mirror.md](docs/mirror.md): departments, memory, the approval rule, the memory log
- [docs/harnesses.md](docs/harnesses.md): what each harness gets and how it was tested
- [docs/connectors.md](docs/connectors.md): claude.ai, ChatGPT and MCP Apps
- [docs/api.md](docs/api.md): credentials, endpoints, OAuth
- [docs/updating.md](docs/updating.md): updates, deploys and deploy on merge
- [docs/alerts.md](docs/alerts.md): error reports and outage alerts
- [docs/privacy.md](docs/privacy.md): what's yours and what leaves
- [docs/spend.md](docs/spend.md), [docs/integrations.md](docs/integrations.md),
  [docs/gardener.md](docs/gardener.md), [docs/keep-or-cut.md](docs/keep-or-cut.md),
  [docs/design.md](docs/design.md)
- [kit/README.md](kit/README.md) (what gets installed where),
  [ROADMAP.md](ROADMAP.md), [CHANGELOG.md](CHANGELOG.md)

## Updating

Run `npm run update` in your clone. It shows what's new and asks before
changing anything. Details: [docs/updating.md](docs/updating.md).

## Developing

```sh
npm install
cp worker/.dev.vars.example worker/.dev.vars   # then set OWNER_KEY_HASH (instructions inside)
npm run dev                                    # local back office at http://127.0.0.1:8787
npm run check                                  # everything CI runs
npm run hooks:install                          # once per clone: quick checks before each push
```

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) first (it
applies to people as much as to agents). Report security issues privately as
[SECURITY.md](SECURITY.md) describes.

## Credits

The presentation of this repository (getting started with a check after every
step, a doctor command, an export so you're never locked in) was inspired by
[waku-agent](https://github.com/ShenSeanChen/waku-agent) by Shen Sean Chen
(MIT).

## License

[MIT](LICENSE)
