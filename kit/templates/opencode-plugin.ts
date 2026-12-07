// mirror:managed
// Mirror for OpenCode, written by `mirror install` (edit the template in
// kit/templates/opencode-plugin.ts, not this copy). It does for OpenCode what
// the hooks do for Claude Code and Codex, and never throws into OpenCode:
//
// - Memory at session start: the first model request of each session fetches
//   the session-start memory (the same `GET /context` as the SessionStart hook,
//   logged as this session's injection) and adds it to the system prompt of
//   that request and every later one in the session.
// - Capture: when a session finishes its work, the new user and assistant
//   messages are posted to the Mirror; failures go to the spool in
//   ~/.agent-economy/spool/.
//
// One file serves both plugin APIs:
// - OpenCode 2 (`@opencode/cli`, https://opencode.ai/docs/build/plugins/server/):
//   `setup(ctx)`. Memory through the `context` session hook, which runs before
//   every model call of the agent loop and may add to its `system` parts; capture
//   through the `experimental.idle` session hook, which runs before the session
//   goes idle (so `opencode run` waits for it), with the `session.idle` event as
//   the fallback. Messages come from `ctx.session.context({ sessionID })`.
// - OpenCode 1 (`opencode-ai`): `server(input)` returning the
//   `experimental.chat.system.transform` hook for memory and the `event` hook's
//   `session.idle` for capture, with messages from `client.session.messages`.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
// Install rewrites these relative specifiers to file URLs of the installed kit. The
// only export is the default one: OpenCode 1 treats other exported functions as plugins too.
import { START_BUDGET_MS, maybeAutoSync, repoName, sessionStartContext } from "../hooks/core.ts";
import { maybeCheckForUpdates, updateNotice } from "../lib/updates.ts";
import { makeEvent, postEvents, trafficOf } from "../lib/api.ts";
import { usableConfig } from "../lib/config.ts";
import { hasMethod, isArray } from "../lib/json.ts";

/** The Node that ran install, filled in by install: OpenCode runs plugins in its own runtime, so the hourly `mirror sync` needs a Node of its own. */
const INSTALL_NODE = "";
const syncNode = () => (INSTALL_NODE && existsSync(INSTALL_NODE) ? INSTALL_NODE : "node");

/** OpenCode hands the plugin objects whose types live in its own packages: read them field by field. */
const field = (value: unknown, key: string): unknown => (typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined);
const str = (value: unknown) => (typeof value === "string" ? value : "");
const isAsyncIterable = (value: unknown): value is AsyncIterable<unknown> =>
  typeof value === "object" && value !== null && Symbol.asyncIterator in value;

/** The session an event is about: `data.sessionID` in OpenCode 2, `properties.sessionID` in OpenCode 1. */
function sessionIdOf(event: unknown) {
  return (
    str(field(field(event, "data"), "sessionID")) || str(field(field(event, "properties"), "sessionID")) || str(field(event, "sessionID"))
  );
}

// ------------------------------------------------------------ memory at start

/** Memory a session has loaded; only an answer from the back office is kept. */
const memory = new Map<string, string>();
/** Fetches in flight, so concurrent requests in one session share one. */
const fetching = new Map<string, Promise<string>>();
/** Sessions whose start has been recorded, so a retried fetch doesn't record it again. */
const started = new Set<string>();
/** Failed fetches per session: a blip is retried on the next model request, a back office that stays down is not hammered. */
const failures = new Map<string, number>();
const MAX_MEMORY_ATTEMPTS = 3;

/**
 * The session's starting memory, fetched once per session and reused for every
 * model request in it. The session's start is recorded once, as the
 * SessionStart hook does. A fetch that gets no answer isn't kept: the next model
 * request tries again, up to MAX_MEMORY_ATTEMPTS times.
 */
