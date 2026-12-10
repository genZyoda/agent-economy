// Who a caller says it is acting as (`as`), and where that lets it write
// memory. The rules are models/departments.ts; this looks up the departments
// they need. `as` is a declared identity, a guardrail rather than
// authentication: every agent on a machine shares one kit token, so nothing
// here grants a caller more than its credential already allows.
import type { Actor } from "../ops/core.ts";
import { AppError } from "../errors.ts";
import { EMPLOYEE_0, writeScope, type WriteScope } from "../models/departments.ts";
import type { AgentDefinition } from "../models/mirror.ts";
import type { Repos } from "../repos.ts";
import { RecordId } from "./schemas.ts";

/** Only the owner changes what every session loads directly (on the approval page, or by seeding during setup); assistants propose. */
export const appliesDirectly = (actor: Actor) => actor.method === "session" || actor.method === "owner_key";

/**
 * The department a run is filed under, or null for Employee 0's own. A name that isn't on the roster is refused, so the
 * runs queue and the heartbeat only ever show real departments.
 */
export async function resolveRunAgent(repos: Repos, agent: string): Promise<AgentDefinition | null> {
  if (agent === EMPLOYEE_0) return null;
  const department = await repos.mirror.agents.get(agent);
  if (!department)
    throw AppError.invalid(
      `There is no department named "${agent}". File the run under a department on the roster (list_agents shows them) or "${EMPLOYEE_0}".`,
    );
  return department;
}

/** The department a caller acts as, or null for Employee 0. A name that isn't a department is refused. */
export async function resolveAs(repos: Repos, as: string | undefined): Promise<AgentDefinition | null> {
  if (!as || as === EMPLOYEE_0) return null;
  const department = await repos.mirror.agents.get(as);
  if (!department) throw AppError.invalid(`There is no department named "${as}". Leave "as" out when you are Employee 0.`);
  return department;
}

/** What the memory log records as the writer: the declared name, "owner" for the owner, or "" for an assistant that didn't say. */
export const agentLabel = (actor: Actor, as: string | undefined) => as ?? (appliesDirectly(actor) ? "owner" : "");

const DIRECT: WriteScope = { kind: "direct" };

/** Where this caller may write into `namespace`. The owner writes anywhere directly. */
export async function scopeFor(repos: Repos, actor: Actor, namespace: string, as: AgentDefinition | null): Promise<WriteScope> {
  if (appliesDirectly(actor)) return DIRECT;
  const departments = await repos.mirror.agents.list();
  return writeScope({ namespace, as, departments, mode: await repos.mirror.settings.memoryMode() });
}

/** The optional `runId` every memory call takes: the run its brief gave, so the call's memory activity is tied to that run. */
export const RunIdInput = RecordId.optional().describe(
  "The run you are working in: pass your brief's run id on every mirror call, so this activity shows under that run.",
);

/**
 * The run a memory call says it belongs to, checked before anything is logged under it. A run that doesn't exist, or
 * that belongs to another department than the declared `as`, is refused (400), so the log never ties activity to the
 * wrong run. Employee 0 (no `as`) may name any existing run. A call that also says which session it is in ties that
 * session to the run, while the run has none, so a run can be traced to the session that worked it.
 */
export async function resolveRun(
  repos: Repos,
  runId: string | undefined,
  as: string | undefined,
  sessionId?: string,
): Promise<string | null> {
  if (runId === undefined) return null;
  const run = await repos.mirror.runs.get(runId);
  if (!run) throw AppError.invalid(`There is no run with id "${runId}". Pass the run id from your brief, or leave runId out.`);
  const department = as && as !== EMPLOYEE_0 ? as : null;
  if (department && run.agent !== department)
    throw AppError.invalid(`That run belongs to the ${run.agent} department, not ${department}. Pass your own run's id.`);
  if (sessionId && !run.sessionId) await repos.mirror.runs.attachSession(run.id, sessionId);
  return run.id;
}
