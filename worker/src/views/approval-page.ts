// The front page at `/`: a harbour where each department is a house mirrored
// in the water, with the date and what needs the owner over the sky. Below it,
// the runs waiting on them with a box to answer each, the pending inbox in
// plain words, then the departments, this week's runs and health as columns,
// and the memory log, exchanges and connections.
// Plain HTML forms, no scripts. Every string from the database is escaped:
// proposals and run text come from agents, which read the open web.
import {
  BRIEF_KIND_LABELS,
  briefsCutWords,
  countLabel,
  briefItemHref,
  briefPreview,
  cadenceLabel,
  editionDate,
  harbour,
  hueOf,
  skyOf,
  chosenReactions,
  isChosen,
  landedBefore,
  landedOnBrief,
  reactionButtonWords,
  frontPageLead,
  jobLabel,
  noRunWords,
  weekCut,
  weekList,
  latestRunByDepartment,
  proposalHeadline,
  proposalSubject,
  runsThisWeek,
  runStatusLabel,
  sourceLabel,
  connectionFacts,
  departmentFacts,
  flaggedDepartments,
  kindLabel,
  LOG_OP_LABELS,
  logOutcomeLabel,
  memoryLookup,
  percent,
  readProposal,
  routineLabel,
  threadLink,
  whenLabel,
  type ConnectionSummary,
  type MemoryLookup,
  type MemoryLookupResult,
  type Chosen,
  type Landed,
  type Proposal,
} from "../models/approval.ts";
import {
  MEMORY_LOG_OPS,
  type AgentDefinition,
  type Brief,
  type BriefItem,
  type computeMetrics,
  type Reaction,
  type ReactionRecord,
  type Exchange,
  type InboxItem,
  type Memory,
  type MemoryLogEntry,
  type MemoryLogOp,
  type Run,
} from "../models/mirror.ts";
import { harbourScene } from "./harbour.ts";
import { escapeHtml as e, landedLine, page } from "./html.ts";
import { lastDaySection, type MemoryReview } from "./memory-changes.ts";

export type Metrics = ReturnType<typeof computeMetrics>;

/** One part of the page: loaded, or the reason it couldn't be. */
export type Loaded<T> = { ok: true; value: T } | { ok: false; message: string };

/** A decision that didn't save, shown on its own card with what the owner had typed. */
export interface FailedDecision {
  target: { kind: "inbox"; id: string } | { kind: "run"; id: string } | { kind: "connection"; id: string } | { kind: "brief"; id: string };
  message: string;
  refresh: boolean;
  draft: string;
}

export interface ApprovalPageData {
  /** Runs waiting on the owner. */
  runs: Loaded<Run[]>;
  /** The newest runs of every status (up to RECENT_RUNS), for the week's column and the harbour's windows. */
  recentRuns: Loaded<Run[]>;
  /** True when there were more runs than were read, so a department missing from them may just have older runs. */
  recentRunsCut?: boolean;
  /** When the page is rendered (ISO): its date, its sky and "this week". */
  now: string;
  /** Today's briefs: what runs published for the owner in the last day, newest first (up to TODAYS_BRIEFS). */
  briefs: Loaded<Brief[]>;
  /** True when more briefs came in today than were read. */
  briefsCut?: boolean;
  inbox: Loaded<InboxItem[]>;
  memories: MemoryLookupResult;
  /** The thread of the run each proposal came from, by run id, for proposals whose run has one. */
  proposalThreads: ReadonlyMap<string, string>;
  agents: AgentDefinition[] | undefined;
  metrics: Loaded<Metrics>;
  /** Kit tokens and connectors that can reach the Mirror. */
  connections: Loaded<ConnectionSummary[]>;
  departments: Loaded<AgentDefinition[]>;
  exchanges: Loaded<Exchange[]>;
  memoryLog: Loaded<MemoryLogEntry[]>;
  /** The memory log's filter, when one is chosen. */
  logOp?: MemoryLogOp;
  /** What changed in memory in the last day, and whether changes wait for the owner. Left out, the page doesn't show it. */
  memory?: MemoryReview;
  timeZone: string;
  /** The owner's reactions to today's briefs, so each button shows whether it is the one chosen. */
  reactions?: readonly ReactionRecord[];
  /** The result of the button the owner just pressed, shown at the spot they pressed it. */
  landed?: Landed;
  failed?: FailedDecision;
}

