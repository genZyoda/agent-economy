// What a service may touch, built once per request from the Worker's
// bindings and scoped to the verified owner: our own data through
// repositories, and the little configuration a service needs.
import type { Actor } from "./ops/core.ts";
import type { Env } from "./env.ts";
import { database } from "./db/client.ts";
import { idempotency, type IdempotencyService } from "./repositories/idempotency.ts";
import { connectionsRepo, type ConnectionsRepo } from "./repositories/connections.ts";
import { coverageRepo, type CoverageRepo } from "./repositories/coverage.ts";
import { mirrorRepo, type MirrorRepo } from "./repositories/mirror.ts";
import { ownerAccessRepo, type OwnerAccessRepo } from "./repositories/owner-access.ts";
import { spendRepo, type SpendRepo } from "./repositories/spend.ts";
import { cloudflareGateway, type CloudflareGateway } from "./gateways/cloudflare.ts";

// Everything a business handler may touch, already scoped to one owner.
export interface Repos {
  idempotency: IdempotencyService;
  connections: ConnectionsRepo;
  /** Read-only: what context coverage (mirror_metrics) counts. */
  coverage: CoverageRepo;
  mirror: MirrorRepo;
  ownerAccess: OwnerAccessRepo;
  spend: SpendRepo;
  /** Cloudflare's usage analytics, when the owner stored a token for them; undefined otherwise. */
  cloudflare: CloudflareGateway | undefined;
  /** This deployment's origin, for links a service hands back (login links). */
  origin: string;
}

export function reposFor(env: Env) {
  const db = database(env.DB);
  const cloudflare =
    env.CF_ANALYTICS_TOKEN && env.CF_ACCOUNT_ID
      ? cloudflareGateway({ token: env.CF_ANALYTICS_TOKEN, accountId: env.CF_ACCOUNT_ID })
      : undefined;
  return (actor: Actor): Repos => ({
    idempotency: idempotency(db, actor.ownerId, actor.clientId ?? actor.method),
    connections: connectionsRepo(env, db, actor.ownerId),
    coverage: coverageRepo(db, actor.ownerId),
    mirror: mirrorRepo(db, actor.ownerId),
    ownerAccess: ownerAccessRepo(db, actor.ownerId, env.OWNER_KEY_HASH),
    spend: spendRepo(db, actor.ownerId),
    cloudflare,
    origin: env.ORIGIN,
  });
}
