import { createRegistry } from "../ops/core.ts";
import type { Repos } from "../repos.ts";
import { listConnections, revokeConnection } from "./connections.ts";
import { briefOperations } from "./briefs.ts";
import { draftOperations } from "./drafts.ts";
import { viewOperations } from "./views.ts";
import { departmentOperations } from "./departments.ts";
import { itemContextOperations } from "./item-context.ts";
import { memoryChangeOperations } from "./memory-changes.ts";
import { memoryLogOperations } from "./memory-log.ts";
import { mirrorOperations } from "./mirror.ts";
import { ownerOperations } from "./owner.ts";
import { appPassOperations } from "./app-pass.ts";
import { spendOperations } from "./spend.ts";
import { integrationOperations } from "./integrations.ts";
import { feedbackOperations } from "./feedback.ts";
import { appViewOperations } from "./app-views.ts";
import { op } from "./kit.ts";

// The complete set of private operations. Controllers expose only what is here.
export const registry = createRegistry<Repos>(op, [
  ...mirrorOperations,
  ...memoryLogOperations,
  ...memoryChangeOperations,
  ...departmentOperations,
  ...itemContextOperations,
  ...briefOperations,
  ...draftOperations,
  ...viewOperations,
  ...ownerOperations,
  ...appPassOperations,
  ...spendOperations,
  ...integrationOperations,
  ...feedbackOperations,
  ...appViewOperations,
  listConnections,
  revokeConnection,
]);
