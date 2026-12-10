// How an agent report reads as a GitHub issue: the pure parts of the
// agent-reports sync (scripts/agent-reports.ts), tested in
// tests/agent-reports.test.ts on synthetic items. The relay's text is scrubbed
// again here with the Worker's own scrubber, because anyone can POST to the
// relay: an issue never trusts that a copy scrubbed it first. The report is
// then published inside a fenced code block whose fence is longer than any
// backtick run in it, so nothing in it renders: no mention pings, no link,
// reference, image or HTML works, and no report can forge the footer, the
// metadata table or the hidden markers below. Placeholders such as <path>
// read as written inside the fence.
import { z } from "zod";
import {
  FEEDBACK_AREAS,
  FEEDBACK_HARNESSES,
  FEEDBACK_KINDS,
  FEEDBACK_SOURCES,
  scrubBody,
  scrubTitle,
} from "../../worker/src/models/feedback.ts";

/** One pending item as the relay lists it: reports with the same text folded together, with their count. */
export const PendingItem = z.object({
  id: z.uuid(),
  kind: z.enum(FEEDBACK_KINDS),
  area: z.enum(FEEDBACK_AREAS),
  source: z.enum(FEEDBACK_SOURCES),
  harness: z.enum(FEEDBACK_HARNESSES),
  title: z.string().max(1000),
  body: z.string().max(20_000),
  versions: z.array(z.string().max(40)).max(200),
  count: z.number().int().min(1),
  firstAt: z.string().max(40),
  lastAt: z.string().max(40),
  issueNumber: z.number().int().positive().nullable(),
  filedCount: z.number().int().min(0),
});
export type PendingItem = z.infer<typeof PendingItem>;

export const PendingList = z.object({ items: z.array(PendingItem).max(500) });

/** The label every agent report carries; the kind is the other. */
export const REPORT_LABEL = "agent-report";

const META_OPEN = "<!-- agent-report-meta -->";
const META_CLOSE = "<!-- /agent-report-meta -->";
const marker = (id: string) => `<!-- agent-report:${id} -->`;

/** Text from the relay scrubbed again, keeping only links and references into `repository` (the one the issue is on). */
export const issueText = (text: string, repository: string) => scrubBody(text, { repository });

/** The issue title: scrubbed again (GitHub shows titles as plain text and never pings from them). */
export const issueTitle = (title: string, repository: string) => scrubTitle(title, { repository });

/** Text in a fenced code block that nothing inside can close: the fence is longer than its longest backtick run. */
export function fenced(text: string): string {
  const longest = Math.max(0, ...Array.from(text.matchAll(/`+/g), (m) => m[0].length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return [`${fence}text`, text, fence].join("\n");
}

const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const day = (iso: string) => /^\d{4}-\d{2}-\d{2}/.exec(iso)?.[0] ?? "unknown";

/** The metadata block, between its own hidden markers so a later sync can replace it in place. */
export function metadataBlock(item: PendingItem): string {
  const versions = item.versions.filter((v) => VERSION.test(v));
  return [
    META_OPEN,
    "| | |",
    "| --- | --- |",
    `| Kind | ${item.kind} |`,
    `| Area | ${item.area} |`,
    `| Source | ${item.source} |`,
    `| Harness | ${item.harness} |`,
    `| Versions | ${versions.length ? versions.join(", ") : "unknown"} |`,
    `| Reports | ${item.count} |`,
    `| First seen | ${day(item.firstAt)} |`,
    `| Last seen | ${day(item.lastAt)} |`,
    META_CLOSE,
  ].join("\n");
}

/** A new issue's body: the report, a note on where it came from, the metadata block and the hidden id marker. */
export function issueBody(item: PendingItem, repository: string): string {
  const text = issueText(item.body, repository);
  return [
    text ? fenced(text) : "_No details given._",
    "",
    "---",
    "",
    "_Filed automatically from an agent-economy copy's agent report. The text was scrubbed of paths, addresses, ids and secrets before it was published._",
    "",
    metadataBlock(item),
    "",
    marker(item.id),
  ].join("\n");
}

/**
 * An existing issue's body with its metadata block brought up to date (count, versions, last seen). A body whose
 * block was edited away gets a fresh one at the end; nothing else in it changes.
 */
export function updatedIssueBody(existing: string, item: PendingItem): string {
  // The last marker is the real one: a report's text comes before the block, so a marker forged in it can't take its place.
  const start = existing.lastIndexOf(META_OPEN);
  const end = existing.indexOf(META_CLOSE, start);
  if (start >= 0 && end > start) return `${existing.slice(0, start)}${metadataBlock(item)}${existing.slice(end + META_CLOSE.length)}`;
  return `${existing.trimEnd()}\n\n${metadataBlock(item)}`;
}

/** What the sync does with one pending item. */
export type Plan = { action: "open" } | { action: "update"; issueNumber: number } | { action: "skip" };

export function planFor(item: PendingItem): Plan {
  if (item.issueNumber === null) return { action: "open" };
  return item.count > item.filedCount ? { action: "update", issueNumber: item.issueNumber } : { action: "skip" };
}