function memoryFor(sessionID: string, cwd: string): Promise<string> {
  const known = memory.get(sessionID);
  if (known !== undefined) return Promise.resolve(known);
  const inFlight = fetching.get(sessionID);
  if (inFlight) return inFlight;
  if ((failures.get(sessionID) ?? 0) >= MAX_MEMORY_ATTEMPTS) return Promise.resolve("");
  const pending = (async () => {
    const home = homedir();
    const config = usableConfig(home);
    if (!config || !sessionID) return "";
    const signal = AbortSignal.timeout(START_BUDGET_MS);
    const first = !started.has(sessionID);
    started.add(sessionID);
    const startedEvent = makeEvent({
      harness: "opencode",
      sessionId: sessionID,
      kind: "session_start",
      text: "startup",
      cwd: cwd || undefined,
      repo: cwd ? repoName(cwd) : undefined,
      traffic: trafficOf(),
    });
    const [markdown] = await Promise.all([
      sessionStartContext(config, { cwd, sessionId: sessionID, harness: "opencode", source: "startup", signal }).catch(() => undefined),
      first ? postEvents(config, home, [startedEvent], { signal }).catch(() => false) : Promise.resolve(false),
    ]);
    if (first) {
      try {
        maybeAutoSync(home, Date.now(), syncNode());
        maybeCheckForUpdates(home, Date.now(), syncNode());
      } catch {
        // Syncing and the update check are best effort.
      }
    }
    if (markdown === undefined) {
      failures.set(sessionID, (failures.get(sessionID) ?? 0) + 1);
      return "";
    }
    let notice = "";
    try {
      notice = updateNotice(home);
    } catch {
      // Best effort.
    }
    const context = [markdown, notice].filter(Boolean).join("\n\n");
    memory.set(sessionID, context);
    return context;
  })()
    .catch(() => "")
    .finally(() => fetching.delete(sessionID));
  fetching.set(sessionID, pending);
  return pending;
}

// -------------------------------------------------------------------- capture

interface Message {
  id: string | undefined;
  role: string;
  text: string;
}

/** The text parts of a message's parts (OpenCode 1) or content (OpenCode 2), skipping synthetic ones. */
function textOf(parts: unknown[]) {
  return parts
    .flatMap((part) => {
      const text = field(part, "text");
      return field(part, "type") === "text" && typeof text === "string" && !field(part, "synthetic") ? [text] : [];
    })
    .join("\n");
}

/**
 * {id, role, text} from either message shape:
 * OpenCode 1 `{ info: { id, role }, parts: [{ type: "text", text }] }`;
 * OpenCode 2 `{ id, type: "user", text }` or `{ id, type: "assistant", content: [{ type: "text", text }] }`.
 */
function normalize(message: unknown): Message {
  const info = field(message, "info");
  const role = str(field(info, "role")) || str(field(message, "role")) || str(field(message, "type"));
  const id = str(field(info, "id")) || str(field(message, "id"));
  const parts = field(message, "parts");
  const content = field(message, "content");
  const text = isArray(parts)
    ? textOf(parts)
    : isArray(content)
      ? textOf(content)
      : typeof content === "string"
        ? content
        : str(field(message, "text"));
  return { id: id || undefined, role, text: text.trim() };
}

const seen = new Map<string, Set<string>>();

/** Posts the messages of `session` not posted before by this process. The first time, only the latest exchange. */
async function capture(session: string, messages: unknown, cwd: string) {
  const config = usableConfig(homedir());
  if (!config || !session || !isArray(messages)) return;
  const list = messages.map(normalize).filter((m) => (m.role === "user" || m.role === "assistant") && m.text);
  let posted = seen.get(session);
  let fresh: Message[];
  if (!posted) {
    // First time this process sees the session: only the latest exchange, not the whole history.
    posted = new Set();
    seen.set(session, posted);
    // findLastIndex, which the repo's ES2022 lib does not declare.
    let lastUser = -1;
    list.forEach((m, index) => {
      if (m.role === "user") lastUser = index;
    });
    fresh = lastUser >= 0 ? list.slice(lastUser) : list.slice(-1);
    for (const m of list) if (m.id) posted.add(m.id);
  } else {
    const known = posted;
    fresh = list.filter((m) => !m.id || !known.has(m.id));
    for (const m of fresh) if (m.id) posted.add(m.id);
  }
  if (!fresh.length) return;
  const events = fresh.slice(-20).map((m) =>
    makeEvent({
      harness: "opencode",
      sessionId: session,
      kind: m.role === "user" ? "user" : "assistant",
      text: m.text,
      cwd: cwd || undefined,
    }),
  );
  await postEvents(config, homedir(), events, { signal: AbortSignal.timeout(5000) });
}