export const textBlock = (label: string, text: string) => `<div><span class="label">${e(label)}</span><p class="text">${e(text)}</p></div>`;
const fact = (name: string, value: string) => `<span>${e(name)}: <strong>${e(value)}</strong></span>`;
export const facts = (parts: string[]) => (parts.length ? `<div class="tags muted small">${parts.join("")}</div>` : "");
export const note = (text: string) => `<p class="muted small">${e(text)}</p>`;
/** A coloured notice that also says what it is in words. `after` is trusted HTML (a link), never data. */
export const notice = (tone: "warn" | "bad" | "ok", text: string, { alert = false, after = "" } = {}) =>
  `<p class="notice ${tone}"${alert ? ' role="alert"' : ""}><strong>${tone === "ok" ? "Done:" : tone === "warn" ? "Note:" : "Problem:"}</strong> ${e(text)}${after}</p>`;
const everySession = '<span class="tag">Pinned: every session</span>';

/**
 * A list of cards with the result placed where the pressed card was, for a card that left the list. When the list is
 * now empty the line goes in the section's lead, over the "nothing here" words.
 */
export function placeLanded(
  landed: Landed | undefined,
  kind: "inbox" | "run" | "connection",
  ids: readonly string[],
  cards: readonly string[],
) {
  const at = landedBefore(landed, kind, ids);
  if (at === null || !landed) return { cards: cards.join(""), lead: "" };
  if (!ids.length) return { cards: "", lead: landedLine(landed) };
  return { cards: [...cards.slice(0, at), landedLine(landed), ...cards.slice(at)].join(""), lead: "" };
}

/** The hidden field that tells the redirect which card followed this one. */
const nextField = (next: string | undefined) => (next ? `<input type="hidden" name="next" value="${e(next)}">` : "");

/** Whether the result has no spot on this page to show at, so it goes at the top instead. */
function landedAtTop(data: ApprovalPageData) {
  const spot = data.landed?.spot;
  if (!data.landed) return false;
  if (!spot) return true;
  switch (spot.kind) {
    case "inbox":
      return !data.inbox.ok;
    case "run":
      return !data.runs.ok;
    case "connection":
      return !data.connections.ok;
    case "brief": {
      const brief = data.briefs.ok ? data.briefs.value.find((b) => b.id === spot.briefId) : undefined;
      return !brief || (spot.itemKey !== null && !brief.items.some((i) => i.key === spot.itemKey));
    }
    case "change":
      return !(data.memory?.changes.ok && data.memory.changes.value.some((c) => c.id === spot.id));
    case "mode":
      return true;
  }
}

function memoryNow(memory: Memory) {
  return (
    textBlock("Now", memory.body) +
    facts([fact("Type", memory.type), fact("Namespace", memory.namespace), memory.pinned ? everySession : ""].filter(Boolean))
  );
}

/** The memory as it is now, or why it can't be shown. `proposed` is its text when the proposal was made. */
function currentMemory(current: MemoryLookup, proposed?: string) {
  const snapshot = proposed !== undefined ? textBlock("When proposed", proposed) : "";
  switch (current.phase) {
    case "none":
      return "";
    case "error":
      return snapshot || note("The memory's current text couldn't be loaded.");
    case "missing":
      return notice("warn", "This memory is no longer in the Mirror, so approving will fail. Reject it to clear it.") + snapshot;
    case "changed":
      return (
        notice("warn", "This memory changed after it was proposed, so approving will be refused. Reject it; the agent can propose again.") +
        (current.memory.body !== proposed ? snapshot : "") +
        memoryNow(current.memory)
      );
    case "found":
      return memoryNow(current.memory);
  }
}

