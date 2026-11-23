import { operationKit } from "../ops/core.ts";
import type { Repos } from "../repos.ts";

/** The operation kit every service defines its operations with. */
export const op = operationKit<Repos>();
