// What changed, as clients see it: a few topics, each with a version that goes
// up whenever a write touches it. Clients hold one socket to the back office
// (GET /v1/changes) and reload only the topics whose version moved, instead of
// asking "what's new?" on a timer. The versions say nothing about content:
// only that something under a topic was written.
import { z } from "zod";

/** Every topic a write can change. Each write operation declares the ones it touches (`changes` on `op.define`). */
export const CHANGE_TOPICS = [
  "runs",
  "inbox",
  "briefs",
  "memory",
  "agents",
  "integrations",
  "exchanges",
  "spend",
  "connections",
  "settings",
] as const;

export type ChangeTopic = (typeof CHANGE_TOPICS)[number];

export const ChangeTopicSchema = z.enum(CHANGE_TOPICS);

/** Each topic's version: a count of the writes that touched it. A topic never written yet is absent (version 0). */
export type ChangeVersions = Partial<Record<ChangeTopic, number>>;

export const ChangeVersionsSchema = z.partialRecord(ChangeTopicSchema, z.number().int().nonnegative());

/** What the socket sends: the versions when it opens, then again after every write. */
export const ChangeMessageSchema = z.object({ versions: ChangeVersionsSchema });
export type ChangeMessage = z.infer<typeof ChangeMessageSchema>;

/** What a bump asks the feed to raise: one or more distinct topics. */
export const BumpSchema = z.object({ topics: z.array(ChangeTopicSchema).min(1).max(CHANGE_TOPICS.length) });

/** The versions after a write that touched `topics`. */
export function bumped(versions: ChangeVersions, topics: readonly ChangeTopic[]): ChangeVersions {
  const next: ChangeVersions = { ...versions };
  for (const topic of new Set(topics)) next[topic] = (next[topic] ?? 0) + 1;
  return next;
}

/** The topics whose version differs between what a client last saw and now. */
export function movedTopics(seen: ChangeVersions, now: ChangeVersions): ChangeTopic[] {
  return CHANGE_TOPICS.filter((topic) => (seen[topic] ?? 0) !== (now[topic] ?? 0));
}
