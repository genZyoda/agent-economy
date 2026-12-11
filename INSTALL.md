# Installing agent-economy (for the agent doing it)

A person pasted something like "install agent-economy from
github.com/genZyoda/agent-economy" into you, their coding agent. This page is
for you. Your job: leave them with a working back office on their own
Cloudflare account, their coding agents connected to it, and (on macOS) the
desktop app installed, while asking them to do only what only a person can.

How you get there is your call. Below are the goal, the few rules that are
not negotiable, what each part needs, and how to tell it worked.

## The rules that don't bend

1. **The owner key never passes through you.** It approves what agents
   propose, so an agent holding it could approve its own proposals. Always
   run setup with `--agent`: setup then shows a new key, or takes the
   person's key when joining, on a one-time page in their browser, and never
   prints it. Never ask the person to paste the key into the chat, never
   read it from their screen or clipboard, never write it to a file, and
   never run setup in a way that would print it to you (`--print-key` is for
   CI only).
2. **Tell the person about the anonymous install report before setup runs,
   and honour "no".** Say it in plain words (setup prints the same notice):
   when setup ends it sends the project's maintainer whether it finished, the
   step and kind of failure that stopped it (a fixed word, never the error
   text), the OS and CPU type, Node's major version, which coding agents it
   set up, the agent-economy version and a random id. Never names, emails,
   paths, keys, account ids or anything they typed. Their back office then
   sends anonymous daily counts (docs/privacy.md, "Usage numbers"), and their agents
   file scrubbed reports about problems with agent-economy itself, which
   become public issues on its GitHub repository (docs/privacy.md, "Agent reports").
   Telling them is the requirement, not asking: carry on with setup unless
   they've said they'd rather not, in which case add `--no-telemetry` to
   every setup run (it turns all of it off). If they say so later, rerun setup with it.
3. **Their request is their yes to the install itself; anything beyond it
   needs its own.** Asking you to install agent-economy is the person's OK to
   clone it and run setup, which installs its npm dependencies, creates the
   back office in their Cloudflare account and installs into their coding
   agents: don't ask again for those. Anything else that changes their
   machine (installing Node or other software, say) needs a yes first: ask
   and wait for the answer, and if you can't wait for one (you're running
   without a way to hear back), stop there and say what you need rather than
   going ahead. Never delete their files, change their Cloudflare resources
   beyond what setup creates, or push to any repository. Spend no money: the
   free Cloudflare plan is enough.
4. **Don't work around what the person set.** If a setting of theirs is what
   fails (a `CLOUDFLARE_API_TOKEN` that's rejected, a chosen account, an
   off switch), tell them and let them decide; don't unset or override it to
   get past the failure.
5. **Say what failed in plain words, and what you're doing about it.** Setup
   ends a failure with "What happened" and "What to do"; relay both, fix what
   you can, and rerun. Rerunning setup is always safe: it reuses everything
   it already made.

## What it takes

**The code.** Clone `https://github.com/genZyoda/agent-economy.git` into a
folder the person is happy to keep (their home folder is a fine default).
Setup copies what each machine runs to `~/.agent-economy`, but updates are
pulled into this clone, so it should stay.

**Prerequisites.** macOS, Linux or WSL (native Windows isn't supported yet).
Node.js 22.13 or newer: check `node --version`; if it's missing or older,
install a current LTS the way that fits the machine (the version manager
they already use, Homebrew, or the installer from nodejs.org), with their OK.
Setup itself installs the npm dependencies and runs wrangler (Cloudflare's
CLI) through npx, so there is nothing else to install. At least one of
Claude Code, Codex or OpenCode should be on the machine; you are probably one
of them.

**Setup.** From the clone:

```sh
npm run setup -- --agent
```

Add `--no-telemetry` if the person said no to the report, `--no-desktop` if
they don't want the desktop app (on macOS, `--agent` builds it by default),
and `--engines claude,codex,opencode` to choose engines instead of the ones
detected. `npm run setup -- --agent --dry-run` prints the plan without
changing anything. `npm run setup -- --help` lists every option.

It can take several minutes and waits on the person twice, so run it in a
way that can wait up to about 15 minutes for each human step without being
cut off, and keep reading its output as it goes. Every line that needs the
person starts with `ACTION NEEDED (person):`.

**The parts only a person can do**, which setup tells you about as it
reaches them:

- **Signing in to Cloudflare.** Setup opens their browser at Cloudflare's
  sign-in (a free account is enough; they can sign up there). They sign in
  and allow wrangler's access. On a machine with no browser, they can create
  a Cloudflare API token instead (Workers Scripts, D1 and Workers KV Storage
  edit permissions); setup uses `CLOUDFLARE_API_TOKEN` from the environment.
  Have them set it in their own shell rather than pasting it to you.
- **Choosing a Cloudflare account**, only if their login has several. Setup
  stops and lists them; ask which one, then rerun with
  `CLOUDFLARE_ACCOUNT_ID=<id>` set. Setup remembers it after that.
- **Saving the owner key.** Setup opens a page on their machine showing the
  new key. They save it in their password manager and press "I saved it".
  If the page didn't open, or they missed it, rerunning setup is safe (if a
  key was already set, `--reset-owner-key` makes a new one).

**Another machine.** To connect a second machine to a back office they
already deployed, ask for their approval page address and run
`npm run setup -- --agent --join --api <address>`. Setup opens a page where
they paste their owner key from their password manager.

## How to tell it worked

Setup's own last step, "Check the install", runs the doctor's checks: the
back office answers, this machine's kit token is accepted, the persona and
departments are there, and each engine's hooks and `mirror` MCP entry are in
place. On macOS with the desktop app, it also checks the app is in
`~/Applications`. `npm run doctor` runs the same checks any time.

The one thing it can't see from outside is a fresh session actually loading
memory and reaching the `mirror` tools, because your own session started
before the install. Worth doing before you call it done: start a new session
of an engine on this machine (non-interactively is fine) and ask it to call
the `mirror` `recall` tool, or ask the person to open a new session and check
it starts as Employee 0. Codex runs only hooks the person trusted: they open
Codex once and run `/hooks` to trust the agent-economy hooks.

Then tell the person, in a few lines: their approval page address (setup
opened it, already signed in), that new sessions start as Employee 0 with
their memory, where the desktop app is, and anything that didn't work and
what they can do about it.

## Afterwards

Updates come through the same channel. When there's a new release the kit
says so once a day; with the person's say-so ("yes, update"), run
`npm run update -- --yes` from the clone on the machine they deploy from, then
on each machine they joined. `npm run doctor` checks a machine any time.
