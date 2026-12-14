// Integrations: which apps the owner's harnesses are connected to. The kit
// reports them as the owner works (from each session's own tool list, and
// from adapters for sources that aren't MCP, such as X through T3 Code's Grok
// provider); the desktop app and the agents read the merged list. Names and statuses only.
import { z } from "@hono/zod-openapi";
import { AppError } from "../errors.ts";
import { ownerOnly } from "../ops/core.ts";
import {
  APP_SLUG,
  INTEGRATION_KINDS,
  INTEGRATION_LIMITS,
  INTEGRATION_SOURCES,
  INTEGRATION_STATUSES,
  mergeIntegrations,
} from "../models/integrations.ts";
import { op } from "./kit.ts";
import { Timestamp } from "./schemas.ts";

const read = ownerOnly({ permissions: ["mirror:read"], http: ["session", "oauth"], mcp: ["oauth"] });
// The kit reports over HTTP with its token; a model never reports its own tools.
const record = ownerOnly({ permissions: ["mirror:write"], http: ["session", "oauth"] });
// Hiding only changes what the desktop app and the briefs look at, and Restore undoes it: it decides nothing, so the
// desktop app's own token (or any token with write access) can do it, as well as the approval page.
const hide = ownerOnly({ permissions: ["mirror:write"], http: ["session", "oauth"] });

const DAY_MS = 86_400_000;

const ReportedIntegration = z.object({
  app: z.string().regex(APP_SLUG, "Use a slug: lowercase letters, digits and dashes."),
  name: z.string().trim().min(1).max(INTEGRATION_LIMITS.name).describe("What the harness calls it, e.g. Gmail."),
  kind: z.enum(INTEGRATION_KINDS),
  status: z.enum(INTEGRATION_STATUSES),
  lastUsedAt: z.string().datetime().nullable().default(null).describe("When a session last called one of its tools."),
});

const SourceReport = z.object({
  source: z.enum(INTEGRATION_SOURCES),
  integrations: z
    .array(ReportedIntegration)
    .max(INTEGRATION_LIMITS.perSource)
    .refine((list) => new Set(list.map((i) => i.app)).size === list.length, "List each app once per source."),
});

export const reportIntegrations = op.define({
  id: "mirror.reportIntegrations",
  description:
    "For the kit: the apps this machine's harnesses are connected to, per source. Each source's list replaces this " +
    "machine's earlier one for that source, so an app that disappeared is dropped; an empty list clears the source. " +
    "Names and statuses only: never a URL, token, account or anything a tool returned.",
  input: z.object({
    machine: z.string().trim().min(1).max(INTEGRATION_LIMITS.machine).describe("A label for the machine, e.g. its host name."),
    sources: z
      .array(SourceReport)
      .min(1)
      .max(INTEGRATION_SOURCES.length)
      .refine((list) => new Set(list.map((s) => s.source)).size === list.length, "Send each source once."),
  }),
  output: z.object({ recorded: z.number().int() }),
  auth: record,
  changes: ["integrations"],
  http: { method: "POST", path: "/v1/mirror/integrations", body: ["machine", "sources"], maxBodyBytes: 60_000 },
  async execute({ input, repos }) {
    const now = new Date();
    const reportedAt = now.toISOString();
    const rows = input.sources.flatMap((s) => s.integrations.map((i) => ({ ...i, machine: input.machine, source: s.source, reportedAt })));
    const recorded = await repos.integrations.replace(
      input.machine,
      input.sources.map((s) => s.source),
      rows,
    );
    await repos.integrations.pruneBefore(new Date(now.getTime() - INTEGRATION_LIMITS.staleDays * DAY_MS).toISOString());
    return { recorded };
  },
});

const IntegrationSchema = z.object({
  app: z.string(),
  name: z.string(),
  kind: z.enum(INTEGRATION_KINDS),
  status: z.enum(INTEGRATION_STATUSES).describe("The best status any machine reports: ok, needs-auth or failed."),
  sources: z.array(z.enum(INTEGRATION_SOURCES)),
  machines: z.array(z.string()),
  lastUsedAt: Timestamp.nullable(),
  reportedAt: Timestamp,
  hidden: z.boolean().describe("The owner removed it: leave it out of briefs and the desktop app."),
});

export const listIntegrations = op.define({
  id: "mirror.listIntegrations",
  description:
    "The apps the owner's harnesses are connected to (MCP servers, claude.ai connectors, and sources such as an X agent " +
    "a harness provides), merged across machines, with whether each works. Each app's slug is the `app` to use in a " +
    "queue brief's lines, so what a brief pulls from it lands in that app's folder. Names and statuses only. Apps the " +
    "owner removed are left out unless hidden is include; never read a hidden one.",
  input: z.object({
    hidden: z
      .enum(["exclude", "include"])
      .default("exclude")
      .describe("include also lists the apps the owner removed, marked hidden, for the desktop app's Hidden list."),
  }),
  output: z.object({ integrations: z.array(IntegrationSchema) }),
  auth: read,
  http: { method: "GET", path: "/v1/mirror/integrations", query: ["hidden"] },
  mcp: { name: "list_integrations", title: "List integrations", readOnly: true, destructive: false },
  async execute({ input, repos }) {
    const since = new Date(Date.now() - INTEGRATION_LIMITS.staleDays * DAY_MS).toISOString();
    const [rows, hidden] = await Promise.all([repos.integrations.list(since), repos.integrations.hiddenApps()]);
    const merged = mergeIntegrations(rows, hidden);
    return { integrations: input.hidden === "include" ? merged : merged.filter((i) => !i.hidden) };
  },
});

export const setIntegrationHidden = op.define({
  id: "mirror.setIntegrationHidden",
  description:
    "For the owner, from the desktop app: remove an integration from the desktop app and the briefs, or restore it. " +
    "It stays hidden when detection reports it again. This only hides it: disconnecting happens in the harness.",
  input: z.object({
    app: z.string().regex(APP_SLUG, "Use the integration's slug."),
    hidden: z.boolean(),
  }),
  output: z.object({ app: z.string(), hidden: z.boolean() }),
  auth: hide,
  changes: ["integrations"],
  http: { method: "POST", path: "/v1/mirror/integrations/{app}/hidden", params: ["app"], body: ["hidden"] },
  async execute({ input, repos }) {
    const outcome = await repos.integrations.setHidden(input.app, input.hidden, new Date().toISOString());
    if (outcome === "full")
      throw new AppError("conflict", `You have ${INTEGRATION_LIMITS.hidden} integrations hidden already. Restore one to hide another.`);
    return { app: input.app, hidden: input.hidden };
  },
});

export const integrationOperations = [reportIntegrations, listIntegrations, setIntegrationHidden] as const;
