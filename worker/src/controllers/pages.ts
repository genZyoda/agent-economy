// HTML adapter: the login form, login links, sign-out, the approval page
// at `/`, each department's page at `/departments/<name>` and the memory
// history at `/history`. Thin like every controller: it authenticates, checks the Origin of
// every form post, reads the form, runs operations through the guarded
// executor with the session's actor, and renders the result. Decisions go
// through mirror.decideInbox and mirror.decideRun, which accept only the
// session, so no token or key can decide from here either.
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { z } from "zod";
import { AppError, executeOperation, type Actor, type AnyObject, type Operation, type Registry } from "../ops/core.ts";
import { consumeLoginLink, verifyOwnerKey } from "../auth/owner-key.ts";
import { createSession, deleteSession, sessionActor, sessionOwner, setCookie, SESSION_SECONDS } from "../auth/session.ts";
import { OWNER_ID, type Env } from "../env.ts";
import { decideInbox, decideRun, listAgents, listInbox, listMemories, listRuns, metrics } from "../services/mirror.ts";
import {
  BRIEF_WINDOW_MS,
  decisionError,
  logFilter,
  REACTION_DONE,
  RECENT_RUNS,
  TODAYS_BRIEFS,
  reactionOf,
  referencedMemories,
  timeZoneOrUtc,
} from "../models/approval.ts";
import { listBriefs, reactToBrief } from "../services/briefs.ts";
import { listExchanges } from "../services/departments.ts";
import { HISTORY_PAGE, historySince, historyWindow, MEMORY_MODES, type MemoryMode } from "../models/memory-changes.ts";
import { getMemoryMode, listMemoryChanges, setMemoryMode, undoMemoryChange } from "../services/memory-changes.ts";
import { listMemoryLog } from "../services/memory-log.ts";
import { endCost, saveCost, spendSummary } from "../services/spend.ts";
import { CADENCES, COST_KINDS, isMonth, monthOf } from "../models/spend.ts";
import { spendPage, type SpendPageData } from "../views/spend-page.ts";
import { departmentPage } from "../views/department-page.ts";
import { listConnections, revokeConnection } from "../services/connections.ts";
import type { Brief, InboxItem, Memory, Run } from "../models/mirror.ts";
import { approvalPage, type ApprovalPageData, type FailedDecision, type Loaded } from "../views/approval-page.ts";
import { historyPage, type HistoryPageData } from "../views/history-page.ts";
import { llmsTxt } from "../views/llms-txt.ts";
import { loginPage } from "../views/login-page.ts";
import { messagePage, pageHeaders } from "../views/html.ts";
import { reportError } from "../observability.ts";
import type { AppEnv } from "./http.ts";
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
  approved: "Approved. The change is applied.",
  rejected: "Rejected. Nothing changed.",
  answered: "Answer sent. The agent reads it on its next run.",
  revoked: "Revoked. It can no longer reach the Mirror.",
  undone: "Undone. The memory is back as it was before that change.",
  "memory-auto": "Memory changes now apply at once. Review them in the history; anything already in your inbox still waits for you.",
  "memory-approve": "Memory changes now wait for your approval in the inbox.",
  "cost-added": "Added. It counts in every month it runs.",
  "cost-ended": "Ended today. Earlier months still count it.",
  "cost-removed": "Removed from every month.",
  ...REACTION_DONE,
};

/** The section the owner was working in, so a decision returns them to the next card instead of the top of the page. */
const LANDING = {
  inbox: "inbox",
  run: "needs-you",
  brief: "briefs",
  connection: "connections",
} as const satisfies Record<FailedDecision["target"]["kind"], string>;

// How many of the last day's memory changes the front page lists; the history page has the rest.
const FRONT_CHANGES = 10;

// How many pages of memories the approval page reads to show what pending proposals change.
const MEMORY_PAGES = 10;

