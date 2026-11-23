#!/usr/bin/env -S node --experimental-strip-types --no-warnings
// Claude Code hook: SessionStart, UserPromptSubmit, Stop, SubagentStop, SessionEnd.
// Installed into ~/.claude/settings.json by `mirror install`.
import { runHookMain } from "./core.ts";

await runHookMain("claude-code");