/** The proposed change in readable form, next to the memory it changes as it is now. */
export function proposalDetails(proposal: Proposal, namespace: string, current: MemoryLookup): string {
  switch (proposal.kind) {
    case "memory":
      return (
        `<p class="quote">${e(proposal.body)}</p>` +
        note(
          proposal.pinned
            ? "Approving saves it and loads it at the start of every session."
            : "Approving saves it; agents find it when they search.",
        )
      );
    case "pin":
      return (
        currentMemory(current, proposal.body) +
        note(
          proposal.pinned
            ? "Approving loads this at the start of every session."
            : "Approving stops loading this in every session; agents can still find it when they search.",
        )
      );
    case "update": {
      const before = "memory" in current ? current.memory : undefined;
      return (
        currentMemory(current) +
        (proposal.pinned !== undefined
          ? note(
              proposal.pinned
                ? "Approving also loads it at the start of every session."
                : "Approving also stops loading it in every session.",
            )
          : "") +
        (proposal.body !== undefined ? textBlock("Proposed", proposal.body) : "") +
        facts(
          [
            proposal.type !== undefined ? fact("Type", before ? `${before.type} → ${proposal.type}` : proposal.type) : "",
            proposal.namespace !== undefined
              ? fact("Namespace", before ? `${before.namespace} → ${proposal.namespace}` : proposal.namespace)
              : "",
          ].filter(Boolean),
        )
      );
    }
    case "forget":
      return currentMemory(current, proposal.body) + note("Approving forgets this memory; agents won't load or find it again.");
    case "agent": {
      const cadence = cadenceLabel(proposal.cadenceHours);
      return (
        (proposal.description ? textBlock("What it does", proposal.description) : "") +
        facts(
          [
            fact("Memory", namespace),
            proposal.mode ? fact("Runs", proposal.mode) : "",
            proposal.approval ? fact("Approval", proposal.approval) : "",
            proposal.model !== undefined ? fact("Model", proposal.model || "the session's") : "",
            proposal.effort !== undefined ? fact("Effort", proposal.effort || "the session's") : "",
            cadence ? fact("Scheduled", cadence) : "",
            proposal.tools ? fact("Tools", proposal.tools.length ? proposal.tools.join(", ") : "None") : "",
          ].filter(Boolean),
        ) +
        (proposal.routines
          ? proposal.routines.length
            ? `<div><span class="label">Routines</span><ul class="plain">${proposal.routines
                .map((r) => `<li><strong>${e(routineLabel(r))}</strong>${r.prompt ? `<p class="text small">${e(r.prompt)}</p>` : ""}</li>`)
                .join("")}</ul></div>`
            : note("Approving removes all its routines.")
          : "") +
        (proposal.prompt
          ? `<details><summary>Show the prompt (${proposal.prompt.length.toLocaleString("en-US")} characters)</summary><p class="text small">${e(proposal.prompt)}</p></details>`
          : "") +
        (proposal.remove ? note("Approving removes this department.") : "")
      );
    }
    case "recommendation":
      return (
        `<p class="quote">${e(proposal.text)}</p>` + note(`Approving pins it as a rule in ${namespace}, so every session there loads it.`)
      );
    case "unreadable":
      return (
        notice("warn", "This proposal's details don't match its kind. Here is exactly what was sent.") +
        `<p class="text small">${e(proposal.raw)}</p>`
      );
  }
}

function failure(data: ApprovalPageData, kind: FailedDecision["target"]["kind"], id: string) {
  const failed = data.failed;
  if (!failed || failed.target.kind !== kind || failed.target.id !== id) return { html: "", draft: "" };
  const html = notice("bad", failed.message, { alert: true, after: failed.refresh ? ' <a href="/">Reload</a>' : "" });
  return { html, draft: failed.draft };
}

/** The hidden facts: ids and caller strings, behind a toggle so the card reads in two seconds. */
function detailsToggle(rows: readonly (readonly [string, string])[]) {
  return `<details class="more"><summary>Details</summary><dl class="meta">${rows
    .filter(([, value]) => value)
    .map(([name, value]) => `<dt>${e(name)}</dt><dd>${e(value)}</dd>`)
    .join("")}</dl></details>`;
}

function proposalCard(item: InboxItem, data: ApprovalPageData, next?: string) {
  const proposal = readProposal(item);
  const lookup = memoryLookup(proposal, data.memories);
  const subject = proposalSubject(proposal, lookup);
  // The subject goes in the headline, so two cards that do the same thing to different memories never look alike.
  const headline = subject
    ? `${proposalHeadline(proposal, item.namespace, data.agents)}: “${subject}”`
    : proposalHeadline(proposal, item.namespace, data.agents);
  const failed = failure(data, "inbox", item.id);
  const id = e(item.id);
  const thread = item.runId ? data.proposalThreads.get(item.runId) : undefined;
  const anchor = thread ? threadAnchor(thread) : "";
  return `<article class="card" aria-labelledby="inbox-${id}">
<div class="card-head"><span class="kicker">${e(kindLabel(proposal))}</span><span class="meta-line">${e(whenLabel(item.createdAt, data.timeZone))}</span></div>
<h3 id="inbox-${id}">${e(proposalHeadline(proposal, item.namespace, data.agents))}${subject ? `<span class="subject">“${e(subject)}”</span>` : ""}</h3>
${proposalDetails(proposal, item.namespace, lookup)}
<p class="meta-line">${e(sourceLabel(item.source, item.agent))}${anchor ? ` · ${anchor}` : ""}</p>
${item.reason ? `<p class="small muted"><strong>Why: </strong><span class="pre">${e(item.reason)}</span></p>` : ""}
<form class="decide" method="post" action="/inbox/${encodeURIComponent(item.id)}/decision">${nextField(next)}
<details${failed.draft ? " open" : ""}><summary>Add a note</summary><label class="field">Note for the agents (optional)<textarea name="note" rows="2" maxlength="1000">${e(failed.draft)}</textarea></label></details>
<div class="actions"><button class="approve" name="decision" value="approve">Approve<span class="visually-hidden">: ${e(headline)}</span></button><button class="reject" name="decision" value="reject">Reject<span class="visually-hidden">: ${e(headline)}</span></button></div>
</form>
${failed.html}
${detailsToggle([
  ["Kind", kindLabel(proposal)],
  ["Memory", item.namespace],
  ["Type", proposal.kind === "memory" ? proposal.type : ""],
  ["Pinned", proposal.kind === "memory" && proposal.pinned ? "Loads in every session" : ""],
  ["Department", item.agent],
  ["Proposed by", item.source || "an unnamed source"],
  ["Item", item.id],
])}
</article>`;
}

