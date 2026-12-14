// The one socket to the back office's change feed (GET /v1/changes), held by
// main: the renderer never connects anywhere. The feed sends each topic's
// version when the socket opens and again after every write; main reloads only
// what moved. When the socket drops it reconnects with backoff, and on
// reconnecting it compares versions, so nothing missed while away is lost.
//
// The one timer here is the keepalive: a "ping" every 45 seconds, which the
// back office answers without waking anything or reading its database. It is
// how a socket silently dropped by the network (sleep, a new Wi-Fi) is noticed;
// without it a dead socket would look like "nothing changed".
import { ChangeMessageSchema, catchUp, reconnectDelay, type ChangeTopic, type ChangeVersions } from "../shared/changes.ts";
import type { Grant } from "./oauth.ts";

const PING_EVERY_MS = 45_000;
const PONG_WITHIN_MS = 15_000;
/** How long a launch waits for the first versions before loading anyway. */
const FIRST_LOOK_MS = 4000;

export type FeedState = "off" | "connecting" | "live" | "unsupported" | "signed-out";

export interface FeedEvents {
  /** Topics that moved since the last versions this client saw (after a reconnect, those missed while away). */
  changed(topics: ChangeTopic[], reconnected: boolean): void;
  /** The feed's state moved: live, connecting, or never coming (an older back office, or signed out). */
  state(state: FeedState): void;
}

/** One socket, as the client sees it. */
export interface FeedSocket {
  send(text: string): void;
  close(): void;
}

export interface SocketHandlers {
  open(): void;
  message(data: unknown): void;
  /** Closed, or failed to open (an error is always followed by this). */
  close(): void;
}

/** What the socket needs from the outside world, so tests can stand in for it. */
export interface FeedDeps {
  connect(url: string, token: string, on: SocketHandlers): FeedSocket;
  /** GET /v1/changes as JSON: only to learn why the socket won't open. */
  probe(url: string, token: string): Promise<number>;
}

