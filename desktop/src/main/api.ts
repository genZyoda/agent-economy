// Reads from the owner's back office (built in) and the optional planner
// connector, and the one write the app makes: quick-add (and completing a
// planner item) when the owner granted that planner write access. The back
// office is read-only here: its token is mirror:read, and deciding inbox
// items or runs is session-only on the server, so this app can never approve
// anything. Nothing here calls a model.
import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { z } from "zod";
import { emptyCatchUp, linkLabel, mentionedTargets, type MissedRun, type Produced } from "../shared/catchup.ts";
import { addDays } from "../shared/dates.ts";
import { sourceOrder } from "../shared/catalog.ts";
import { AGENTS, PLANNER, type Snapshot, type SourceStatus } from "../shared/model.ts";
import {
  BriefSchema,
  DueRoutineSchema,
  InboxItemSchema,
  mapBackOffice,
  mapPlanner,
  missedRuns,
  parseList,
  parsePlannerItems,
  RunSchema,
  type BackOfficeInput,
} from "../shared/sources.ts";
import { fetchGitHub, GhError, type GhRunner } from "./github.ts";
import type { Grant } from "./oauth.ts";

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, path: string) {
    super(`${path} answered ${status}`);
    this.status = status;
  }
}

const TIMEOUT_MS = 15_000;

async function call(grant: Grant, path: string, init?: RequestInit): Promise<unknown> {
  const url = `${grant.resource.replace(/\/$/, "")}${path}`;
  const res = await fetch(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { Accept: "application/json", Authorization: `Bearer ${grant.accessToken}`, ...init?.headers },
  });
  if (!res.ok) throw new HttpError(res.status, path.split("?")[0] ?? path);
  return res.status === 204 ? null : res.json();
}

const listOf = (key: string) => z.object({ [key]: z.array(z.unknown()) }).passthrough();

async function pages(grant: Grant, path: string, key: string, max = 5): Promise<unknown[]> {
  const out: unknown[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < max; i++) {
    const sep = path.includes("?") ? "&" : "?";
    const body = await call(grant, cursor ? `${path}${sep}cursor=${encodeURIComponent(cursor)}` : path);
    const parsed = listOf(key).safeParse(body);
    if (!parsed.success) break;
    out.push(...(parsed.data[key] ?? []));
    const next = z.object({ nextCursor: z.string().nullable().optional(), cursor: z.string().optional() }).safeParse(body);
    cursor = next.success ? (next.data.nextCursor ?? next.data.cursor ?? null) : null;
    if (!cursor) break;
  }
  return out;
}

export function describeError(e: unknown): SourceStatus {
  if (e instanceof HttpError && (e.status === 401 || e.status === 403)) return { state: "signed-out", message: "Sign in again" };
  if (e instanceof Error && e.name === "TimeoutError") return { state: "error", message: "Timed out" };
  return { state: "error", message: e instanceof HttpError ? `Answered ${e.status}` : "Can't reach it right now" };
}

export async function fetchPlanner(grant: Grant, day: string) {
  const dated = await pages(grant, `/items?from=${addDays(day, -60)}&to=${addDays(day, 2)}&status=open&limit=200`, "items");
  const inbox = await pages(grant, `/items?list=inbox&status=open&limit=200`, "items", 2);
  const seen = new Set<string>();
  return parsePlannerItems([...dated, ...inbox]).filter((it) => !seen.has(it.id) && seen.add(it.id));
}

export async function fetchBackOffice(grant: Grant, now: Date): Promise<{ input: BackOfficeInput; queueBrief: SourceStatus }> {
  const since = new Date(now.getTime() - 36 * 3_600_000).toISOString();
  const [decisions, finished, inbox, due, briefs] = await Promise.all([
    pages(grant, "/mirror/runs?openDecisions=true&limit=50", "runs", 2),
    // The newest runs of every status, newest started first: today's finished
    // jobs for the tally, and everything "What you missed" shows.
    pages(grant, "/mirror/runs?limit=200", "runs", 1),
    pages(grant, "/mirror/inbox?status=pending&limit=100", "items", 2),
    call(grant, "/mirror/due").then((b) => z.object({ routines: z.array(z.unknown()) }).parse(b).routines),
    pages(grant, `/mirror/briefs?since=${encodeURIComponent(since)}&limit=100`, "briefs", 2),
  ]);
  return {
    input: {
      decisions: parseList(RunSchema, decisions),
      finished: parseList(RunSchema, finished),
      inbox: parseList(InboxItemSchema, inbox),
      due: parseList(DueRoutineSchema, due),
      briefs: parseList(BriefSchema, briefs),
    },
    queueBrief: { state: "ok" },
  };
}

/**
 * The real location of a path a run mentioned, if it exists and, with every
 * symlink followed, is inside the home folder. Otherwise undefined.
 */
export function insideHome(raw: string, home = homedir()): string | undefined {
  const abs = resolve(raw.startsWith("~/") ? join(home, raw.slice(2)) : raw);
  if (!existsSync(abs)) return undefined;
  const real = realpathSync(abs);
  const realHome = realpathSync(home);
  return real.startsWith(realHome + sep) ? real : undefined;
}

/**
 * Files, folders and links the runs mention, for "What you missed". Paths
 * count only inside the owner's home folder (symlinks followed) and only if
 * they exist now; links only if they are web addresses. The window only ever
 * reveals a path in Finder, so an app bundle (a folder to the file system)
 * is shown, never launched.
 */
