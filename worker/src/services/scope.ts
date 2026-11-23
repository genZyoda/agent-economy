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

/** Only the owner changes what every session loads directly (on the approval page, or by seeding during setup); assistants propose. */
export const appliesDirectly = (actor: Actor) => actor.method === "session" || actor.method === "owner_key";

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
  return writeScope({ namespace, as, departments });
}
