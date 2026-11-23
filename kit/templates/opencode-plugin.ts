// mirror:managed
// Mirror capture for OpenCode, written by `mirror install` (edit the template
// in kit/templates/opencode-plugin.ts, not this copy). When a session goes
// idle, the new user and assistant messages are posted to the Mirror; failures
// go to the spool in ~/.agent-economy/spool/. It never throws into OpenCode.
//
// UNVERIFIED: OpenCode's current plugin docs describe a V2 `setup(ctx)` API
// and do not name the idle event or the message shape. This file listens for
// `session.idle` through both the V2 event stream and the V1 `event` hook and
// reads messages defensively. Check `mirror status` after a session to confirm
// events arrive.
import { homedir } from "node:os";
// Install rewrites these two specifiers to file URLs of the installed kit.
import { makeEvent, postEvents } from "../lib/api.ts";
import { usableConfig } from "../lib/config.ts";

const seen = new Map<string, Set<string>>();

/** OpenCode hands the plugin objects whose shape is not documented: read them field by field. */
const field = (value: unknown, key: string): unknown => (typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined);

type Method = (...args: unknown[]) => unknown;
function hasMethod<K extends string>(value: unknown, key: K): value is Record<K, Method> {
  return typeof value === "object" && value !== null && key in value && typeof Reflect.get(value, key) === "function";
}
const isAsyncIterable = (value: unknown): value is AsyncIterable<unknown> =>
  typeof value === "object" && value !== null && Symbol.asyncIterator in value;

function sessionIdOf(event: unknown): unknown {
  const props = field(event, "properties");
  return (
    field(props, "sessionID") ??
    field(props, "sessionId") ??
    field(event, "sessionID") ??
    field(event, "sessionId") ??
    field(field(props, "info"), "id")
  );
}

interface Message {
  id: string | undefined;
  role: unknown;
  text: string;
}

/** {id, role, text} from either the V1 SDK shape ({info, parts}) or a flat message. */
function normalize(message: unknown): Message {
  const info = field(message, "info");
  const role = field(info, "role") ?? field(message, "role");
  const id = field(info, "id") ?? field(message, "id");
  const rawParts = field(message, "parts");
  const parts: unknown[] = Array.isArray(rawParts) ? rawParts : [];
  const content = field(message, "content");
  const text = parts.length
    ? parts
        .flatMap((part) => {
          const partText = field(part, "text");
          return field(part, "type") === "text" && typeof partText === "string" && !field(part, "synthetic") ? [partText] : [];
        })
        .join("\n")
    : typeof content === "string"
      ? content
      : "";
  return { id: typeof id === "string" ? id : undefined, role, text: text.trim() };
}

async function capture(sessionID: unknown, messages: unknown, cwd: unknown) {
  const config = usableConfig(homedir());
  if (!config || !sessionID || !Array.isArray(messages)) return;
  const session = String(sessionID);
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
      cwd: cwd ? String(cwd) : undefined,
    }),
  );
  await postEvents(config, homedir(), events, { signal: AbortSignal.timeout(5000) });
}

const isIdle = (event: unknown) => field(event, "type") === "session.idle";

export default {
  id: "mirror",
  // V2 plugin API.
  async setup(ctx: unknown) {
    const controller = new AbortController();
    const cwd = field(field(ctx, "location"), "directory");
    (async () => {
      try {
        const source = field(ctx, "event");
        if (!hasMethod(source, "subscribe")) throw new Error("No event stream");
        const stream = source.subscribe({ types: ["session.idle"], signal: controller.signal });
        if (!isAsyncIterable(stream)) throw new Error("No event stream");
        for await (const event of stream) {
          if (!isIdle(event)) continue;
          const sessionID = sessionIdOf(event);
          try {
            const session = field(ctx, "session");
            if (!hasMethod(session, "context")) throw new Error("No session context");
            await capture(sessionID, await session.context({ sessionID }), cwd);
          } catch {
            // Never break OpenCode.
          }
        }
      } catch {
        // Event stream unavailable in this OpenCode version.
      }
    })();
    return () => controller.abort();
  },
  // V1 plugin API.
  async server(input: unknown) {
    const client = field(input, "client");
    const directory = field(input, "directory");
    return {
      event: async ({ event }: { event: unknown }) => {
        if (!isIdle(event)) return;
        try {
          const sessionID = sessionIdOf(event);
          const session = field(client, "session");
          if (!hasMethod(session, "messages")) throw new Error("No session client");
          const response = await session.messages({ path: { id: sessionID } });
          await capture(sessionID, Array.isArray(response) ? response : field(response, "data"), directory);
        } catch {
          // Never break OpenCode.
        }
      },
    };
  },
};
