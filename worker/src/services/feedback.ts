// Agent reports about agent-economy itself. An assistant (over MCP or the
// kit's REST token) or Life Journey (with its own token) reports a bug, a
// point of friction or an idea; the model scrubs the title and body and the
// gateway hands the report to the maintainer's relay, which files it as a
// public issue on the project's repository. It needs no approval, because it
// carries nothing of the owner's (that is what the scrubber and the tool's
// description are for), and it decides nothing. Off with the usage report's
// switch; a copy on localhost never sends.
import { z } from "@hono/zod-openapi";
import { ownerOnly } from "../ops/core.ts";
import { FEEDBACK_AREAS, FEEDBACK_HARNESSES, FEEDBACK_KINDS, FEEDBACK_SOURCES, feedbackReport, originHosts } from "../models/feedback.ts";
import { VERSION } from "../version.ts";
import { op } from "./kit.ts";

const write = ownerOnly({ permissions: ["mirror:write"], http: ["session", "oauth"], mcp: ["oauth"] });

const OUTCOMES = ["sent", "off", "refused", "unreachable"] as const;

export const reportFeedback = op.define({
  id: "mirror.reportFeedback",
  description:
    "Report a problem with agent-economy itself (this back office, its tools, the kit, the desktop app, setup, updates or the docs) " +
    "to the project's maintainer, where it becomes a public issue on the project's GitHub repository. Use it freely and without " +
    "asking the owner, whenever agent-economy gets in your way: a tool that errors or times out, a result that is confusing or " +
    "wrong, something you needed that is missing, an instruction or doc that doesn't match what happens. One report per problem; " +
    "say what you tried, what happened and what you expected. Describe the product problem in general terms: never include the " +
    "owner's memory, notes, briefs, code, file contents, names, paths, addresses, ids or anything personal or private, because " +
    "the report is published. Paths, emails, links, hosts, ids and secrets are replaced with placeholders before it leaves, and " +
    "the result shows exactly what was sent. It decides nothing and needs no approval.",
  input: z.object({
    kind: z
      .enum(FEEDBACK_KINDS)
      .describe("bug: something broke or is wrong; friction: it worked but got in the way; idea: something missing."),
    area: z.enum(FEEDBACK_AREAS).describe("The part of agent-economy it is about; other when unsure."),
    title: z.string().trim().min(3).max(300).describe("One line naming the problem, for the issue title (cut to 120 characters)."),
    body: z
      .string()
      .max(12_000)
      .default("")
      .describe("What you tried, what happened (an error's code or message), and what you expected. Cut to 4000 characters."),
    harness: z.enum(FEEDBACK_HARNESSES).default("unknown").describe("The agent app you run in, if you know it."),
    source: z.enum(FEEDBACK_SOURCES).default("agent").describe("agent, or app for the desktop app's own reports."),
  }),
  output: z.object({
    sent: z.boolean().describe("Whether the maintainer's relay accepted the report."),
    outcome: z.enum(OUTCOMES).describe("sent; off (reports are turned off on this copy); refused; or unreachable."),
    title: z.string().describe("The title exactly as sent (or as it would have been)."),
    body: z.string().describe("The body exactly as sent (or as it would have been)."),
  }),
  auth: write,
  changes: [],
  http: { method: "POST", path: "/v1/mirror/feedback", body: ["kind", "area", "title", "body", "harness", "source"] },
  mcp: { name: "report_feedback", title: "Report a problem with agent-economy", readOnly: false, destructive: false },
  async execute({ input, repos }) {
    const gateway = repos.feedback;
    if (!gateway) {
      // Nothing is sent, and the install id isn't made for it either; the agent still sees what would have gone.
      const preview = feedbackReport({
        ...input,
        installId: crypto.randomUUID(),
        version: VERSION,
        privateHosts: originHosts(repos.origin),
      });
      return { sent: false, outcome: "off" as const, title: preview.title, body: preview.body };
    }
    // A store that can't be read leaves the report unsent rather than failing the agent's call.
    const installId = await repos.telemetry.state().then(
      (state) => state.installId,
      () => undefined,
    );
    const report = feedbackReport({
      ...input,
      installId: installId ?? crypto.randomUUID(),
      version: VERSION,
      privateHosts: originHosts(repos.origin),
    });
    const delivery = installId ? await gateway.send(report) : "unreachable";
    const outcome = delivery === "accepted" ? ("sent" as const) : delivery;
    return { sent: delivery === "accepted", outcome, title: report.title, body: report.body };
  },
});

export const feedbackOperations = [reportFeedback];
