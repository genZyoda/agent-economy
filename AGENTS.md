# Agent instructions

agent-economy is a self-hosted back office for a person's coding agents: the Worker in `worker/` (memory, approval inbox, runs queue and the approval page), the kit in `kit/` that installs into each engine, and `npm run setup`, which deploys a copy to the user's own Cloudflare account. See `README.md` and `docs/`.

## Git workflow

- Keep this project in Git. Before starting changes, inspect the current branch, working tree, and remote. Preserve other agents' and the owner's work.
- Use focused commits on descriptive feature branches. Push the current branch at each completed, verified milestone and report the commit or branch link.
- Never force-push, overwrite unrelated repository history, or include credentials, Cloudflare resource ids, `worker/wrangler.local.jsonc`, `.dev.vars`, local databases, personal record exports, or generated build output.
- Run checks appropriate to the change before committing (`npm run check` runs them all). Record any known failing checks explicitly.
- **Pre-merge system test.** Before a PR that touches the kit, setup, hooks, MCP or the persona and department templates is merged, run `npm run test:system` on a Mac or Linux machine with `claude` installed and report its summary in the PR. It starts the back office with `wrangler dev` and a throwaway local D1, connects a throwaway HOME through setup's own `--join` path, checks what install wrote (the `mirror` entry's kit-token header, 0600 on `~/.claude.json`, the cleared needs-auth cache), and runs real `claude -p` sessions with `--setting-sources user` and no `--mcp-config`, `--settings` or header of its own, so it sees only what the kit installs. Never add test-only MCP config, headers or settings to it: that hides exactly the bugs it exists to catch. Claude Code's sign-in lives in the macOS keychain, so a throwaway HOME is signed out: set `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`) or `ANTHROPIC_API_KEY` for the model steps (the model calling `list_agents`, and a department job filed first and then updated with the same run id). Without one, the session still starts, so the MCP connection, the tools and the session-start injection are checked, the model steps are listed as NOT RUN, and the script exits 2; say so in the PR rather than calling it a pass. It is not part of CI, which has neither `claude` nor its sign-in.
- Merging to `main` deploys nothing. Every user deploys their own copy with `npm run setup` (first time) or `npm run deploy` (after pulling updates), so a merge to `main` reaches people when they next pull. Treat it as a release: keep `main` working, and never change a released migration (see Database changes).
- PRs are squash-merged: one commit per PR on `main`.
- Keep CI execution below 20 minutes. Run independent checks in parallel. Keep the required summary check dependent on every check job; optimize setup and execution instead of raising timeouts or dropping checks.

## Owner approval for repository changes

- Only `@genZyoda` may approve integrating changes into this repository. Outside contributions go through pull requests and the owner's code-owner review; automated reviews do not count as the owner's approval.
- Continue authorized feature-branch commits and pushes, but never push directly to `main`, merge, enable auto-merge, publish a release, grant write/bypass access, or weaken repository protections without the owner's explicit authorization covering the current change and action. Earlier permission to implement or push a branch is not merge approval. New changes after approval require renewed approval.
- Do not submit an approving review using the owner's credentials on their behalf. GitHub forbids author self-approval; the owner's own PRs use the owner's deliberate merge path after their explicit approval. An agent possessing owner credentials is not an independent reviewer.
- `.github/CODEOWNERS` names the sole code owner. Files and agent instructions do not activate server-side protections: verify GitHub enforcement and report any plan or visibility limitations honestly.

## Private audits and publication

