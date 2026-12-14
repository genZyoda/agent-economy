// The owner page follows the back office's change feed (GET /v1/changes as a
// WebSocket, with the page's own session cookie, from this Worker's own
// origin), so an agent's run, question or brief shows up within a second or
// two without the page asking on a timer. The feed says only which topics
// moved; the page then reads itself again. Hidden, it only notes that the
// page is out of date, and reads again when the owner comes back. Without
// the feed (signed out, or a copy too old for it) the page behaves as before:
// it reads again when the owner comes back to the tab.
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { ChangeMessageSchema, movedTopics, type ChangeVersions } from "../../worker/src/models/changes.ts";

/** A socket as the feed needs it, so tests can stand in for the browser's. */
export interface FeedSocket {
  send(text: string): void;
  close(): void;
}

export interface FeedSocketHandlers {
  open(): void;
  message(data: unknown): void;
  close(): void;
}

export interface LiveFeedDeps {
  connect(url: string, on: FeedSocketHandlers): FeedSocket;
  /** Something moved (or may have, after a drop): read the page again. */
  changed(): void;
  /** The feed went live or stopped being live. */
  live?(on: boolean): void;
}

/** A keepalive ping this often; a socket that hasn't answered within PONG_WAIT_MS is closed and reopened. */
const PING_EVERY_MS = 45_000;
const PONG_WAIT_MS = 15_000;
/** Reconnects back off from a second to five minutes; a socket refused this many times in a row isn't tried again. */
const MAX_RETRY_MS = 300_000;
const GIVE_UP_AFTER = 6;

/** The feed's address on this page's own origin, as ws(s). */
export function liveUrl(origin: string): string {
  const url = new URL("/v1/changes", origin);
  url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
  return url.href;
}

export class LiveFeed {
  private socket: FeedSocket | undefined;
  private seen: ChangeVersions | undefined;
  private failures = 0;
  private opened = false;
  /** This socket brought the feed's versions: only then is it a working one, so its drop backs off from a second. */
  private heard = false;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private ping: ReturnType<typeof setInterval> | undefined;
  private pongDue: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  live = false;

  private readonly url: string;
  private readonly deps: LiveFeedDeps;

  constructor(url: string, deps: LiveFeedDeps) {
    this.url = url;
    this.deps = deps;
  }

  start(): void {
    this.stopped = false;
    this.open();
  }

  stop(): void {
    this.stopped = true;
    this.close();
    this.setLive(false);
  }

  /**
   * The tab came back: a socket the browser dropped while it was away reconnects now, not on its backoff; one that
   * looks open is pinged at once, so a half-open one (after sleep or a network change) closes, reconnects and reads.
   */
  wake(): void {
    if (this.stopped) return;
    if (this.socket) {
      if (this.opened) this.keepalive(this.socket);
      return;
    }
    if (this.retry) clearTimeout(this.retry);
    this.retry = undefined;
    this.failures = 0;
    this.open();
  }

  private open(): void {
    let socket: FeedSocket | undefined;
    const current = () => socket !== undefined && this.socket === socket;
    this.opened = false;
    this.heard = false;
    try {
      socket = this.deps.connect(this.url, {
        open: () => {
          if (!current() || !socket) return;
          const opened = socket;
          this.opened = true;
          this.ping = setInterval(() => this.keepalive(opened), PING_EVERY_MS);
        },
        message: (data) => {
          if (!current()) return;
          if (data === "pong") return this.clearPong();
          const parsed = ChangeMessageSchema.safeParse(typeof data === "string" ? safeJson(data) : undefined);
          if (!parsed.success) return;
          // The first versions, or the first after a drop: anything may have moved while nothing listened (a write that
          // landed while the page was loading is already in them), so read once; after that, only what moved.
          const first = !this.live;
          const moved = this.seen ? movedTopics(this.seen, parsed.data.versions) : [];
          this.seen = parsed.data.versions;
          this.failures = 0;
          this.heard = true;
          this.setLive(true);
          if (moved.length || first) this.deps.changed();
        },
        close: () => {
          if (!current()) return;
          this.dropTimers();
          this.socket = undefined;
          this.setLive(false);
          this.later();
        },
      });
    } catch {
      return this.later();
    }
    this.socket = socket;
  }

