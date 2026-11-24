// The approval page at `/`: runs waiting on the owner with a box to answer
// each, the pending inbox in readable form, the departments (each linking to
// its own page), exchanges between departments, the memory log, connections
// and the week's health numbers.
// Plain HTML forms, no scripts. Every string from the database is escaped:
// proposals and run text come from agents, which read the open web.
import {
  cadenceLabel,
  connectionFacts,
  departmentFacts,
  flaggedDepartments,
  kindLabel,
  LOG_OP_LABELS,
  logOutcomeLabel,
  memoryLookup,
  percent,
  proposalTitle,
  readProposal,
  routineLabel,
  threadLink,
  whenLabel,
  type ConnectionSummary,
  type MemoryLookup,
  type MemoryLookupResult,
  type Proposal,
} from "../models/approval.ts";
import {
  MEMORY_LOG_OPS,
  type AgentDefinition,
  type computeMetrics,
  type Exchange,
  type InboxItem,
  type Memory,
  type MemoryLogEntry,
  type MemoryLogOp,
  type Run,
} from "../models/mirror.ts";
import { escapeHtml as e, page } from "./html.ts";

export type Metrics = ReturnType<typeof computeMetrics>;

/** One part of the page: loaded, or the reason it couldn't be. */
export type Loaded<T> = { ok: true; value: T } | { ok: false; message: string };

/** A decision that didn't save, shown on its own card with what the owner had typed. */
export interface FailedDecision {
  target: { kind: "inbox"; id: string } | { kind: "run"; id: string } | { kind: "connection"; id: string };
  message: string;
  refresh: boolean;
  draft: string;
}