export const realFeedDeps: FeedDeps = {
  connect: (url, token, on) => {
    // Node's WebSocket (undici) takes headers in its second argument; the DOM's typings know only subprotocols.
    const socket: unknown = Reflect.construct(WebSocket, [url, { headers: { authorization: `Bearer ${token}` } }]);
    if (!(socket instanceof WebSocket)) throw new Error("No WebSocket here.");
    socket.addEventListener("open", () => on.open());
    socket.addEventListener("message", (event) => on.message(event.data));
    socket.addEventListener("close", () => on.close());
    return socket;
  },
  probe: async (url, token) => {
    const res = await fetch(url, {
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    await res.body?.cancel();
    return res.status;
  },
};

/** The feed's address on a back office: its REST resource (…/v1) plus /changes, as ws(s). */
export function feedUrl(resource: string): string {
  const url = new URL(`${resource.replace(/\/$/, "")}/changes`);
  url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
  return url.href;
}

export class ChangeFeedClient {
  private socket: FeedSocket | undefined;
  private grant: Grant | undefined;
  private seen: ChangeVersions | undefined;
  private failures = 0;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private ping: ReturnType<typeof setInterval> | undefined;
  private pongDue: ReturnType<typeof setTimeout> | undefined;
  private opened = false;
  /** Moves on every close, so an answer that arrives for an earlier socket (a probe, say) changes nothing. */
  private generation = 0;
  private firstLook: { resolve: () => void } | undefined;
  state: FeedState = "off";

  private readonly events: FeedEvents;
  private readonly deps: FeedDeps;

  constructor(events: FeedEvents, deps: FeedDeps = realFeedDeps) {
    this.events = events;
    this.deps = deps;
  }

  /** (Re)connects with this grant; `forget` drops the last versions, so the next look counts as a first. */
  start(grant: Grant | undefined, { forget = false }: { forget?: boolean } = {}): void {
    this.stop();
    this.grant = grant;
    if (forget) this.seen = undefined;
    this.failures = 0;
    if (!grant) return this.set("signed-out");
    this.open();
  }

  /** Follows this grant: nothing when it is the one already followed, else starts over with it (a new sign-in). */
  follow(grant: Grant | undefined): void {
    const same = (a: Grant | undefined, b: Grant | undefined) => a?.resource === b?.resource && a?.accessToken === b?.accessToken;
    if (same(grant, this.grant) && this.state !== "off") return;
    this.start(grant, { forget: true });
  }

  /**
   * The back office refused a read while the socket stayed open (the socket's token was only checked when it opened):
   * reconnect with the sign-in the app holds now. None (expired, or signed out): the feed stops as signed out. Another
   * one: start over with it. The same: reconnect, and a refusal then ends in signed out.
   */
  recheck(grant: Grant | undefined): void {
    if (!grant) return this.start(undefined, { forget: true });
    const same = grant.resource === this.grant?.resource && grant.accessToken === this.grant.accessToken;
    if (!same) return this.start(grant, { forget: true });
    this.restart();
  }

  /** Reconnects now (after wake or unlock, when the old socket is likely dead), keeping the versions to compare. */
  restart(): void {
    if (!this.grant || this.state === "unsupported" || this.state === "signed-out") return;
    this.close();
    this.failures = 0;
    this.open();
  }

  stop(): void {
    this.close();
    this.set("off");
  }

  /** Resolves once the first versions arrived (or after a short wait, or at once when the feed can't open). */
  firstVersions(): Promise<void> {
    if (this.seen || this.state !== "connecting") return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, FIRST_LOOK_MS);
      this.firstLook = {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
      };
    });
  }

  private set(state: FeedState): void {
    if (this.state === state) return;
    this.state = state;
    if (state !== "connecting") this.firstLook?.resolve();
    this.events.state(state);
  }

  private open(): void {
    const grant = this.grant;
    if (!grant) return;
    this.set("connecting");
    // Handlers check they still belong to the current socket: an old one closing late changes nothing.
    let socket: FeedSocket | undefined;
    const current = () => socket !== undefined && this.socket === socket;
    try {
      socket = this.deps.connect(feedUrl(grant.resource), grant.accessToken, {
        open: () => {
          if (!current() || !socket) return;
          const opened = socket;
          this.opened = true;
          this.ping = setInterval(() => this.keepalive(opened), PING_EVERY_MS);
        },
        message: (data) => {
          if (!current()) return;
          if (data === "pong") return this.clearPong();
          const message = ChangeMessageSchema.safeParse(typeof data === "string" ? safeJson(data) : undefined);
          if (!message.success) return;
          const reconnected = this.seen !== undefined && this.state !== "live";
          const moved = catchUp(this.seen, message.data.versions);
          this.seen = message.data.versions;
          this.failures = 0;
          this.set("live");
          if (moved.length || reconnected) this.events.changed(moved, reconnected);
        },
        close: () => {
          if (!current()) return;
          this.dropTimers();
          this.socket = undefined;
          this.failed(!this.opened);
        },
      });
    } catch {
      return this.failed(true);
    }
    this.socket = socket;
    this.opened = false;
  }

  private keepalive(socket: FeedSocket): void {
    try {
      socket.send("ping");
    } catch {
      return;
    }
    this.clearPong();
    this.pongDue = setTimeout(() => {
      // No answer: the socket is dead without having said so.
      if (this.socket === socket) socket.close();
    }, PONG_WITHIN_MS);
  }

  private clearPong(): void {
    if (this.pongDue) clearTimeout(this.pongDue);
    this.pongDue = undefined;
  }

  /** A socket that never opened may be refused for good: ask the plain route why before trying again. */
  private failed(neverOpened = false): void {
    this.failures++;
    if (this.state === "live") this.set("connecting");
    const grant = this.grant;
    if (neverOpened && grant && this.failures >= 2) {
      const generation = this.generation;
      const current = () => this.grant === grant && this.generation === generation;
      void this.deps
        .probe(feedUrl(grant.resource).replace(/^ws/, "http"), grant.accessToken)
        .then((status) => {
          if (!current()) return;
          if (status === 404) return this.set("unsupported");
          if (status === 401 || status === 403) return this.set("signed-out");
          this.later();
        })
        .catch(() => {
          if (current()) this.later();
        });
      return;
    }
    this.later();
  }

  private later(): void {
    if (this.retry) clearTimeout(this.retry);
    this.retry = setTimeout(
      () => {
        this.retry = undefined;
        this.open();
      },
      reconnectDelay(this.failures - 1),
    );
  }

  private dropTimers(): void {
    if (this.ping) clearInterval(this.ping);
    this.ping = undefined;
    this.clearPong();
  }

  private close(): void {
    this.generation++;
    if (this.retry) clearTimeout(this.retry);
    this.retry = undefined;
    this.dropTimers();
    const socket = this.socket;
    this.socket = undefined;
    try {
      socket?.close();
    } catch {
      // Already closed.
    }
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
