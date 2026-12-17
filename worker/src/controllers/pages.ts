// Page adapter: the login form, login links, sign-out, the approval page at
// `/` (the React app in web/: its shell, its bundled assets and the one JSON
// read it renders, `GET /v1/pages/front`), each department's page at
// `/departments/<name>` and the memory history at `/history` (server-rendered
// HTML, no scripts). Thin like every controller: it authenticates, checks the
// Origin of every form post, runs operations through the guarded executor
// with the session's actor, and renders the result. The front page's buttons
// call the generated /v1 routes, where deciding (mirror.decideInbox,
// mirror.decideRun) accepts this session with an Origin of this Worker, or
// Life Journey's pass (worker/src/auth/app-pass.ts); no other token or key can
// decide (the owner-enabled decide_inbox and answer_run MCP tools are the one
// other way to decide inbox items and answer runs).
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { z } from "zod";
import { AppError, executeOperation, type Actor, type AnyObject, type Operation, type Registry } from "../ops/core.ts";
import { consumeLoginLink, verifyOwnerKey } from "../auth/owner-key.ts";
import { createSession, deleteSession, sessionActor, sessionOwner, setCookie, SESSION_SECONDS } from "../auth/session.ts";
import { OWNER_ID, type Env } from "../env.ts";
import { MAX_RUN_IDS, listAgents, listInbox, listMemories, listRuns, metrics } from "../services/mirror.ts";
import {
  BRIEF_WINDOW_MS,
  decisionError,
  logFilter,
  RECENT_RUNS,
  TODAYS_BRIEF_READ,
  todaysBriefs,
  referencedMemories,
  pageTimeZone,
  TIME_ZONE_HEADER,
  timeZoneOrUtc,
} from "../models/approval.ts";
import { DAY_MS } from "../models/screens.ts";
import { frontPageView, type FrontPageInput, type Loaded } from "../models/front-page.ts";
import { morePageView, type MorePageInput } from "../models/more-page.ts";
import { viewPageView } from "../models/view-page.ts";
import { listViews, readView } from "../services/views.ts";
import { listBriefs, listRecentReactions } from "../services/briefs.ts";
import { listExchanges } from "../services/departments.ts";
import { HISTORY_PAGE, historySince, historyWindow, MEMORY_MODES, type MemoryMode } from "../models/memory-changes.ts";
import {
  getMemoryMode,
  listDefinitionChanges,
  listMemoryChanges,
  setMemoryMode,
  undoDefinitionChange,
  undoMemoryChange,
} from "../services/memory-changes.ts";
import { listMemoryLog } from "../services/memory-log.ts";
import { endCost, saveCost, spendSummary } from "../services/spend.ts";
import { CADENCES, COST_KINDS, isMonth, monthOf } from "../models/spend.ts";
import { spendPage, type SpendPageData } from "../views/spend-page.ts";
import { departmentPage } from "../views/department-page.ts";
import { listConnections } from "../services/connections.ts";
import type { InboxItem, Memory, MemoryLogOp, Run } from "../models/mirror.ts";
import { historyHref, historyPage, type HistoryPageData } from "../views/history-page.ts";
import { llmsTxt } from "../views/llms-txt.ts";
import { loginPage } from "../views/login-page.ts";
import { APP_CSP, messagePage, pageHeaders } from "../views/html.ts";
import { reportError } from "../observability.ts";
import type { AppEnv, RequestBindings } from "./http.ts";
import { changeAnnouncer } from "./change-feed.ts";
import type { Repos } from "../repos.ts";

const redirect = (location: string, ...cookies: string[]) => {
  const headers = new Headers({ Location: location });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(null, { status: 303, headers });
};

const html = (body: string, status = 200) => new Response(body, { status, headers: pageHeaders() });