export function mountPages(registry: Registry<Repos>, repos: (env: Env) => (actor: Actor) => Repos) {
  const run = async <I extends AnyObject, O extends z.ZodType>(env: Env, actor: Actor, op: Operation<Repos, I, O>, input: z.input<I>) =>
    executeOperation(registry, op, { actor, transport: "http", input, repos: repos(env) });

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

  /** The pending proposals, then the memories they would change. */
  const loadInbox = async (env: Env, actor: Actor) => {
    const inbox = await load(
      async () => (await run(env, actor, listInbox, { status: "pending", limit: 200 })).items,
      "Couldn't load the inbox.",
    );
    return { inbox, memories: await lookupMemories(env, actor, inbox.ok ? inbox.value : []) };
  };

  const loadMode = (env: Env, actor: Actor): Promise<Loaded<MemoryMode>> =>
    load(async () => (await run(env, actor, getMemoryMode, {})).mode, "Couldn't load this setting.");

  const renderHistory = async (
    env: Env,
    actor: Actor,
    view: { days?: string; after?: string } & Pick<HistoryPageData, "notice" | "failed">,
    status = 200,
  ) => {
    const days = historyWindow(view.days);
    const now = new Date().toISOString();
    const since = historySince(now, days);
    const [changes, mode, departments] = await Promise.all([
      load(
        () => run(env, actor, listMemoryChanges, { since, limit: HISTORY_PAGE, cursor: view.after || undefined }),
        "Couldn't load the history.",
      ),
      loadMode(env, actor),
      load(async () => (await run(env, actor, listAgents, {})).agents, ""),
    ]);
    const agents = departments.ok ? departments.value : undefined;
    const { notice, failed } = view;
    return html(historyPage({ days, changes, mode, agents, now, timeZone: timeZoneOrUtc(env.TIME_ZONE), notice, failed }), status);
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

  const renderApproval = async (
    env: Env,
    actor: Actor,
    extra: Pick<ApprovalPageData, "notice" | "failed" | "logOp"> = {},
    status = 200,
  ) => {
    const now = new Date();
    // Every part of the page is read at once: one after another, each adds a full round trip to D1 to the owner's wait.
    const [runs, recent, todays, { inbox, memories }, departments, exchanges, memoryLog, health, connections, mode, changed, spend] =
      await Promise.all([
        load(async () => (await run(env, actor, listRuns, { openDecisions: true, limit: 200 })).runs, "Couldn't load runs."),
        load(() => run(env, actor, listRuns, { limit: RECENT_RUNS }), "Couldn't load this week's runs."),
        load(
          () => run(env, actor, listBriefs, { since: new Date(now.getTime() - BRIEF_WINDOW_MS).toISOString(), limit: TODAYS_BRIEFS }),
          "Couldn't load today's briefs.",
        ),
        loadInbox(env, actor),
        load(async () => (await run(env, actor, listAgents, {})).agents, "Couldn't load the departments."),
        load(async () => (await run(env, actor, listExchanges, { limit: 10 })).exchanges, "Couldn't load the exchanges."),
        load(async () => (await run(env, actor, listMemoryLog, { op: extra.logOp, limit: 30 })).entries, "Couldn't load the memory log."),
        load(() => run(env, actor, metrics, {}), ""),
        load(async () => (await run(env, actor, listConnections, {})).connections, "Couldn't load connections."),
        loadMode(env, actor),
        load(
          () => run(env, actor, listMemoryChanges, { since: historySince(now.toISOString(), 1), limit: FRONT_CHANGES }),
          "Couldn't load what changed in memory.",
        ),
        load(() => run(env, actor, spendSummary, { departments: false }), ""),
      ]);
    const recentRuns: Loaded<Run[]> = recent.ok ? { ok: true, value: recent.value.runs } : recent;
    const briefs: Loaded<Brief[]> = todays.ok ? { ok: true, value: todays.value.briefs } : todays;
    const agents = departments.ok ? departments.value : undefined;
    return html(
      approvalPage({
        runs,
        recentRuns,
        recentRunsCut: recent.ok && recent.value.nextCursor !== null,
        briefs,
        briefsCut: todays.ok && todays.value.nextCursor !== null,
        now: now.toISOString(),
        inbox,
        memories,
        agents,
        departments,
        exchanges,
        memoryLog,
        metrics: health,
        connections,
        memory: {
          mode: mode.ok ? mode.value : "approve",
          changes: changed.ok ? { ok: true, value: changed.value.changes } : changed,
          cut: changed.ok && changed.value.nextCursor !== null,
        },
        spend,
        timeZone: timeZoneOrUtc(env.TIME_ZONE),
        ...extra,
      }),
      status,
    );
  };

  /** Runs one decision; on failure the page is shown again with the reason on that card and what was typed kept. */
  const decide = async (
    c: Context<AppEnv>,
    target: FailedDecision["target"],
    perform: (actor: Actor, form: FormData) => Promise<string>,
    draftField: string,
  ) => {
    if (!fromThisSite(c)) return messagePage("That request was refused", "This can only be done from the approval page.", 403);
    const owner = await sessionOwner(c.req.raw, c.env);
    if (!owner) return redirect("/login");
    const form = await formOf(c);
    if (!form) return messagePage("That request was refused", "Send the form from the approval page.", 400);
    const actor = sessionActor(owner);
    try {
      return redirect(`/?done=${await perform(actor, form)}#${LANDING[target.kind]}`);
    } catch (error) {
      const failure = reportError(error, `pages.decide.${target.kind}`);
      const { message, refresh } = decisionError(failure);
      return renderApproval(c.env, actor, { failed: { target, message, refresh, draft: field(form, draftField) } }, failure.status);
    }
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
    app.get("/", async (c) => {
      const owner = await sessionOwner(c.req.raw, c.env);
      if (!owner) return redirect("/login");
      const done = c.req.query("done");
      return renderApproval(c.env, sessionActor(owner), { notice: done ? DONE[done] : undefined, logOp: logFilter(c.req.query("log")) });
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
      return renderHistory(c.env, sessionActor(owner), { days: c.req.query("days"), after: c.req.query("after"), notice });
    });

    app.post("/history/:id/undo", (c) => {
      const id = c.req.param("id");
      return reviewMemory(
        c,
        async (actor, form) => {
          await run(c.env, actor, undoMemoryChange, { id });
          return field(form, "from") === "front"
            ? "/?done=undone#memory-changes"
            : `/history?days=30&done=undone#change-${encodeURIComponent(id)}`;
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

    app.post("/inbox/:id/decision", (c) =>
      decide(
        c,
        { kind: "inbox", id: c.req.param("id") },
        async (actor, form) => {
          const decision = field(form, "decision");
          if (decision !== "approve" && decision !== "reject") throw AppError.invalid("Choose Approve or Reject.");
          const note = field(form, "note").trim();
          await run(c.env, actor, decideInbox, { id: c.req.param("id"), decision, note: note || undefined });
          return decision === "approve" ? "approved" : "rejected";
        },
        "note",
      ),
    );

    app.post("/runs/:id/decision", (c) =>
      decide(
        c,
        { kind: "run", id: c.req.param("id") },
        async (actor, form) => {
          await run(c.env, actor, decideRun, {
            id: c.req.param("id"),
            decision: field(form, "decision"),
            expectedUpdatedAt: field(form, "updatedAt"),
          });
          return "answered";
        },
        "decision",
      ),
    );

    // The owner's reaction to a brief or one of its items. More and less become interest memory in self.
    app.post("/briefs/:id/react", (c) =>
      decide(
        c,
        { kind: "brief", id: c.req.param("id") },
        async (actor, form) => {
          const reaction = reactionOf(field(form, "reaction"));
          if (!reaction) throw AppError.invalid("Choose a reaction.");
          const itemKey = field(form, "itemKey");
          await run(c.env, actor, reactToBrief, { id: c.req.param("id"), reaction, itemKey: itemKey || undefined });
          return `reacted-${reaction}`;
        },
        "",
      ),
    );

    app.post("/connections/:id/revoke", (c) =>
      decide(
        c,
        { kind: "connection", id: c.req.param("id") },
        async (actor) => {
          await run(c.env, actor, revokeConnection, { id: c.req.param("id") });
          return "revoked";
        },
        "",
      ),
    );

    // Browsers ask for this on every page; answer without a 404 in the logs.
    app.get("/favicon.ico", () => new Response(null, { status: 204 }));
    app.get("/robots.txt", () => new Response("User-agent: *\nDisallow: /\n", { headers: { "Content-Type": "text/plain" } }));
    // A plain-text guide for agents pointed at this back office. Generic: the public origin and nothing else of the owner's.
    app.get("/llms.txt", (c) => new Response(llmsTxt(c.env.ORIGIN), { headers: { "Content-Type": "text/plain; charset=utf-8" } }));
  };
}