/** A question longer than this is set smaller, so it reads as text rather than a headline. */
const LONG_ASK = 160;

function runCard(run: Run, data: ApprovalPageData, next?: string) {
  const failed = failure(data, "run", run.id);
  const id = e(run.id);
  return `<article class="card asks hue-${hueOf(run.agent)}${run.needsDecision.length > LONG_ASK ? " long" : ""}" aria-labelledby="run-${id}">
<div class="card-head"><span class="kicker">The ${e(run.agent)} department asks</span><span class="meta-line">${e(whenLabel(run.updatedAt, data.timeZone))}</span></div>
<h3 id="run-${id}" class="pre">${e(run.needsDecision || "This run is waiting on you.")}</h3>
${run.summary ? `<p class="muted pre">${e(run.summary)}</p>` : ""}
${run.threadUrl ? `<p class="small sans">${threadAnchor(run.threadUrl)}</p>` : ""}
<form class="decide" method="post" action="/runs/${encodeURIComponent(run.id)}/decision">${nextField(next)}
<input type="hidden" name="updatedAt" value="${e(run.updatedAt)}">
<label class="field">Your answer<textarea name="decision" rows="3" maxlength="2000" required>${e(failed.draft)}</textarea></label>
<div class="actions"><button class="approve" type="submit">Send answer<span class="visually-hidden"> to ${e(run.agent)}</span></button></div>
</form>
${failed.html}
${detailsToggle([
  ["Department", run.agent],
  ["Job", run.job],
  ["Engine", run.harness],
  ["Started", whenLabel(run.startedAt, data.timeZone)],
  ["Run", run.id],
])}
</article>`;
}

function connectionCard(connection: ConnectionSummary, data: ApprovalPageData, next?: string) {
  const { kind, facts } = connectionFacts(connection, data.timeZone);
  const failed = failure(data, "connection", connection.id);
  const id = e(connection.id);
  return `<article aria-labelledby="connection-${id}">
<div class="tags"><span class="tag">${e(kind)}</span><h3 id="connection-${id}">${e(connection.clientName)}</h3></div>
<div class="tags muted small">${facts.map((f) => `<span>${e(f)}</span>`).join("")}</div>
<form method="post" action="/connections/${encodeURIComponent(connection.id)}/revoke">${nextField(next)}
<div class="actions"><button class="danger" type="submit">Revoke<span class="visually-hidden">: ${e(connection.clientName)}</span></button></div>
</form>
${failed.html}
</article>`;
}

/** The connection cards, with the result of a revoke where the revoked one was. */
function connectionCards(data: ApprovalPageData) {
  const list = data.connections.ok ? data.connections.value : [];
  return placeLanded(
    data.landed,
    "connection",
    list.map((c) => c.id),
    list.map((c, i) => connectionCard(c, data, list[i + 1]?.id)),
  );
}

/** A revoke that failed for a connection no longer listed, explained at the top of the section. */
function unlistedConnectionFailure(data: ApprovalPageData) {
  const target = data.failed?.target;
  if (target?.kind !== "connection" || !data.connections.ok || data.connections.value.some((c) => c.id === target.id)) return "";
  return failure(data, "connection", target.id).html;
}

function stat(name: string, value: string, hint: string) {
  return `<div><dt>${e(name)}</dt><dd>${e(value)}</dd><dd class="hint">${e(hint)}</dd></div>`;
}