export function producedBy(runs: readonly { job: string; at: string; text: string }[], home = homedir()): Produced[] {
  const out: Produced[] = [];
  for (const r of runs) {
    const { urls, paths } = mentionedTargets(r.text);
    for (const raw of paths) {
      const abs = insideHome(raw, home);
      if (!abs) continue;
      const folder = statSync(abs).isDirectory() && !/\.[A-Za-z0-9]+$/.test(abs);
      out.push({ kind: folder ? "folder" : "file", label: basename(abs), target: abs, at: r.at, job: r.job });
    }
    for (const url of urls) out.push({ kind: "link", label: linkLabel(url), target: url, at: r.at, job: r.job });
  }
  return out;
}

export interface Sources {
  backOffice?: Grant;
  backOfficeOrigin?: string;
  /** The optional planner connector: its REST resource and the page to open. */
  planner?: Grant;
  plannerApi?: string;
  plannerPage?: string;
  /** The GitHub CLI, when the owner keeps GitHub on; undefined when off or not installed. */
  gh?: GhRunner;
  githubOff?: boolean;
  /** How far back GitHub is read: the earlier of the last look and the start of yesterday. */
  catchUpSince: string;
}

export async function buildSnapshot(src: Sources, day: string, now: Date): Promise<Snapshot> {
  const approvalPageUrl = src.backOfficeOrigin ? `${src.backOfficeOrigin.replace(/\/$/, "")}/` : undefined;
  const plannerOn = !!src.plannerApi;
  const snap: Snapshot = {
    day,
    asOf: now.toISOString(),
    items: [],
    events: [],
    tallies: { jobsDone: 0, toRead: 0, fyi: [] },
    status: {
      backOffice: src.backOfficeOrigin
        ? { state: "signed-out", message: "Not signed in" }
        : { state: "unavailable", message: "Not set up" },
      queueBrief: { state: "unavailable", message: "No queue brief from your agents yet" },
      connectors: plannerOn ? { [PLANNER]: { state: "signed-out", message: "Not signed in" } } : {},
    },
    sources: [AGENTS, ...(plannerOn ? [PLANNER] : [])],
    approvalPageUrl,
    plannerUrl: src.plannerPage || undefined,
    catchUp: emptyCatchUp(),
  };
  snap.catchUp.github = src.githubOff
    ? { state: "unavailable", message: "Off" }
    : { state: "unavailable", message: "Install the GitHub CLI (gh) to see pull requests" };
  await Promise.all([
    (async () => {
      if (!src.planner || !plannerOn) return;
      try {
        const mapped = mapPlanner(await fetchPlanner(src.planner, day), day, src.plannerPage || undefined);
        snap.items.push(...mapped.items);
        snap.events.push(...mapped.events);
        snap.status.connectors[PLANNER] = { state: "ok" };
      } catch (e) {
        snap.status.connectors[PLANNER] = describeError(e);
      }
    })(),
    (async () => {
      if (!src.backOffice) return;
      try {
        const { input } = await fetchBackOffice(src.backOffice, now);
        const mapped = mapBackOffice(input, day, now, approvalPageUrl);
        const byId = new Map<string, MissedRun>();
        for (const r of missedRuns([...input.finished, ...input.decisions])) byId.set(r.id, r);
        snap.catchUp.runs = [...byId.values()];
        snap.catchUp.inboxPending = input.inbox.filter((i) => i.status === "pending").length;
        snap.catchUp.produced = producedBy(
          [...input.finished].map((r) => ({
            job: r.job || r.agent,
            at: r.finishedAt ?? r.updatedAt,
            text: `${r.summary}\n${r.needsDecision}`,
          })),
        );
        snap.items.push(...mapped.items);
        snap.events.push(...mapped.events);
        snap.tallies = mapped.tallies;
        snap.status.backOffice = { state: "ok" };
        if (mapped.queueBriefFound) snap.status.queueBrief = { state: "ok" };
      } catch (e) {
        snap.status.backOffice = describeError(e);
      }
    })(),
    (async () => {
      if (!src.gh) return;
      try {
        const gh = await fetchGitHub(src.gh, src.catchUpSince);
        snap.catchUp.pulls = gh.pulls;
        snap.catchUp.merges = gh.merges;
        snap.catchUp.deploys = gh.deploys;
        snap.catchUp.github = { state: "ok" };
      } catch (e) {
        snap.catchUp.github = {
          state: e instanceof GhError && e.signedOut ? "signed-out" : "error",
          message: e instanceof GhError ? e.message : "Couldn't read GitHub",
        };
      }
    })(),
  ]);
  return finishSnapshot(snap);
}

/** Sorts the day and lists every source with something to show, for the rail. */
export function finishSnapshot(snap: Snapshot): Snapshot {
  snap.events.sort((a, b) => a.time.localeCompare(b.time));
  const seen = new Set(snap.sources);
  for (const s of [...snap.items.map((i) => i.source), ...snap.events.map((e) => e.source), ...snap.tallies.fyi.map((f) => f.source)])
    seen.add(s);
  snap.sources = [...seen].sort(sourceOrder);
  return snap;
}

export function canWritePlanner(grant: Grant | undefined): boolean {
  return !!grant?.scopes.includes("planner:write");
}

export async function addPlannerItem(grant: Grant, item: { key: string; title: string; date: string | null }): Promise<void> {
  await call(grant, "/items", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": item.key },
    body: JSON.stringify({ title: item.title, kind: "task", date: item.date }),
  });
}

export async function completePlannerItem(grant: Grant, id: string, version: number): Promise<void> {
  await call(grant, `/items/${encodeURIComponent(id)}/status`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ done: true, expectedVersion: version }),
  });
}
