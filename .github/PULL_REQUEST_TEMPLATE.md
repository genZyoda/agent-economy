## What this changes, and why

<!-- One or two sentences. Link the issue it closes, if any: Closes #123 -->

## How you tested it

<!-- Commands you ran and what you saw. -->

```
npm run check:
```

**System test** (needed when this touches the kit, setup, hooks, the OpenCode plugin, MCP or the persona and department templates; otherwise write "not needed"):

```
npm run test:system summary:
```

<!-- Paste the summary. NOT RUN steps (no binary, no credentials) are partial coverage, not a pass: name them. -->

## Checklist

- [ ] I read [AGENTS.md](https://github.com/genZyoda/agent-economy/blob/main/AGENTS.md) and this change keeps its rules.
- [ ] TypeScript: no `any`, no `as` casts (except `as const`), no non-null `!`.
- [ ] Database: Drizzle only; any schema change is a new generated migration, and no released migration was edited.
- [ ] Nothing new can decide inbox items or answer runs except the approval-page session (and, for inbox items only, the owner-enabled `decide_inbox` tool).
- [ ] No personal content, real ids, domains or secrets; examples and fixtures are synthetic.
- [ ] `npm run format` and `npm run check` pass.
- [ ] Docs this change makes false are fixed in this PR.

## Anything you're unsure about?

<!-- A question here is cheaper than a review round. -->