function healthPanel(data: ApprovalPageData) {
  if (!data.metrics.ok)
    return `<section aria-labelledby="health"><h2 id="health">Health</h2>${notice("bad", `Couldn't load the numbers. ${data.metrics.message}`, { alert: true, after: ' <a href="/">Retry</a>' })}</section>`;
  const m = data.metrics.value;
  const flagged = flaggedDepartments(m.heartbeat);
  const list = flagged.length
    ? `<ul class="plain small" aria-label="Departments off schedule">${flagged
        .map(
          (h) =>
            `<li><span class="tag${h.overdue ? " attention" : ""}">${h.overdue ? "Overdue" : "Not run yet"}</span> <strong>${e(h.agent)} · ${e(h.routine)}</strong> <span class="muted small">${e(
              cadenceLabel(h.cadenceHours) ?? "",
            )} · ${h.lastRunAt ? `last ran ${e(whenLabel(h.lastRunAt, data.timeZone))}` : "hasn't run yet"}</span></li>`,
        )
        .join("")}</ul>`
    : `<p class="small"><span class="tag done">On schedule</span> ${m.heartbeat.length ? "Every scheduled routine ran on time." : "No department has a scheduled routine yet."}</p>`;
  return `<section aria-labelledby="health"><h2 id="health">Health</h2><p class="muted">The last 7 days.</p>
${list}
<dl class="stats">${stat("Repeat corrections", percent(m.repeatCorrectionRate), "Told twice")}${stat("Approval rate", percent(m.approvalRate), "Of decided proposals")}${stat(
    "Waiting in inbox",
    String(m.inbox.pending),
    "Proposals",
  )}${stat("Open decisions", String(m.openDecisions), "Runs asking you")}${stat(
    "Memory loaded",
    String(m.memoryLog.injectionsThisWeek),
    "Session starts",
  )}${stat("Recall hit rate", percent(m.memoryLog.recallHitRate), "Searches whose query matched; pinned memory not counted")}${stat(
    "Misses",
    String(m.memoryLog.missesThisWeek),
    "Should have been saved",
  )}</dl></section>`;
}

export function section(
  id: string,
  title: string,
  description: string,
  loaded: Loaded<unknown[]>,
  cards: string,
  empty: string,
  lead = "",
) {
  const count = loaded.ok ? ` <span class="muted">(${loaded.value.length})</span>` : "";
  const body = !loaded.ok
    ? notice("bad", loaded.message, { alert: true, after: ' <a href="/">Retry</a>' })
    : loaded.value.length
      ? cards
      : `<p class="muted">${e(empty)}</p>`;
  return `<section aria-labelledby="${id}"><h2 id="${id}">${e(title)}${count}</h2><p class="muted">${e(description)}</p>${lead}${body}</section>`;
}

/** A link to a run's thread, or nothing when it has none (or one the Worker wouldn't accept). */
export function threadAnchor(url: string) {
  const link = threadLink(url);
  return link ? `<a href="${e(link.href)}" rel="noreferrer noopener">${e(link.label)}</a>` : "";
}

/** One department in the roster, linking to its page, with how its newest run went. */
function departmentRow(department: AgentDefinition, latest: Run | undefined, listCut: boolean, loaded: boolean, timeZone: string) {
  const routines = department.routines.map(routineLabel);
  const status = latest ? runStatusLabel(latest) : undefined;
  return `<li class="hue-${hueOf(department.name)}"><h3><a href="/departments/${encodeURIComponent(department.name)}">${e(department.name)}</a></h3><p class="small muted">${e(
    department.description,
  )}</p><p class="meta-line">${
    latest && status
      ? `<span class="tag${status.tone === "running" ? "" : ` ${status.tone}`}">${e(status.words)}</span> ${e(jobLabel(latest.job))} · ${e(whenLabel(latest.startedAt, timeZone))}`
      : e(noRunWords(listCut, loaded))
  }</p><details class="more"><summary>How it runs</summary><div class="tags muted small">${[
    ...departmentFacts(department),
    routines.length ? `Routines: ${routines.join("; ")}` : "No routines",
  ]
    .map((f) => `<span>${e(f)}</span>`)
    .join("")}</div></details></li>`;
}

/** One run of this week, as a line in the column. */
function weekRow(run: Run, timeZone: string) {
  const status = runStatusLabel(run);
  return `<li class="hue-${hueOf(run.agent)}"><span class="tag${status.tone === "running" ? "" : ` ${status.tone}`}">${e(status.words)}</span> <a href="/departments/${encodeURIComponent(
    run.agent,
  )}">${e(run.agent)}</a> · ${e(jobLabel(run.job))}<div class="meta-line">${e(whenLabel(run.startedAt, timeZone))}${
    run.threadUrl ? ` · ${threadAnchor(run.threadUrl)}` : ""
  }</div></li>`;
}

/** Your company this week: the runs started in the last 7 days, newest first. */
function weekSection(data: ApprovalPageData, week: Run[] | null) {
  const loaded: Loaded<Run[]> = data.recentRuns.ok && week ? { ok: true, value: week } : data.recentRuns;
  const { shown, more: moreWords } = weekList(week ?? []);
  const more = moreWords ? note(moreWords) : "";
  return section(
    "this-week",
    "This week",
    "What your departments worked on in the last 7 days.",
    loaded,
    `<ul class="plain small log">${shown.map((run) => weekRow(run, data.timeZone)).join("")}</ul>${more}`,
    "No runs this week. Departments file one when they start a job.",
  );
}