/** Where the owner lands after signing in: the approval page, or an OAuth consent in progress. Never another site. */
export function safeReturnTo(env: Pick<Env, "ORIGIN">, value: string | null | undefined): string {
  if (value?.startsWith("/authorize?") && value.length < 4000) {
    const url = new URL(value, env.ORIGIN);
    if (url.origin === env.ORIGIN && url.pathname === "/authorize") return url.pathname + url.search;
  }
  return "/";
}

/** Form posts must come from this Worker's own pages. */
const fromThisSite = (c: Context<AppEnv>) => c.req.header("origin") === c.env.ORIGIN;

async function formOf(c: Context<AppEnv>): Promise<FormData | null> {
  try {
    return await c.req.raw.formData();
  } catch {
    return null;
  }
}

const field = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
};

const DONE: Readonly<Record<string, string>> = {
  undone: "Undone. The memory is back as it was before that change.",
  "department-undone": "Undone. The department is back as it was before that change.",
  "memory-auto":
    "Memory, persona and department changes now apply at once. Review them in the history; anything already in your inbox still waits for you.",
  "memory-approve": "Memory changes now wait for your approval in the inbox.",
  "cost-added": "Added. It counts in every month it runs.",
  "cost-ended": "Ended today. Earlier months still count it.",
  "cost-removed": "Removed from every month.",
};

/** JSON for the front page: never cached, never sniffed. */
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });

/** The bundled front page's files: hashed names under /assets/, nothing else from the build. */
const ASSET_PATH = /^\/assets\/[A-Za-z0-9_.-]{1,200}$/;
/** What the build puts there: the script, the stylesheet and the page's two typefaces. */
const ASSET_TYPES = [
  [".js", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".woff2", "font/woff2"],
] as const;

// How many of the last day's memory changes the front page lists; the history page has the rest.
const FRONT_CHANGES = 20;

// How many pages of memories the approval page reads to show what pending proposals change.
const MEMORY_PAGES = 10;