- Keep private security/privacy audit reports, exploit walkthroughs, account and infrastructure observations, billing settings, personal records, and raw diagnostics outside every Git working tree. Store local reports with owner-only permissions; never copy findings into agent instruction files.
- This repository is public. Treat all branches, tags, history, commit messages, PRs/comments, issues, CI logs/artifacts and releases as public. Instructions to audit, fix, commit, or push do not authorize publishing private findings.
- No personal content: no one's real notes, memories, persona text, account ids, database ids, domains or secrets. Examples, fixtures and templates are generic and synthetic.
- Commit requested fixes, synthetic regression tests, and general code/architecture documentation. Inspect the full staged diff, every outgoing commit, and PR text for private prose as well as secrets; stage explicit paths. Publish a private report only with explicit authorization covering the sanitized content and destination.
- A deletion commit, closed PR, or deleted branch does not erase GitHub history. Respect the no-force-push rule, preserve unrelated work, and disclose remaining references and caches.
- Security reports from users go through GitHub's private vulnerability reporting, never a public issue.
- For audit work, read `.claude/skills/private-audit-handling/SKILL.md`. These rules apply even if the skill is not loaded and take precedence over routine commit/push instructions for private findings.

## Backend (the Worker)

- Follow `.claude/skills/backend-coding/SKILL.md` for everything under `worker/`. The short version: requests enter through `controllers/`, capabilities are declared in `services/` with `op.define`, our own data goes through `repositories/` (Drizzle), other people's systems through `gateways/` (the only place `fetch` leaves the Worker), pure rules live in `models/`, and `views/` turns models into HTML. Dependencies point inward; `tests/boundaries.test.ts` enforces it.
- The back office never calls a model. Intelligence runs in the engines the user already pays for.
- Anything that loads into every session (pinned memory, the persona, department definitions, standing rules) changes only with the owner's approval. Assistants propose; deciding inbox items and answering runs accept the approval-page session only (`mirror.decideInbox`, `mirror.decideRun`). Never add a token, key or MCP path that can decide.
- The owner key opens only the `/v1/owner/*` endpoints and the login form. It is never written to disk, logged, or put in a URL.

### Database changes: Drizzle only

- Never author raw SQL queries, seeds, backfills, test fixtures, or migration statements. Use typed Drizzle builders; application data changes go through services and repositories.
- For schema changes, edit `worker/src/db/schema.ts` and run `npm run db:generate -- --name descriptive_name`. Commit Drizzle's generated SQL, snapshot, and journal together. Never use `--custom`, hand-create a migration, or edit/append SQL to generated output.
- Content updates and backfills are idempotent TypeScript operations through Drizzle repositories, not SQL migrations.
- The only SQL allowances are exact Drizzle-generated schema migrations, the existing parameterized expressions in `db/operators.ts` and schema CHECK constraints, and the test runner executing checked-in migration files. These do not permit hand-written queries.
- Once a migration has been released, people have applied it to their own databases: it is frozen. A release adds its migrations to the `released` list in `scripts/check-migrations.ts`; entries are never edited or removed, and a later schema change is a new generated migration.
- Run `npm run db:check` and `npm test`. Never weaken the SQL guard or the migration checker to make a change pass. Cursor Bugbot must flag violations of these rules.

## TypeScript

- Follow `.claude/skills/typescript-best-practices/SKILL.md` for every `.ts` change. Never write `any`; use `unknown` only where outside data enters and narrow it right away (Zod first); no `as` casts except `as const`, and no non-null `!`. `npm test` and `npm run lint` fail on each.
- All source is TypeScript under a strict configuration (`npm run check:source`). The kit and setup run on Node 22.13+ with type stripping and no npm dependencies.
- Run `npm run format` before committing; CI rejects unformatted code.

## No frontend framework

There is no React, Next.js or design system here, so the website's `frontend-coding` skill is deliberately not included. The only UI is a few server-rendered pages in `worker/src/views/`: plain HTML forms, one small inline stylesheet, no scripts, every interpolated string escaped, and a Content-Security-Policy without `script-src`. Keep it that way: rules about what the page shows belong in `worker/src/models/approval.ts` with tests.

## Reviews

- `.claude/agents/pr-reviewer.md` is the merge gate's reviewer. Cursor Bugbot reviews pull requests against `.cursor/BUGBOT.md`, which mirrors these rules. Keep the two in step when a rule changes.