/** The lead, over the sky: what needs the owner, said as a headline, and the week in a sentence. */
function leadStory(data: ApprovalPageData, week: Run[] | null) {
  const lead = frontPageLead({
    openDecisions: data.runs.ok ? data.runs.value.length : null,
    pendingProposals: data.inbox.ok ? data.inbox.value.length : null,
    weekRuns: week,
    weekCut: weekCut(data.recentRunsCut ?? false, week ?? [], data.recentRuns.ok ? data.recentRuns.value : []),
    briefsToday: data.briefs.ok ? data.briefs.value.length : null,
    briefsCut: data.briefsCut ?? false,
    offSchedule: data.metrics.ok ? flaggedDepartments(data.metrics.value.heartbeat) : [],
  });
  const jumps = lead.jumps.map((j) => `<a href="#${e(j.anchor)}">${e(j.label)}</a>`);
  return `<article class="lead" aria-labelledby="lead"><span class="kicker${jumps.length ? "" : " quiet"}">${e(lead.kicker)}</span>
<h2 id="lead" class="headline">${e(lead.headline)}</h2>
${lead.dek ? `<p class="dek">${e(lead.dek)}</p>` : ""}
${jumps.length ? `<p class="jump">${jumps.join("")}</p>` : ""}
</article>`;
}

/**
 * One reaction form: a button per reaction, posting to the page's own route. The chosen one is pressed and ticked, from
 * the reactions stored; pressing the other switches. No script: a plain form, and the redirect comes back to this spot.
 */
function reactionForm(brief: Brief, reactions: readonly Reaction[], chosen: Chosen, landed: Landed | undefined, item?: BriefItem) {
  const about = item ? item.title : brief.title;
  const here = landedOnBrief(landed, brief.id, item?.key ?? null) && landed ? landedLine(landed) : "";
  return `<form class="react" method="post" action="/briefs/${encodeURIComponent(brief.id)}/react">${
    item ? `<input type="hidden" name="itemKey" value="${e(item.key)}">` : ""
  }${reactions
    .map((r) => {
      const on = isChosen(chosen, r);
      return `<button class="quiet${on ? " chosen" : ""}" name="reaction" value="${e(r)}" aria-pressed="${on}">${e(reactionButtonWords(chosen, r))}<span class="visually-hidden">: ${e(about)}</span></button>`;
    })
    .join("")}</form>${here}`;
}

type ChoiceOf = ReturnType<typeof chosenReactions>;

function briefItemRow(brief: Brief, item: BriefItem, choiceOf: ChoiceOf, landed: Landed | undefined) {
  const href = briefItemHref(item.url);
  const title = href ? `<a href="${e(href)}" rel="noreferrer noopener">${e(item.title)}</a>` : e(item.title);
  return `<li><strong>${title}</strong>${item.source ? ` <span class="meta-line">· ${e(item.source.name)}</span>` : ""}${
    item.summary ? `<p class="small">${e(item.summary)}</p>` : ""
  }${reactionForm(brief, ["more", "less"], choiceOf(brief.id, item.key), landed, item)}</li>`;
}

function briefCard(brief: Brief, data: ApprovalPageData, choiceOf: ChoiceOf) {
  const id = e(brief.id);
  const preview = briefPreview(brief.body);
  const failed = failure(data, "brief", brief.id);
  const body = !brief.body
    ? ""
    : preview
      ? `<p class="pre small">${e(preview)}</p><details><summary>Read it all</summary><p class="pre small">${e(brief.body)}</p></details>`
      : `<p class="pre small">${e(brief.body)}</p>`;
  return `<article class="card brief" aria-labelledby="brief-${id}">
<span class="kicker">${e(BRIEF_KIND_LABELS[brief.kind])} · ${e(brief.agent)}</span>
<h3 id="brief-${id}">${e(brief.title)}</h3>
<p class="meta-line">${e(whenLabel(brief.createdAt, data.timeZone))}</p>
${body}
${brief.items.length ? `<ul class="plain items">${brief.items.map((item) => briefItemRow(brief, item, choiceOf, data.landed)).join("")}</ul>` : ""}
<div class="whole"><span class="label">The whole brief</span>${reactionForm(brief, ["more", "less", "saved", "skipped"], choiceOf(brief.id, null), data.landed)}</div>
${failed.html}
</article>`;
}

/** Today's briefs, first under the harbour. Shown only when there are some, or when they couldn't be loaded. */
function todaysBriefs(data: ApprovalPageData) {
  const unlisted = unlistedBriefFailure(data);
  if (data.briefs.ok && !data.briefs.value.length && !unlisted) return "";
  const choiceOf = chosenReactions(data.reactions ?? []);
  return `<section class="briefs" aria-labelledby="briefs"><h2 id="briefs">Today's briefs</h2>${
    data.briefs.ok && briefsCutWords(data.briefs.value.length, data.briefsCut ?? false)
      ? note(briefsCutWords(data.briefs.value.length, data.briefsCut ?? false))
      : ""
  }${unlisted}${
    data.briefs.ok
      ? data.briefs.value.map((b) => briefCard(b, data, choiceOf)).join("")
      : notice("bad", data.briefs.message, { alert: true, after: ' <a href="/">Retry</a>' })
  }</section>`;
}

