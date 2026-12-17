// What a service may touch, built once per request from the Worker's
// bindings and scoped to the verified owner: our own data through
// repositories, and the little configuration a service needs.
import type { Actor } from "./ops/core.ts";
import { agentDecisionsOn, type Env } from "./env.ts";
import { database } from "./db/client.ts";
import { idempotency, type IdempotencyService } from "./repositories/idempotency.ts";
import { connectionsRepo, type ConnectionsRepo } from "./repositories/connections.ts";
import { coverageRepo, type CoverageRepo } from "./repositories/coverage.ts";
import { mirrorRepo, type MirrorRepo } from "./repositories/mirror.ts";
import { draftsRepo, type DraftsRepo } from "./repositories/drafts.ts";
import { viewsRepo, type ViewsRepo } from "./repositories/views.ts";
import { ownerAccessRepo, type OwnerAccessRepo } from "./repositories/owner-access.ts";
import { spendRepo, type SpendRepo } from "./repositories/spend.ts";
import { integrationsRepo, type IntegrationsRepo } from "./repositories/integrations.ts";
import { telemetryRepo, type TelemetryRepo } from "./repositories/telemetry.ts";
import { cloudflareGateway, type CloudflareGateway } from "./gateways/cloudflare.ts";
import { feedbackGateway, type FeedbackGateway } from "./gateways/feedback.ts";
import { feedbackTarget } from "./models/feedback.ts";

// Everything a business handler may touch, already scoped to one owner.
export interface Repos {
  idempotency: IdempotencyService;
  connections: ConnectionsRepo;
  /** Read-only: what context coverage (mirror_metrics) counts. */
  coverage: CoverageRepo;
  mirror: MirrorRepo;
  /** Drafts agents publish for the owner, their versions and the owner's comments. */
  drafts: DraftsRepo;
  /** The owner's own views and the history of changes to them. */
  views: ViewsRepo;
  ownerAccess: OwnerAccessRepo;
  spend: SpendRepo;
  /** The apps the kit reported each machine's harnesses are connected to. */
  integrations: IntegrationsRepo;
  /** The install id and the week's per-harness session counts, for the daily usage report. */
  telemetry: TelemetryRepo;
  /** Cloudflare's usage analytics, when the owner stored a token for them; undefined otherwise. */
  cloudflare: CloudflareGateway | undefined;
  /** The agent-reports relay, unless reports are off (TELEMETRY off, or a copy on localhost); undefined then. */
  feedback: FeedbackGateway | undefined;
  /** This deployment's origin, for links a service hands back (login links). */
  origin: string;
  /** Whether the owner let their assistant apply inbox decisions on their instruction (AGENT_DECISIONS "on"). Off by default. */
  agentDecisions: boolean;
  /** The time zone this copy was set to (TIME_ZONE), if any, for the times a service words itself (the owner page's views). */
  timeZone: string | undefined;
}

export function reposFor(env: Env) {
  const db = database(env.DB);
  const cloudflare =
    env.CF_ANALYTICS_TOKEN && env.CF_ACCOUNT_ID
      ? cloudflareGateway({ token: env.CF_ANALYTICS_TOKEN, accountId: env.CF_ACCOUNT_ID })
      : undefined;
  const feedbackUrl = feedbackTarget(env);
  const feedback = feedbackUrl ? feedbackGateway(feedbackUrl) : undefined;
  return (actor: Actor): Repos => ({
    idempotency: idempotency(db, actor.ownerId, actor.clientId ?? actor.method),
    connections: connectionsRepo(env, db, actor.ownerId),
    coverage: coverageRepo(db, actor.ownerId),
    mirror: mirrorRepo(db, actor.ownerId),
    drafts: draftsRepo(db, actor.ownerId),
    views: viewsRepo(db, actor.ownerId),
    ownerAccess: ownerAccessRepo(db, actor.ownerId, env.OWNER_KEY_HASH),
    spend: spendRepo(db, actor.ownerId),
    integrations: integrationsRepo(db, actor.ownerId),
    telemetry: telemetryRepo(db, env.OAUTH_KV, actor.ownerId),
    cloudflare,
    feedback,
    origin: env.ORIGIN,
    agentDecisions: agentDecisionsOn(env.AGENT_DECISIONS),
    timeZone: env.TIME_ZONE,
  });
}
