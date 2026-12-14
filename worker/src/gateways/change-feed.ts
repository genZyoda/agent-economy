// The change feed: this copy's one Durable Object (controllers/change-feed.ts),
// which keeps a version per topic and tells every connected client when one
// moves. This is how the rest of the Worker reaches it: raise the topics a
// write changed, read the versions, or hand a client's socket over.
import { AppError } from "../errors.ts";
import { ChangeVersionsSchema, type ChangeTopic, type ChangeVersions } from "../models/changes.ts";

/** The one feed per copy: every client of this back office shares it. */
const FEED_NAME = "owner";

/** The paths the feed object answers, on an address that never leaves the Worker. */
export const FEED_PATHS = { bump: "/bump", versions: "/versions", connect: "/connect" } as const;
const FEED_ORIGIN = "https://change-feed.internal";

export interface ChangeFeed {
  /** Raises the topics a write changed and tells every connected client. */
  bump(topics: readonly ChangeTopic[]): Promise<void>;
  /** Each topic's version now. */
  versions(): Promise<ChangeVersions>;
  /** Hands a client's WebSocket upgrade to the feed; the answer is the 101 with the socket. */
  connect(): Promise<Response>;
}

/** The feed, or null when this copy was deployed without its binding (it then works as before, without pushes). */
export function changeFeed(namespace: DurableObjectNamespace | undefined): ChangeFeed | null {
  if (!namespace) return null;
  const stub = () => namespace.get(namespace.idFromName(FEED_NAME));
  return {
    async bump(topics) {
      const response = await stub().fetch(`${FEED_ORIGIN}${FEED_PATHS.bump}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ topics }),
      });
      if (!response.ok) throw new AppError("unavailable", "The change feed didn't take the change.");
    },
    async versions() {
      const response = await stub().fetch(`${FEED_ORIGIN}${FEED_PATHS.versions}`);
      if (!response.ok) throw new AppError("unavailable", "The change feed didn't answer.");
      const parsed = ChangeVersionsSchema.safeParse(await response.json());
      if (!parsed.success) throw new AppError("unavailable", "The change feed answered in a shape this Worker can't read.");
      return parsed.data;
    },
    connect() {
      return stub().fetch(`${FEED_ORIGIN}${FEED_PATHS.connect}`, { headers: { upgrade: "websocket" } });
    },
  };
}