/** One capture at a time per session, so the idle hook and the idle event never post the same turn twice. */
const queues = new Map<string, Promise<void>>();
function enqueue(session: string, job: () => Promise<void>) {
  const run = () => job().catch(() => undefined);
  const next = (queues.get(session) ?? Promise.resolve()).then(run, run);
  queues.set(session, next);
  return next;
}
/** Waits (at most `ms`) for captures still in flight, so shutting down doesn't cut one off. */
async function drain(ms: number) {
  await Promise.race([Promise.allSettled([...queues.values()]), new Promise((resolve) => setTimeout(resolve, ms))]);
}

// ---------------------------------------------------------------- the plugin

/** Registers an OpenCode 2 session hook, if this OpenCode has it; returns its registration. */
async function registerHook(session: unknown, name: string, callback: (input: unknown) => Promise<void>) {
  if (!hasMethod(session, "hook")) return undefined;
  try {
    return await session.hook(name, callback);
  } catch {
    // Not in this OpenCode version.
    return undefined;
  }
}

export default {
  id: "mirror",
  // OpenCode 2.
  async setup(ctx: unknown) {
    const cwd = str(field(field(ctx, "location"), "directory"));
    const session = field(ctx, "session");
    const captureSession = (sessionID: string) =>
      enqueue(sessionID, async () => {
        if (!sessionID || !hasMethod(session, "context")) return;
        await capture(sessionID, await session.context({ sessionID }), cwd);
      });
    const registrations = [
      await registerHook(session, "context", async (request) => {
        const system = field(request, "system");
        if (!isArray(system)) return;
        const markdown = await memoryFor(str(field(request, "sessionID")), cwd);
        if (markdown) system.push({ type: "text", text: markdown });
      }),
      await registerHook(session, "experimental.idle", async (input) => {
        await captureSession(str(field(input, "sessionID")));
      }),
    ];
    const controller = new AbortController();
    void (async () => {
      try {
        const source = field(ctx, "event");
        if (!hasMethod(source, "subscribe")) return;
        const stream = source.subscribe({ types: ["session.idle"], signal: controller.signal });
        if (!isAsyncIterable(stream)) return;
        for await (const event of stream) {
          if (field(event, "type") === "session.idle") void captureSession(sessionIdOf(event));
        }
      } catch {
        // The event stream ended or isn't available in this version.
      }
    })();
    return async () => {
      controller.abort();
      await drain(3000);
      for (const registration of registrations) {
        try {
          if (hasMethod(registration, "dispose")) await registration.dispose();
        } catch {
          // Shutting down anyway.
        }
      }
    };
  },
  // OpenCode 1.
  async server(input: unknown) {
    const client = field(input, "client");
    const directory = str(field(input, "directory"));
    return {
      "experimental.chat.system.transform": async (request: unknown, output: unknown) => {
        try {
          const system = field(output, "system");
          if (!isArray(system)) return;
          const markdown = await memoryFor(str(field(request, "sessionID")), directory);
          if (markdown) system.push(markdown);
        } catch {
          // Never break OpenCode.
        }
      },
      event: async ({ event }: { event: unknown }) => {
        if (field(event, "type") !== "session.idle") return;
        const sessionID = sessionIdOf(event);
        await enqueue(sessionID, async () => {
          const sessions = field(client, "session");
          if (!sessionID || !hasMethod(sessions, "messages")) return;
          const response = await sessions.messages({ path: { id: sessionID } });
          await capture(sessionID, isArray(response) ? response : field(response, "data"), directory);
        });
      },
      dispose: async () => {
        await drain(3000);
      },
    };
  },
};
