#!/usr/bin/env -S node --experimental-strip-types --no-warnings
// Codex hook: SessionStart, UserPromptSubmit, Stop, SubagentStop, SessionEnd.
// Installed into ~/.codex/hooks.json by `mirror install`; trust it once with /hooks in Codex.
import { runHookMain } from "./core.ts";

await runHookMain("codex");
