#!/usr/bin/env -S node --experimental-strip-types --no-warnings
// A stand-in for T3 Code's `t3 thread` commands, for driving the real app's
// chat end to end with synthetic content only. It behaves the way the real
// one does where the app has been glitchy:
// - every call takes a random while (FAKE_T3_LATENCY_MS), so polls can finish out of order;
// - a sent message shows up in `show` only after FAKE_T3_SEND_LAG_MS, as a busy server's would;
// - each reply streams in over FAKE_T3_REPLY_MS, a word at a time, in several assistant messages;
// - a message sent while a reply is streaming becomes the next turn, nothing is interrupted;
// - `--wait` holds the call until the turn's reply has finished, as the real one does: `start --wait` prints
//   `Thread <id>` on stderr first, `send --wait --json` prints the run's result as JSON at the end.
// State lives in FAKE_T3_STATE (a JSON file); `show` only reads it, and the time decides what's visible.
//
// The tour's sessions (shared/onboarding.ts) get turns that act on the throwaway back office the way an agent
// would, when FAKE_T3_MIRROR (its origin) and FAKE_T3_MIRROR_AUTH (a kit token's header) are set: taught a rule,
// it files the proposal; a brand-new session answers from the memory the back office holds (what the harness
// loads at session start), never from the message; asked for the first brief, it publishes one. `project add`
// records the folder; a folder it already has fails the way the real `t3` does with no terminal: exit 1, nothing on
// stderr, and the error on stdout behind a logger's prefix and a stack trace.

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
const StateSchema = z.object({
  next: z.number(),
  threads: z.record(z.string(), ThreadSchema),
  /** Folders T3 Code already has as projects. */
  projects: z.array(z.string()).default([]),
});
type State = z.infer<typeof StateSchema>;

const STATE = env.FAKE_T3_STATE ?? "";
const LATENCY = Number(env.FAKE_T3_LATENCY_MS ?? "600");
const SEND_LAG = Number(env.FAKE_T3_SEND_LAG_MS ?? "1500");
const REPLY_MS = Number(env.FAKE_T3_REPLY_MS ?? "6000");
const MIRROR = env.FAKE_T3_MIRROR ?? "";
const MIRROR_AUTH = env.FAKE_T3_MIRROR_AUTH ?? "";

async function mirror(method: string, path: string, body?: unknown): Promise<unknown> {
  const r = await fetch(`${MIRROR}${path}`, {
    method,
    headers: {
      authorization: MIRROR_AUTH,
      accept: "application/json",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!r.ok) throw new Error(`${method} ${path} answered ${r.status}`);
  return r.json();
}

/** What an agent does with the tour's opening messages, against the back office; undefined for any other message. */
async function tourTurn(text: string): Promise<string | undefined> {
  if (!MIRROR) return undefined;
  if (/propose it as a standing rule/i.test(text)) {
    const rule = [...text.matchAll(/^> (.*)$/gm)]
      .map((m) => m[1] ?? "")
      .join(" ")
      .trim();
    await mirror("POST", "/v1/mirror/inbox", {
      kind: "memory",
      namespace: "global",
      payload: { type: "rule", body: rule, pinned: true },
      reason: "The owner asked for it in Sessions, a moment ago.",
      source: "fake-t3",
    });
    return "Got it. I've proposed that as a rule for every session. **It's waiting for your yes.**";
  }
  if (/brand-new session/i.test(text)) {
    const got = z
      .object({ memories: z.array(z.object({ body: z.string(), type: z.string(), pinned: z.boolean() })) })
      .parse(await mirror("GET", "/v1/mirror/memories?namespace=global&pinned=true"));
    const rules = got.memories.filter((m) => m.type === "rule").map((m) => m.body);
    return rules.length
      ? `Hello again. From what I already know, I'll keep to your rules:\n\n${rules.map((r) => `- **${r}**`).join("\n")}`
      : "Hello! I don't know anything about how you like to work yet.";
  }
  if (/run my morning brief now/i.test(text)) {
    const run = z.object({ run: z.object({ id: z.string() }) }).parse(
      await mirror("POST", "/v1/mirror/runs", {
        agent: "employee-0",
        status: "running",
        job: "morning-brief",
        summary: "First morning brief.",
      }),
    );
    await mirror("POST", "/v1/mirror/briefs", {
      runId: run.run.id,
      kind: "note",
      title: "Morning brief · your first",
      body: "# Morning brief\n\n## Needs you\n\n- A synthetic pull request is ready.\n\n## One question\n\n1. What would make today feel finished?\n",
    });
    await mirror("POST", "/v1/mirror/runs", {
      id: run.run.id,
      agent: "employee-0",
      status: "done",
      job: "morning-brief",
      summary: "Published.",
    });
    return "Your first morning brief is published. I've proposed running it every morning; approve it in your inbox.";
  }
  if (/reply with one word, ok/i.test(text)) return "ok";
  return undefined;
}

const load = (): State => {
  try {
    return StateSchema.parse(JSON.parse(readFileSync(STATE, "utf8")));
  } catch {
    // First call: an empty server.
  }
  return { next: 1, threads: {}, projects: [] };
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

function replyFor(t: Thread, said?: string): Msg[] {
  const n = t.messages.filter((m) => m.role === "assistant").length;
  const text = said ?? REPLIES[n % REPLIES.length] ?? "";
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

/** Sleeps until every reply in the thread has finished streaming. */
async function untilDone(t: Thread): Promise<void> {
  const end = Math.max(Date.now(), ...t.messages.map((m) => m.at + m.ms));
  await new Promise((r) => setTimeout(r, end - Date.now()));
}

const lastReply = (t: Thread) => t.messages.filter((m) => m.role === "assistant").at(-1)?.text ?? "";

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
  if (cmd === "project" && sub === "add") {
    const folder = rest.at(-1) ?? "";
    const s = load();
    if (s.projects.includes(folder)) {
      const at = new Date().toISOString().slice(11, 23);
      const said = `[${at}] ERROR (#2): ProjectAlreadyExistsError: An active project already exists for '${folder}'.\n`;
      // Exit once it's written: a pipe may still be flushing.
      stdout.write(`${said}    at file:///synthetic/t3/cli.mjs:1:1\n    at projectAddMutation (synthetic)\n`, () => exit(1));
      return;
    }
    s.projects.push(folder);
    save(s);
    stdout.write(JSON.stringify({ ok: true, path: folder }));
    return;
  }
  if (cmd !== "thread") throw new Error("only `thread` and `project add` are faked");
  const s = load();
  if (sub === "start") {
    const text = await readStdin();
    const said = await tourTurn(text);
    const threadId = `fake-${s.next++}`;
    const t: Thread = { threadId, title: flag(rest, "--title") ?? "", createdAt: Date.now(), messages: [] };
    t.messages.push({ role: "user", text, at: Date.now(), ms: 0 }, ...replyFor(t, said));
    s.threads[threadId] = t;
    save(s);
    if (rest.includes("--wait")) {
      stderr.write(`Thread ${threadId}\n`);
      await untilDone(t);
      stdout.write(`${lastReply(t)}\n`);
      return;
    }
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
    if (rest.includes("--wait")) {
      await untilDone(t);
      stdout.write(JSON.stringify({ threadId: t.threadId, runId: "run-1", status: "completed", reply: lastReply(t), error: null }));
      return;
    }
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