/** A reaction that failed for a brief no longer listed, explained at the top of the briefs. */
function unlistedBriefFailure(data: ApprovalPageData) {
  const target = data.failed?.target;
  if (target?.kind !== "brief" || (data.briefs.ok && data.briefs.value.some((b) => b.id === target.id))) return "";
  return failure(data, "brief", target.id).html;
}

/** The way around the page, with counts. */
function inThisEdition(data: ApprovalPageData) {
  const n = (loaded: Loaded<unknown[]>, cut = false) => (loaded.ok ? countLabel(loaded.value.length, cut) : "–");
  const rows: (readonly [string, string, string])[] = [
    ...(data.briefs.ok && !data.briefs.value.length
      ? []
      : [["briefs", "Today's briefs", n(data.briefs, data.briefsCut ?? false)] as const]),
    ["needs-you", "Needs you", n(data.runs)],
    ["inbox", "Inbox", n(data.inbox)],
    ...(data.memory ? [["memory-changes", "What changed in memory", n(data.memory.changes, data.memory.cut)] as const] : []),
    ["departments", "Departments", n(data.departments)],
    ["memory-log", "Memory log", ""],
    ["exchanges", "Exchanges", n(data.exchanges)],
    ["connections", "Connections", n(data.connections)],
  ];
  return `<nav class="index" aria-label="On this page"><ol>${rows
    .map(([id, name, count]) => `<li><a href="#${e(id)}">${e(name)}</a><span class="muted">${e(count)}</span></li>`)
    .join("")}</ol></nav>`;
}

/** An exchange as a short thread: who asked whom, the question, and the answer or that it is waiting. */
export function exchangeCard(exchange: Exchange, timeZone: string) {
  const id = e(exchange.id);
  const answered = exchange.status === "answered";
  return `<article aria-labelledby="exchange-${id}">
<div class="tags"><span class="tag${answered ? " done" : " attention"}">${answered ? "Answered" : "Waiting for an answer"}</span><h3 id="exchange-${id}">${e(exchange.from)} asked ${e(exchange.to)}</h3><span class="muted small">${e(whenLabel(exchange.createdAt, timeZone))}</span></div>
${textBlock("Question", exchange.question)}
${answered ? textBlock(`${exchange.to} answered${exchange.answeredAt ? `, ${whenLabel(exchange.answeredAt, timeZone)}` : ""}`, exchange.answer) : ""}
${exchange.threadUrl ? `<p class="small">${threadAnchor(exchange.threadUrl)}</p>` : ""}
</article>`;
}

/** One memory log entry as a line. */
export function logRow(entry: MemoryLogEntry, timeZone: string) {
  const parts = [
    entry.agent ? `by ${entry.agent}` : "",
    entry.query ? `“${entry.query}”` : "",
    logOutcomeLabel(entry),
    entry.memoryIds.length
      ? `${entry.memoryIds.length} ${entry.memoryIds.length === 1 ? "memory" : "memories"}: ${entry.memoryIds.slice(0, 5).join(", ")}${entry.memoryIds.length > 5 ? "…" : ""}`
      : "",
    entry.sessionId ? `session ${entry.sessionId.slice(0, 12)}` : "",
  ].filter(Boolean);
  return `<li><span class="tag${entry.op === "missed" || entry.op === "reject" ? " attention" : ""}">${e(LOG_OP_LABELS[entry.op])}</span> <span class="muted small">${e(
    whenLabel(entry.at, timeZone),
  )}</span><div class="small pre">${e(parts.join(" · "))}</div>${entry.reason ? `<div class="muted small pre">${e(entry.reason)}</div>` : ""}</li>`;
}

/** The memory log's filter: a plain GET form, so it needs no script. */
function logFilterForm(action: string, chosen: MemoryLogOp | undefined) {
  const options = [
    `<option value="">Everything</option>`,
    ...MEMORY_LOG_OPS.map((op) => `<option value="${op}"${op === chosen ? " selected" : ""}>${e(LOG_OP_LABELS[op])}</option>`),
  ];
  return `<form method="get" action="${e(action)}" class="actions"><label class="field">Show<select name="log">${options.join("")}</select></label><button type="submit">Filter</button></form>`;
}

