#!/usr/bin/env -S node --experimental-strip-types --no-warnings
// A stand-in for T3 Code's `t3 thread` commands, for driving the real app's
// chat end to end with synthetic content only. It behaves the way the real
// one does where the app has been glitchy:
// - every call takes a random while (FAKE_T3_LATENCY_MS), so polls can finish out of order;
// - a sent message shows up in `show` only after FAKE_T3_SEND_LAG_MS, as a busy server's would;
// - each reply streams in over FAKE_T3_REPLY_MS, a word at a time, in several assistant messages;
// - a message sent while a reply is streaming becomes the next turn, nothing is interrupted.
// State lives in FAKE_T3_STATE (a JSON file); `show` only reads it, and the time decides what's visible.

import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { argv, env, exit, stdin, stdout, stderr } from "node:process";
import { z } from "zod";

const MsgSchema = z.object({
  role: z.enum(["user", "assistant"]),
  text: z.string(),
  /** When it becomes visible (a user message) or starts streaming (a reply). */
  at: z.number(),
  /** How long a reply takes to stream in full. */
  ms: z.number(),
});
type Msg = z.infer<typeof MsgSchema>;
const ThreadSchema = z.object({ threadId: z.string(), title: z.string(), createdAt: z.number(), messages: z.array(MsgSchema) });
type Thread = z.infer<typeof ThreadSchema>;
const StateSchema = z.object({ next: z.number(), threads: z.record(z.string(), ThreadSchema) });
type State = z.infer<typeof StateSchema>;

const STATE = env.FAKE_T3_STATE ?? "";
const LATENCY = Number(env.FAKE_T3_LATENCY_MS ?? "600");
const SEND_LAG = Number(env.FAKE_T3_SEND_LAG_MS ?? "1500");
const REPLY_MS = Number(env.FAKE_T3_REPLY_MS ?? "6000");

const load = (): State => {
  try {
    return StateSchema.parse(JSON.parse(readFileSync(STATE, "utf8")));
  } catch {
    // First call: an empty server.
  }
  return { next: 1, threads: {} };
};
const save = (s: State) => {
  writeFileSync(`${STATE}.tmp`, JSON.stringify(s));
  renameSync(`${STATE}.tmp`, STATE);
};

/** Synthetic replies: Markdown with bold, a list, code and a link, some ending in a question. */
const REPLIES = [
  "**Got it.** Here's where things stand:\n\n- The export script is merged.\n- The `weekly-review` routine ran at 09:00.\n- One question is still open.\n\nWant me to draft the follow-up now?",
  "I looked at the three options.\n\n1. **Option A** is the quickest.\n2. **Option B** keeps the old layout.\n3. **Option C** needs a new [design pass](https://example.com/design).\n\nI'd go with A. Shall I start?",
  "Done. I added it to the plan for tomorrow and linked the notes in the thread. Nothing else is waiting on you.",
];

function replyFor(t: Thread): Msg[] {
  const n = t.messages.filter((m) => m.role === "assistant").length;
  const text = REPLIES[n % REPLIES.length] ?? "";
  // The previous turn finishes before the next starts, as a busy thread would.
  const lastEnd = Math.max(Date.now() + SEND_LAG, ...t.messages.map((m) => m.at + m.ms));
  const start = lastEnd + 400;
  const [first, ...rest] = text.split("\n\n");
  // Two assistant messages per turn, like a real run with a note then an answer.
  return [
    { role: "assistant", text: first ?? "", at: start, ms: REPLY_MS / 3 },
    { role: "assistant", text: rest.join("\n\n"), at: start + REPLY_MS / 3, ms: (REPLY_MS * 2) / 3 },
  ];
}

function visible(t: Thread, now: number, limit: number) {
  const msgs = t.messages
    .filter((m) => m.at <= now && (m.role === "assistant" || m.text))
    .map((m) => {
      if (m.role === "user") return { role: m.role, text: m.text, runId: null };
      const words = m.text.split(/(?<=\s)/);
      const shown = m.ms ? Math.min(words.length, Math.ceil((words.length * (now - m.at)) / m.ms)) : words.length;
      return { role: m.role, text: words.slice(0, shown).join(""), runId: "run-1" };
    })
    .filter((m) => m.text);
  const busy = t.messages.some((m) => m.at + m.ms > now);
  const updated = Math.max(t.createdAt, ...t.messages.filter((m) => m.at <= now).map((m) => Math.min(now, m.at + m.ms)));
  return {
    thread: {
      threadId: t.threadId,
      title: t.title,
      link: `t3-thread://v2/fake/${t.threadId}`,
      status: busy ? "running" : "completed",
      activeRunId: busy ? "run-1" : null,
      pendingRequestCount: 0,
      updatedAt: new Date(updated).toISOString(),
    },
    messages: msgs.slice(-limit),
    error: null,
  };
}

async function readStdin(): Promise<string> {
  let s = "";
  for await (const chunk of stdin) s += String(chunk);
  return s;
}

const flag = (args: string[], name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

async function main(): Promise<void> {
  const [cmd, sub, ...rest] = argv.slice(2);
  await new Promise((r) => setTimeout(r, Math.random() * LATENCY));
  if (cmd !== "thread") throw new Error("only `thread` is faked");
  const s = load();
  if (sub === "start") {
    const text = await readStdin();
    const threadId = `fake-${s.next++}`;
    const t: Thread = { threadId, title: flag(rest, "--title") ?? "", createdAt: Date.now(), messages: [] };
    t.messages.push({ role: "user", text, at: Date.now(), ms: 0 }, ...replyFor(t));
    s.threads[threadId] = t;
    save(s);
    stdout.write(JSON.stringify({ threadId }));
    return;
  }
  const id = rest.at(-1) === "-" ? rest.at(-2) : rest.at(-1);
  const t = id ? s.threads[id] : undefined;
  if (!t) {
    stderr.write(`Thread ${id} is no longer available.\n`);
    exit(1);
  }
  if (sub === "send") {
    const text = await readStdin();
    t.messages.push({ role: "user", text, at: Date.now() + SEND_LAG, ms: 0 }, ...replyFor(t));
    save(s);
    stdout.write(JSON.stringify({ ok: true }));
    return;
  }
  if (sub === "show") {
    stdout.write(JSON.stringify(visible(t, Date.now(), Number(flag(rest, "--messages") ?? "40"))));
    return;
  }
  throw new Error(`unknown: thread ${sub}`);
}

main().catch((e: unknown) => {
  stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  exit(1);
});
