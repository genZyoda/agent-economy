# Changelog

Every release of agent-economy, newest first. A release is a `vX.Y.Z` tag
with a [GitHub Release](https://github.com/genZyoda/agent-economy/releases)
whose notes are its section here. Each section starts with **What you need to
do**: the steps an update can't take for you. `npm run update` takes the rest
(see [Updating](README.md#updating)); how a release is cut is in
[docs/releasing.md](docs/releasing.md).

## Unreleased

### What you need to do

This is the first tagged release. If you set up from `main` before it, run
`npm run update` once from your clone on the machine you deploy from, and
`npm run update` on each other machine you joined: from then on your copy
says when a newer release is out.

### Changes

- **Releases.** Tagged releases with notes, a changelog, and `npm run release` to cut one ([docs/releasing.md](docs/releasing.md)).
- **Version stamps.** The back office (`GET /v1/health`), the kit as installed (`mirror status`) and Life Alert each say which release they are.
- **A public roadmap** in [ROADMAP.md](ROADMAP.md).
- **The back office.** Shared memory with an approval inbox, a runs queue, departments with their own memory, briefs, a spend page and an approval page you sign in to with your owner key; memory changes can apply at once with a history and Undo.
- **The kit.** Session-start memory, turn capture and the `mirror` tools for Claude Code, Codex and OpenCode; `mirror doctor` and `mirror export`.
- **Life Alert** (macOS, optional). A desktop app that ranks what needs you across your agents.
- **Markdown wherever an agent's words show.** Briefs, proposals, notes and pull request descriptions are drawn as safe Markdown on the approval page, department pages and in Life Alert, from one reader; raw HTML stays text.