  private later(): void {
    if (this.stopped) return;
    // Refused again and again (signed out, or a copy without the feed): leave it to the page's own reads.
    // A socket that never brought versions counts as refused, even if it opened (so open-then-close can't spin).
    if (!this.heard && ++this.failures >= GIVE_UP_AFTER) return;
    if (this.heard) this.failures = 1;
    if (this.retry) clearTimeout(this.retry);
    this.retry = setTimeout(
      () => {
        this.retry = undefined;
        this.open();
      },
      Math.min(MAX_RETRY_MS, 1000 * 2 ** Math.max(0, this.failures - 1)),
    );
  }

  private keepalive(socket: FeedSocket): void {
    if (this.pongDue) return;
    try {
      socket.send("ping");
    } catch {
      // The close handler reconnects.
    }
    this.pongDue = setTimeout(() => {
      this.pongDue = undefined;
      if (this.socket !== socket) return;
      this.close();
      this.setLive(false);
      this.later();
    }, PONG_WAIT_MS);
  }

  private clearPong(): void {
    if (this.pongDue) clearTimeout(this.pongDue);
    this.pongDue = undefined;
  }

  private dropTimers(): void {
    if (this.ping) clearInterval(this.ping);
    this.ping = undefined;
    this.clearPong();
  }

  private setLive(on: boolean): void {
    if (this.live === on) return;
    this.live = on;
    this.deps.live?.(on);
  }

  private close(): void {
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

/** The browser's WebSocket behind the feed's interface. */
export function browserSocket(url: string, on: FeedSocketHandlers): FeedSocket {
  const socket = new WebSocket(url);
  socket.addEventListener("open", () => on.open());
  socket.addEventListener("message", (event) => on.message(event.data));
  socket.addEventListener("close", () => on.close());
  return socket;
}

/** What the page does with a push: read itself again, now if the owner can see it, else when they come back. */
export interface PageReader {
  /** Read every page again now. */
  readNow(): void;
  /** Mark the pages out of date without reading. */
  markStale(): void;
  visible(): boolean;
}

/** Pushes within this long are read as one, so a burst of writes is one read. */
const GATHER_MS = 500;

/**
 * Follows the feed for a page: a push reads the page again (gathered over half a second); a push while the tab is
 * hidden marks it out of date and it reads when shown. Returns the feed and the call for "the tab is visible again".
 */
export function followChanges(url: string, page: PageReader, connect: LiveFeedDeps["connect"] = browserSocket) {
  let gathering: ReturnType<typeof setTimeout> | undefined;
  let missed = false;
  const feed = new LiveFeed(url, {
    connect,
    changed: () => {
      if (!page.visible()) {
        missed = true;
        page.markStale();
        return;
      }
      if (gathering) return;
      gathering = setTimeout(() => {
        gathering = undefined;
        page.readNow();
      }, GATHER_MS);
    },
  });
  feed.start();
  const shown = () => {
    feed.wake();
    if (!missed) return;
    missed = false;
    page.readNow();
  };
  return { feed, shown };
}

/**
 * Reads the pages again, even one still on its first load: invalidating alone would let that load's answer count,
 * though it may have been read before the change, so the load is cancelled and started over.
 */
export async function readAgain(client: QueryClient, key: QueryKey): Promise<void> {
  // Only a first load (no answer yet) is cancelled; one with an answer is started over by invalidateQueries itself.
  await client.cancelQueries({ queryKey: key, predicate: (query) => query.state.data === undefined });
  await client.invalidateQueries({ queryKey: key });
}