export interface ApprovalPageData {
  runs: Loaded<Run[]>;
  inbox: Loaded<InboxItem[]>;
  memories: MemoryLookupResult;
  agents: AgentDefinition[] | undefined;
  metrics: Loaded<Metrics>;
  /** Kit tokens and connectors that can reach the Mirror. */
  connections: Loaded<ConnectionSummary[]>;
  departments: Loaded<AgentDefinition[]>;
  exchanges: Loaded<Exchange[]>;
  memoryLog: Loaded<MemoryLogEntry[]>;
  /** The memory log's filter, when one is chosen. */
  logOp?: MemoryLogOp;
  timeZone: string;
  /** A confirmation after a decision saved. */
  notice?: string;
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
        textBlock("New memory", proposal.body) +
        facts([fact("Type", proposal.type), fact("Namespace", namespace), proposal.pinned ? everySession : ""].filter(Boolean)) +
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
      return textBlock("Rule", proposal.text) + note(`Approving pins it as a rule in ${namespace}, so every session there loads it.`);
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

function proposalCard(item: InboxItem, data: ApprovalPageData) {
  const proposal = readProposal(item);
  const title = proposalTitle(proposal, data.agents);
  const failed = failure(data, "inbox", item.id);
  const id = e(item.id);
  return `<article aria-labelledby="inbox-${id}">
<div class="tags"><span class="tag">${e(kindLabel(proposal))}</span><span class="tag">${e(item.namespace)}</span><span class="muted small">${e(whenLabel(item.createdAt, data.timeZone))}</span></div>
<h3 id="inbox-${id}">${e(title)}</h3>
${proposalDetails(proposal, item.namespace, memoryLookup(proposal, data.memories))}
${item.reason ? `<p class="small"><strong>Why: </strong><span class="pre">${e(item.reason)}</span></p>` : ""}
<p class="muted small">Proposed by ${e(item.source || "an unnamed source")}${item.agent ? ` as the ${e(item.agent)} department` : ""}</p>
<form method="post" action="/inbox/${encodeURIComponent(item.id)}/decision">
<details${failed.draft ? " open" : ""}><summary>Add a note</summary><label class="field">Note for the agents (optional)<textarea name="note" rows="2" maxlength="1000">${e(failed.draft)}</textarea></label></details>
<div class="actions"><button class="primary" name="decision" value="approve">Approve<span class="visually-hidden">: ${e(title)}</span></button><button class="danger" name="decision" value="reject">Reject<span class="visually-hidden">: ${e(title)}</span></button></div>
</form>
${failed.html}
</article>`;
}

function runCard(run: Run, data: ApprovalPageData) {
  const failed = failure(data, "run", run.id);
  const id = e(run.id);
  return `<article aria-labelledby="run-${id}">
<div class="tags"><span class="tag attention">Needs you</span><h3 id="run-${id}">${e(run.agent)}</h3><span class="muted small">${e(whenLabel(run.updatedAt, data.timeZone))}${run.harness ? ` · ${e(run.harness)}` : ""}</span></div>
${run.summary ? `<p class="muted pre">${e(run.summary)}</p>` : ""}
<p class="pre"><strong>${e(run.needsDecision || "This run is waiting on you.")}</strong></p>
<form method="post" action="/runs/${encodeURIComponent(run.id)}/decision">
<input type="hidden" name="updatedAt" value="${e(run.updatedAt)}">
<label class="field">Your answer<textarea name="decision" rows="3" maxlength="2000" required>${e(failed.draft)}</textarea></label>
<div class="actions"><button class="primary" type="submit">Send answer<span class="visually-hidden"> to ${e(run.agent)}</span></button></div>
</form>
${failed.html}
</article>`;
}

function connectionCard(connection: ConnectionSummary, data: ApprovalPageData) {
  const { kind, facts } = connectionFacts(connection, data.timeZone);
  const failed = failure(data, "connection", connection.id);
  const id = e(connection.id);
  return `<article aria-labelledby="connection-${id}">
<div class="tags"><span class="tag">${e(kind)}</span><h3 id="connection-${id}">${e(connection.clientName)}</h3></div>
<div class="tags muted small">${facts.map((f) => `<span>${e(f)}</span>`).join("")}</div>
<form method="post" action="/connections/${encodeURIComponent(connection.id)}/revoke">
<div class="actions"><button class="danger" type="submit">Revoke<span class="visually-hidden">: ${e(connection.clientName)}</span></button></div>
</form>
${failed.html}
</article>`;
}

/** The connection cards; a revoke that failed for a connection no longer listed is explained above them. */
const connectionCards = (data: ApprovalPageData) =>
  data.connections.ok ? data.connections.value.map((c) => connectionCard(c, data)).join("") : "";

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
    ? `<ul class="plain" aria-label="Departments off schedule">${flagged
        .map(
          (h) =>
            `<li><span class="tag${h.overdue ? " attention" : ""}">${h.overdue ? "Overdue" : "Not run yet"}</span> <strong>${e(h.agent)} · ${e(h.routine)}</strong> <span class="muted small">${e(
              cadenceLabel(h.cadenceHours) ?? "",
            )} · ${h.lastRunAt ? `last ran ${e(whenLabel(h.lastRunAt, data.timeZone))}` : "hasn't run yet"}</span></li>`,
        )
        .join("")}</ul>`
    : `<p class="small"><span class="tag done">On schedule</span> ${m.heartbeat.length ? "Every scheduled routine ran on time." : "No department has a scheduled routine yet."}</p>`;
  return `<section aria-labelledby="health"><h2 id="health">Health</h2><p class="muted">The last 7 days.</p>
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
  )}</dl>
${list}</section>`;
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

/** One department in the roster, linking to its page. */
function departmentRow(department: AgentDefinition) {
  const routines = department.routines.map(routineLabel);
  return `<li><a href="/departments/${encodeURIComponent(department.name)}"><strong>${e(department.name)}</strong></a> <span class="muted small">${e(
    department.description,
  )}</span><div class="tags muted small">${[
    ...departmentFacts(department),
    routines.length ? `Routines: ${routines.join("; ")}` : "No routines",
  ]
    .map((f) => `<span>${e(f)}</span>`)
    .join("")}</div></li>`;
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
  const runs = data.runs.ok ? data.runs.value.map((run) => runCard(run, data)).join("") : "";
  const inbox = data.inbox.ok ? data.inbox.value.map((item) => proposalCard(item, data)).join("") : "";
  const lookupWarning =
    data.memories.failed && data.inbox.ok && data.inbox.value.length
      ? notice("warn", "Couldn't load all the memories these proposals change.")
      : "";
  return page(
    "The Mirror: what your agents need from you",
    `<header class="top"><div><h1>What the Mirror needs from you</h1><p class="muted">Answer your agents and decide what every session remembers. Only you can decide here.</p></div>
<form method="post" action="/logout"><button type="submit">Sign out</button></form></header>
${data.notice ? notice("ok", data.notice) : ""}
${section("needs-you", "Needs you", "Agent runs that stopped to ask you something.", data.runs, runs, "Nothing is waiting on you. When an agent needs a decision, its question shows up here.")}
${section(
  "inbox",
  "Inbox",
  "Changes your agents proposed to what every session loads. Approving applies the change.",
  data.inbox,
  lookupWarning + inbox,
  "No proposals to decide. When an agent proposes a memory, a pin or a department change, it waits here for you.",
)}
${section(
  "connections",
  "Connections",
  "Your machines' kit tokens and the connectors you approved. Revoking stops it at once; a machine reconnects with npm run setup -- --join, a connector by connecting again.",
  data.connections,
  connectionCards(data),
  "Nothing is connected. Setup connects this machine; claude.ai and ChatGPT connect through your MCP address.",
  unlistedConnectionFailure(data),
)}
${section(
  "departments",
  "Departments",
  "Your departments and how each runs. Open one to see its runs, memory log and exchanges.",
  data.departments,
  data.departments.ok ? `<ul class="plain">${data.departments.value.map(departmentRow).join("")}</ul>` : "",
  "No departments yet. Setup seeds the starter ones; agents propose new ones to your inbox.",
)}
${section(
  "exchanges",
  "Exchanges",
  "Questions departments asked each other, and the answers, newest first.",
  data.exchanges,
  data.exchanges.ok ? data.exchanges.value.map((x) => exchangeCard(x, data.timeZone)).join("") : "",
  "No exchanges yet. When a department asks another with ask_department, the thread shows here.",
)}
${memoryLogSection(data.memoryLog, data.timeZone, "/", data.logOp)}
${healthPanel(data)}`,
  );
}