/** The memory log as a list, with its filter. */
export function memoryLogSection(log: Loaded<MemoryLogEntry[]>, timeZone: string, action: string, chosen: MemoryLogOp | undefined) {
  const rows = log.ok ? `<ul class="plain">${log.value.map((entry) => logRow(entry, timeZone)).join("")}</ul>` : "";
  return section(
    "memory-log",
    "Memory log",
    "What memory did lately: loaded at session start, recalled, written, proposed, decided, archived, or reported missing. Newest first.",
    log,
    rows,
    chosen
      ? `Nothing logged as “${LOG_OP_LABELS[chosen]}” yet.`
      : "Nothing logged yet. Entries appear as sessions start and agents recall and remember.",
    logFilterForm(action, chosen),
  );
}

export function approvalPage(data: ApprovalPageData): string {
  const runList = data.runs.ok ? data.runs.value : [];
  const runs = placeLanded(
    data.landed,
    "run",
    runList.map((r) => r.id),
    runList.map((r, i) => runCard(r, data, runList[i + 1]?.id)),
  );
  const inboxList = data.inbox.ok ? data.inbox.value : [];
  const inbox = placeLanded(
    data.landed,
    "inbox",
    inboxList.map((item) => item.id),
    inboxList.map((item, i) => proposalCard(item, data, inboxList[i + 1]?.id)),
  );
  const connections = connectionCards(data);
  const lookupWarning =
    data.memories.failed && data.inbox.ok && data.inbox.value.length
      ? notice("warn", "Couldn't load all the memories these proposals change.")
      : "";
  const week = data.recentRuns.ok ? runsThisWeek(data.recentRuns.value, data.now) : null;
  const latest = latestRunByDepartment(data.recentRuns.ok ? data.recentRuns.value : []);
  const houses = harbour(
    data.departments.ok ? data.departments.value : [],
    week,
    data.runs.ok ? data.runs.value : null,
    weekCut(data.recentRunsCut ?? false, week ?? [], data.recentRuns.ok ? data.recentRuns.value : []),
  );
  return page(
    "The Mirror: what your agents need from you",
    `${data.landed && landedAtTop(data) ? landedLine(data.landed) : ""}${harbourScene(
      skyOf(data.now, data.timeZone),
      houses,
      `<header class="masthead"><h1 class="nameplate">The Mirror</h1><div class="ears"><span class="dateline">${e(editionDate(data.now, data.timeZone))}</span>
<form method="post" action="/logout"><button type="submit">Sign out</button></form></div></header>
${leadStory(data, week)}`,
    )}
${inThisEdition(data)}
${todaysBriefs(data)}
${section("needs-you", "Needs you", "Agent runs that stopped to ask you something.", data.runs, runs.cards, "Nothing is waiting on you. When an agent needs a decision, its question shows up here.", runs.lead)}
${section(
  "inbox",
  "Inbox",
  data.memory?.mode === "auto"
    ? "What still waits for you: department and persona changes, a strict department's memory, anything you turned down before, and proposals from before you let memory changes apply at once."
    : "Changes your agents proposed to what every session loads. Approving applies the change.",
  data.inbox,
  lookupWarning + inbox.cards,
  data.memory?.mode === "auto"
    ? "Nothing to decide. Memory changes apply at once and are listed below; department changes wait here for you."
    : "No proposals to decide. When an agent proposes a memory, a pin or a department change, it waits here for you.",
  inbox.lead,
)}
${data.memory ? lastDaySection(data.memory, data.agents, data.timeZone, data.landed) : ""}
<div class="columns">
${section(
  "departments",
  "Departments",
  "Your company. Open one for its runs, memory and exchanges.",
  data.departments,
  data.departments.ok
    ? `<ul class="plain roster">${data.departments.value.map((d) => departmentRow(d, latest.get(d.name), data.recentRunsCut ?? false, data.recentRuns.ok, data.timeZone)).join("")}</ul>`
    : "",
  "No departments yet. Setup seeds the starter ones; agents propose new ones to your inbox.",
)}
${weekSection(data, week)}
${healthPanel(data)}
</div>
${memoryLogSection(data.memoryLog, data.timeZone, "/", data.logOp)}
${section(
  "exchanges",
  "Exchanges",
  "Questions departments asked each other, and the answers, newest first.",
  data.exchanges,
  data.exchanges.ok ? data.exchanges.value.map((x) => exchangeCard(x, data.timeZone)).join("") : "",
  "No exchanges yet. When a department asks another with ask_department, the thread shows here.",
)}
${section(
  "connections",
  "Connections",
  "Your machines' kit tokens and the connectors you approved. Revoking stops it at once; a machine reconnects with npm run setup -- --join, a connector by connecting again.",
  data.connections,
  connections.cards,
  "Nothing is connected. Setup connects this machine; claude.ai and ChatGPT connect through your MCP address.",
  unlistedConnectionFailure(data) + connections.lead,
)}
<footer class="colophon">On the harbour, a lit window is a run this week and a lantern is a question for you. Served by your own back office: no scripts, and every decision is a plain form.</footer>`,
    { wide: true },
  );
}