export function mountPages(registry: Registry<Repos>, repos: (env: Env) => (actor: Actor) => Repos) {
  const run = async <I extends AnyObject, O extends z.ZodType>(
    env: Env | RequestBindings,
    actor: Actor,
    op: Operation<Repos, I, O>,
    input: z.input<I>,
  ) =>
    executeOperation(registry, op, {
      actor,
      transport: "http",
      input,
      repos: repos(env),
      changed: "ctx" in env ? changeAnnouncer(env, env.ctx) : undefined,
    });

  const load = async <T>(work: () => Promise<T>, failure: string): Promise<Loaded<T>> => {
    try {
      return { ok: true, value: await work() };
    } catch (error) {
      const reported = reportError(error, "pages.load");
      return { ok: false, message: `${failure} ${reported.message}` };
    }
  };

  /** The current text of the memories pending proposals would pin, change or forget. */
  const lookupMemories = async (env: Env, actor: Actor, items: readonly InboxItem[]) => {
    const { ids, namespaces } = referencedMemories(items);
    const found = new Map<string, Memory>();
    if (!ids.length) return { found, failed: false };
    const wanted = new Set(ids);
    try {
      let cursor: string | undefined;
      for (let pageNumber = 0; pageNumber < MEMORY_PAGES; pageNumber++) {
        const result = await run(env, actor, listMemories, { namespaces, limit: 200, cursor });
        for (const memory of result.memories) if (wanted.has(memory.id)) found.set(memory.id, memory);
        cursor = result.nextCursor ?? undefined;
        if (!cursor || found.size === wanted.size) return { found, failed: false };
      }
      return { found, failed: found.size < wanted.size };
    } catch (error) {
      reportError(error, "pages.memories");
      return { found, failed: true };
    }
  };

  /** Runs by id, a few reads at most; none when they can't be loaded, since what uses them works without. */
  const lookupRuns = async (env: Env, actor: Actor, wanted: readonly string[]): Promise<Run[]> => {
    const ids = [...new Set(wanted.filter(Boolean))];
    const found: Run[] = [];
    try {
      for (let at = 0; at < ids.length; at += MAX_RUN_IDS)
        found.push(...(await run(env, actor, listRuns, { ids: ids.slice(at, at + MAX_RUN_IDS), limit: MAX_RUN_IDS })).runs);
    } catch (error) {
      reportError(error, "pages.briefRuns");
    }
    return found;
  };

  /** The thread of the run each proposal came from, in one read; none when it can't be loaded, since the cards work without it. */
  const lookupThreads = async (env: Env, actor: Actor, items: readonly InboxItem[]): Promise<ReadonlyMap<string, string>> => {
    const ids = [...new Set(items.map((item) => item.runId).filter((id): id is string => Boolean(id)))];
    if (!ids.length) return new Map();
    try {
      const threads = new Map<string, string>();
      for (let at = 0; at < ids.length; at += MAX_RUN_IDS) {
        const { runs } = await run(env, actor, listRuns, { ids: ids.slice(at, at + MAX_RUN_IDS), limit: MAX_RUN_IDS });
        for (const r of runs) if (r.threadUrl) threads.set(r.id, r.threadUrl);
      }
      return threads;
    } catch (error) {
      reportError(error, "pages.proposalThreads");
      return new Map();
    }
  };

  /** The pending proposals, then the memories they would change and the threads they came from. */
  const loadInbox = async (env: Env, actor: Actor) => {
    const inbox = await load(
      async () => (await run(env, actor, listInbox, { status: "pending", limit: 200 })).items,
      "Couldn't load the inbox.",
    );
    const items = inbox.ok ? inbox.value : [];
    const [memories, proposalThreads] = await Promise.all([lookupMemories(env, actor, items), lookupThreads(env, actor, items)]);
    return { inbox, memories, proposalThreads };
  };

  const loadMode = (env: Env, actor: Actor): Promise<Loaded<MemoryMode>> =>
    load(async () => (await run(env, actor, getMemoryMode, {})).mode, "Couldn't load this setting.");

  const renderHistory = async (
    env: Env,
    actor: Actor,
    view: { days?: string; after?: string; departmentsAfter?: string } & Pick<HistoryPageData, "notice" | "failed">,
    status = 200,
  ) => {
    const days = historyWindow(view.days);
    const now = new Date().toISOString();
    const since = historySince(now, days);
    const [changes, definitions, mode, departments] = await Promise.all([
      load(
        () => run(env, actor, listMemoryChanges, { since, limit: HISTORY_PAGE, cursor: view.after || undefined }),
        "Couldn't load the history.",
      ),
      load(
        () => run(env, actor, listDefinitionChanges, { since, limit: HISTORY_PAGE, cursor: view.departmentsAfter || undefined }),
        "Couldn't load the department changes.",
      ),
      loadMode(env, actor),
      load(async () => (await run(env, actor, listAgents, {})).agents, ""),
    ]);
    const agents = departments.ok ? departments.value : undefined;
    const { notice, failed } = view;
    return html(
      historyPage({
        days,
        changes,
        definitions,
        cursors: { after: view.after || undefined, departmentsAfter: view.departmentsAfter || undefined },
        mode,
        agents,
        now,
        timeZone: timeZoneOrUtc(env.TIME_ZONE),
        notice,
        failed,
      }),
      status,
    );
  };

  /** A form on the history page: undoing a change, or the memory setting. A failure shows the history with the reason. */
  const reviewMemory = async (c: Context<AppEnv>, perform: (actor: Actor, form: FormData) => Promise<string>, changeId?: string) => {
    if (!fromThisSite(c)) return messagePage("That request was refused", "This can only be done from the approval page.", 403);
    const owner = await sessionOwner(c.req.raw, c.env);
    if (!owner) return redirect("/login");
    const form = await formOf(c);
    if (!form) return messagePage("That request was refused", "Send the form from the approval page.", 400);
    const actor = sessionActor(owner);
    try {
      return redirect(await perform(actor, form));
    } catch (error) {
      const failure = reportError(error, "pages.memory");
      // A conflict says what happened to the memory since; the other failures get the page's usual words.
      const message = failure.code === "conflict" ? failure.message : decisionError(failure).message;
      return renderHistory(c.env, actor, { days: "30", failed: { message, changeId } }, failure.status);
    }
  };

  /** Everything the owner page shows, read at once: one after another, each part adds a full round trip to D1 to the owner's wait. */
  const loadFront = async (env: Env, actor: Actor, timeZone: string): Promise<FrontPageInput> => {
    const now = new Date();
    const briefsSince = new Date(now.getTime() - BRIEF_WINDOW_MS).toISOString();
    const dayAgo = new Date(now.getTime() - DAY_MS).toISOString();
    const [
      runs,
      answered,
      recent,
      todays,
      queue,
      reacted,
      { inbox, memories, proposalThreads },
      definitions,
      departments,
      mode,
      changed,
      views,
    ] = await Promise.all([
      load(
        async () => (await run(env, actor, listRuns, { openDecisions: true, limit: 200 })).runs,
        "Couldn't load the questions waiting on you.",
      ),
      // Questions the owner answered in the last day, newest answered first: under Done until their run finishes.
      // Read by status, so finished runs (which keep their answer) can't fill the page.
      load(async () => {
        const [waiting, picked] = await Promise.all([
          run(env, actor, listRuns, { status: "needs_decision", decidedSince: dayAgo, limit: RECENT_RUNS }),
          run(env, actor, listRuns, { status: "running", decidedSince: dayAgo, limit: RECENT_RUNS }),
        ]);
        return {
          runs: [...waiting.runs, ...picked.runs],
          cut: waiting.nextCursor !== null || picked.nextCursor !== null,
        };
      }, "Couldn't load the questions you answered."),
      // Runs that finished in the last day, by status and by when they finished (a run started last week and
      // answered today belongs in Done), so newer running ones can't crowd them out. Every run on these pages is
      // in the window, so a page with more after it means Done's count is a floor.
      load(async () => {
        const [done, failed] = await Promise.all(
          (["done", "failed"] as const).map((status) => run(env, actor, listRuns, { status, finishedSince: dayAgo, limit: RECENT_RUNS })),
        );
        return { runs: [...done.runs, ...failed.runs], cut: done.nextCursor !== null || failed.nextCursor !== null };
      }, "Couldn't load what your departments finished."),
      // The day's briefs: queue and log briefs are read as lines elsewhere, so they don't take a brief's place.
      load(async () => {
        const { briefs, nextCursor } = await run(env, actor, listBriefs, { since: briefsSince, limit: TODAYS_BRIEF_READ });
        return todaysBriefs(briefs, nextCursor !== null);
      }, "Couldn't load today's briefs."),
      load(
        async () => (await run(env, actor, listBriefs, { kind: "queue", limit: 1 })).briefs[0] ?? null,
        "Couldn't load your agents' queue brief.",
      ),
      // Reactions come after the brief they are about, so those since the window opened cover today's briefs.
      load(async () => (await run(env, actor, listRecentReactions, { since: briefsSince })).reactions, ""),
      loadInbox(env, actor),
      // Department changes from the last day, from their own history, each with Undo.
      load(async () => {
        const { changes, nextCursor } = await run(env, actor, listDefinitionChanges, { since: dayAgo, limit: FRONT_CHANGES });
        return { changes, cut: nextCursor !== null };
      }, "Couldn't load what changed in your departments."),
      load(async () => (await run(env, actor, listAgents, {})).agents, ""),
      loadMode(env, actor),
      load(
        () => run(env, actor, listMemoryChanges, { since: historySince(now.toISOString(), 1), limit: FRONT_CHANGES }),
        "Couldn't load what changed in memory.",
      ),
      load(() => run(env, actor, listViews, {}), ""),
    ]);
    // Each brief's own run, for its job (morning or evening) and thread, whatever else ran since.
    const known = new Set(recent.ok ? recent.value.runs.map((r) => r.id) : []);
    const briefRuns = await lookupRuns(env, actor, todays.ok ? todays.value.briefs.map((b) => b.runId).filter((id) => !known.has(id)) : []);
    return {
      runs,
      answered: answered.ok ? { ok: true, value: answered.value.runs } : answered,
      answeredCut: answered.ok && answered.value.cut,
      recentRuns: recent.ok ? { ok: true, value: [...recent.value.runs, ...briefRuns] } : recent,
      finishedCut: recent.ok && recent.value.cut,
      briefs: todays.ok ? { ok: true, value: todays.value.briefs } : todays,
      briefsCut: todays.ok && todays.value.cut,
      queue,
      reactions: reacted.ok ? reacted.value : [],
      now: now.toISOString(),
      inbox,
      definitions: definitions.ok
        ? { changes: { ok: true, value: definitions.value.changes }, cut: definitions.value.cut }
        : { changes: definitions, cut: false },
      memories,
      proposalThreads,
      agents: departments.ok ? departments.value : undefined,
      memory: {
        mode: mode.ok ? mode.value : null,
        changes: changed.ok ? { ok: true, value: changed.value.changes } : changed,
        cut: changed.ok && changed.value.nextCursor !== null,
      },
      timeZone,
      views: views.ok
        ? [
            ...views.value.views.map((v) => ({ name: v.name, title: v.definition.title, removed: false })),
            ...views.value.removed.map((v) => ({ name: v.name, title: v.title, removed: true })),
          ]
        : [],
    };
  };

  /** Everything the More page shows, read at once. */
  const loadMore = async (env: Env, actor: Actor, logOp: MemoryLogOp | undefined, timeZone: string): Promise<MorePageInput> => {
    const now = new Date();
    const [recent, { inbox, memories, proposalThreads }, departments, exchanges, memoryLog, health, connections, mode, spend] =
      await Promise.all([
        load(() => run(env, actor, listRuns, { limit: RECENT_RUNS }), "Couldn't load this week's runs."),
        loadInbox(env, actor),
        load(async () => (await run(env, actor, listAgents, {})).agents, "Couldn't load the departments."),
        load(async () => (await run(env, actor, listExchanges, { limit: 10 })).exchanges, "Couldn't load the exchanges."),
        load(async () => (await run(env, actor, listMemoryLog, { op: logOp, limit: 30 })).entries, "Couldn't load the memory log."),
        load(() => run(env, actor, metrics, { coverage: false }), ""),
        load(async () => (await run(env, actor, listConnections, {})).connections, "Couldn't load connections."),
        loadMode(env, actor),
        load(() => run(env, actor, spendSummary, { departments: false }), ""),
      ]);
    return {
      now: now.toISOString(),
      recentRuns: recent.ok ? { ok: true, value: recent.value.runs } : recent,
      recentRunsCut: recent.ok && recent.value.nextCursor !== null,
      inbox,
      memories,
      proposalThreads,
      agents: departments.ok ? departments.value : undefined,
      departments,
      exchanges,
      memoryLog,
      logOp,
      metrics: health,
      connections,
      mode: mode.ok ? mode.value : null,
      spend,
      timeZone,
    };
  };

  /** One of the bundled front page's files, as the build wrote it. */
  const asset = async (env: Env, path: string) => {
    if (!env.ASSETS) return null;
    const response = await env.ASSETS.fetch(new Request(new URL(path, env.ORIGIN)));
    return response.ok ? response : null;
  };

  const renderSpend = async (env: Env, actor: Actor, view: { month?: string } & Pick<SpendPageData, "notice" | "failed">, status = 200) => {
    const current = monthOf(new Date().toISOString());
    const month = view.month && isMonth(view.month) && view.month <= current ? view.month : current;
    const summary = await load(() => run(env, actor, spendSummary, { month }), "Couldn't load what your agents cost.");
    return html(spendPage({ summary, month, current, notice: view.notice, failed: view.failed }), status);
  };

  /** A form on the spend page; a failure shows the page again with the reason by the costs. */
  const changeCost = async (c: Context<AppEnv>, perform: (actor: Actor, form: FormData) => Promise<string>) => {
    if (!fromThisSite(c)) return messagePage("That request was refused", "This can only be done from the spend page.", 403);
    const owner = await sessionOwner(c.req.raw, c.env);
    if (!owner) return redirect("/login");
    const form = await formOf(c);
    if (!form) return messagePage("That request was refused", "Send the form from the spend page.", 400);
    const actor = sessionActor(owner);
    try {
      return redirect(`/spend?done=${await perform(actor, form)}#costs`);
    } catch (error) {
      const failure = reportError(error, "pages.spend");
      return renderSpend(c.env, actor, { failed: decisionError(failure).message }, failure.status);
    }
  };

  return (app: OpenAPIHono<AppEnv>) => {
    // The owner page and its More page: the React app's shell, for the signed-in owner only. It loads its script and
    // stylesheet from /assets/ and its data from /v1/pages/front or /v1/pages/more; the CSP lets it run nothing else.
    const shell = async (c: Context<AppEnv>) => {
      const owner = await sessionOwner(c.req.raw, c.env);
      if (!owner) return redirect("/login");
      const built = await asset(c.env, "/");
      if (!built)
        return messagePage("The page isn't built", "This copy was deployed without its front page. Run npm run deploy again.", 503);
      return new Response(built.body, { headers: pageHeaders(APP_CSP) });
    };
    app.get("/", shell);
    app.get("/more", shell);
    app.get("/views/:name", shell);

    // The front page's bundled script, stylesheet and fonts. Hashed names, so a deploy never serves a stale copy.
    app.get("/assets/:file", async (c) => {
      const path = new URL(c.req.url).pathname;
      const file = ASSET_PATH.test(path) ? await asset(c.env, path) : null;
      if (!file) return new AppError("not_found").toResponse();
      const type = ASSET_TYPES.find(([ending]) => path.endsWith(ending))?.[1];
      if (!type) return new AppError("not_found").toResponse();
      return new Response(file.body, { headers: { "Content-Type": type, "Cache-Control": "public, max-age=31536000, immutable" } });
    });

    // What the owner page and its More page show, as data. The approval-page session only: no token or key reads them.
    const pageOwner = async (c: Context<AppEnv>) => {
      if (c.req.header("authorization") !== undefined)
        return new AppError("unauthenticated", "Only the approval page's session reads the front page.").toResponse();
      const owner = await sessionOwner(c.req.raw, c.env);
      return owner ?? new AppError("unauthenticated", "Your session ended. Sign in again.").toResponse();
    };
    app.get("/v1/pages/front", async (c) => {
      const owner = await pageOwner(c);
      if (owner instanceof Response) return owner;
      return json(
        frontPageView(await loadFront(c.env, sessionActor(owner), pageTimeZone(c.env.TIME_ZONE, c.req.header(TIME_ZONE_HEADER)))),
      );
    });
    app.get("/v1/pages/more", async (c) => {
      const owner = await pageOwner(c);
      if (owner instanceof Response) return owner;
      const zone = pageTimeZone(c.env.TIME_ZONE, c.req.header(TIME_ZONE_HEADER));
      return json(morePageView(await loadMore(c.env, sessionActor(owner), logFilter(c.req.query("log")), zone)));
    });

    // One of the owner's own views, drawn from its definition and the records its parts select.
    app.get("/v1/pages/view/:name", async (c) => {
      const owner = await pageOwner(c);
      if (owner instanceof Response) return owner;
      const zone = pageTimeZone(c.env.TIME_ZONE, c.req.header(TIME_ZONE_HEADER));
      try {
        const name = c.req.param("name");
        const read = await run(c.env, sessionActor(owner), readView, { name });
        return json(viewPageView({ ...read, name, timeZone: zone, now: new Date().toISOString() }));
      } catch (error) {
        const failure = reportError(error, "pages.view");
        return failure.toResponse();
      }
    });

    // A department's page: its definition, runs, memory log and exchanges. Read-only, session only.
    app.get("/departments/:name", async (c) => {
      const owner = await sessionOwner(c.req.raw, c.env);
      if (!owner) return redirect("/login");
      const actor = sessionActor(owner);
      const name = c.req.param("name");
      const found = await load(async () => (await run(c.env, actor, listAgents, {})).agents.find((a) => a.name === name), "");
      if (!found.ok) return messagePage("Couldn't load this department", found.message, 503);
      const department = found.value;
      if (!department)
        return messagePage("No such department", "There is no department with that name. Go back to the approval page.", 404);
      const logOp = logFilter(c.req.query("log"));
      const [ranRuns, loggedMemory, exchanges] = await Promise.all([
        load(() => run(c.env, actor, listRuns, { agent: department.name, activity: true, limit: 50 }), "Couldn't load its runs."),
        load(
          () => run(c.env, actor, listMemoryLog, { agent: department.name, op: logOp, memories: true, limit: 50 }),
          "Couldn't load its memory log.",
        ),
        load(
          async () => (await run(c.env, actor, listExchanges, { department: department.name, limit: 50 })).exchanges,
          "Couldn't load its exchanges.",
        ),
      ]);
      return html(
        departmentPage({
          department,
          runs: ranRuns.ok ? { ok: true, value: ranRuns.value.runs } : ranRuns,
          memoryLog: loggedMemory.ok ? { ok: true, value: loggedMemory.value.entries } : loggedMemory,
          exchanges,
          // What the ids in the runs' activity and in the log stand for; each service already redacts private namespaces.
          memories: [
            ...(ranRuns.ok ? (ranRuns.value.memories ?? []) : []),
            ...(loggedMemory.ok ? (loggedMemory.value.memories ?? []) : []),
          ],
          logOp,
          now: new Date().toISOString(),
          timeZone: timeZoneOrUtc(c.env.TIME_ZONE),
        }),
      );
    });

    // What changed in memory, further back than the front page's last day, and the choice of whether changes wait. Session only.
    app.get("/history", async (c) => {
      const owner = await sessionOwner(c.req.raw, c.env);
      if (!owner) return redirect("/login");
      const done = c.req.query("done");
      const notice = done ? DONE[done] : undefined;
      return renderHistory(c.env, sessionActor(owner), {
        days: c.req.query("days"),
        after: c.req.query("after"),
        departmentsAfter: c.req.query("departments_after"),
        notice,
      });
    });

    app.post("/history/:id/undo", (c) => {
      const id = c.req.param("id");
      return reviewMemory(
        c,
        async (actor) => {
          await run(c.env, actor, undoMemoryChange, { id });
          return `/history?days=30&done=undone#change-${encodeURIComponent(id)}`;
        },
        id,
      );
    });

    app.post("/history/departments/:id/undo", (c) => {
      const id = c.req.param("id");
      return reviewMemory(
        c,
        async (actor, form) => {
          await run(c.env, actor, undoDefinitionChange, { id });
          // Back on the same pages of both lists, so the card just undone is on screen.
          const href = historyHref(historyWindow(field(form, "days") || "30"), {
            after: field(form, "after") || undefined,
            departmentsAfter: field(form, "departments_after") || undefined,
          });
          return `${href}&done=department-undone#department-change-${encodeURIComponent(id)}`;
        },
        id,
      );
    });

    app.post("/memory-mode", (c) =>
      reviewMemory(c, async (actor, form) => {
        const mode = MEMORY_MODES.find((m) => m === field(form, "mode"));
        if (!mode) throw AppError.invalid("Choose whether memory changes wait for you.");
        await run(c.env, actor, setMemoryMode, { mode });
        return `/history?done=memory-${mode}#memory-mode`;
      }),
    );

    // What the agents cost, month by month, and the costs the owner entered. Session only.
    app.get("/spend", async (c) => {
      const owner = await sessionOwner(c.req.raw, c.env);
      if (!owner) return redirect("/login");
      const done = c.req.query("done");
      return renderSpend(c.env, sessionActor(owner), { month: c.req.query("month"), notice: done ? DONE[done] : undefined });
    });

    app.post("/spend/costs", (c) =>
      changeCost(c, async (actor, form) => {
        const amount = Number(field(form, "amountUsd").trim().replace(/^\$/, ""));
        if (!field(form, "amountUsd").trim() || !Number.isFinite(amount))
          throw AppError.invalid("Enter what it costs in US dollars, such as 20.");
        const kind = COST_KINDS.find((k) => k === field(form, "kind")) ?? "subscription";
        const cadence = CADENCES.find((k) => k === field(form, "cadence")) ?? "monthly";
        const startedOn = field(form, "startedOn").trim();
        await run(c.env, actor, saveCost, {
          name: field(form, "name"),
          kind,
          cadence,
          amountUsd: amount,
          startedOn: startedOn || undefined,
        });
        return "cost-added";
      }),
    );

    app.post("/spend/costs/:id/end", (c) =>
      changeCost(c, async (actor, form) => {
        const remove = field(form, "how") === "remove";
        await run(c.env, actor, endCost, { id: c.req.param("id"), remove });
        return remove ? "cost-removed" : "cost-ended";
      }),
    );

    app.get("/login", async (c) => {
      const returnTo = safeReturnTo(c.env, c.req.query("returnTo"));
      if (await sessionOwner(c.req.raw, c.env)) return redirect(returnTo);
      return html(loginPage({ returnTo }));
    });

    app.post("/login", async (c) => {
      if (!fromThisSite(c)) return messagePage("That request was refused", "Sign in from this site's login page.", 403);
      const form = await formOf(c);
      const returnTo = safeReturnTo(c.env, form ? field(form, "returnTo") : null);
      const key = form ? field(form, "key").trim() : "";
      let ok: boolean;
      try {
        ok = await verifyOwnerKey(c.env, key);
      } catch (error) {
        const failure = reportError(error, "pages.login");
        return html(loginPage({ returnTo, error: failure.message }), failure.status);
      }
      if (!ok) return html(loginPage({ returnTo, error: "That owner key is not right." }), 401);
      const token = await createSession(c.env, OWNER_ID);
      return redirect(returnTo, setCookie(c.env, token, SESSION_SECONDS));
    });

    // A login link from POST /v1/owner/login-link: works once, within 10 minutes.
    app.get("/login/link", async (c) => {
      const owner = await consumeLoginLink(c.env, c.req.query("token") ?? "");
      if (!owner)
        return messagePage("This link has expired", "Login links work once, for 10 minutes. Sign in with your owner key instead.", 400);
      const token = await createSession(c.env, owner.id);
      return redirect("/", setCookie(c.env, token, SESSION_SECONDS));
    });

    app.post("/logout", async (c) => {
      if (!fromThisSite(c)) return messagePage("That request was refused", "Sign out from the approval page.", 403);
      await deleteSession(c.req.raw, c.env);
      return redirect("/login", setCookie(c.env, "", 0));
    });

    // Browsers ask for this on every page; answer without a 404 in the logs.
    app.get("/favicon.ico", () => new Response(null, { status: 204 }));
    app.get("/robots.txt", () => new Response("User-agent: *\nDisallow: /\n", { headers: { "Content-Type": "text/plain" } }));
    // A plain-text guide for agents pointed at this back office. Generic: the public origin and nothing else of the owner's.
    app.get("/llms.txt", (c) => new Response(llmsTxt(c.env.ORIGIN), { headers: { "Content-Type": "text/plain; charset=utf-8" } }));
  };
}
