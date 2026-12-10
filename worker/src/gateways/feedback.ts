// The agent-reports relay: one POST of an already-scrubbed report to the
// maintainer's collector, which files it as a public GitHub issue. It never
// throws and never reads the answer beyond its status, so a slow or missing
// relay can't affect anything else the Worker does.
import type { FeedbackReport } from "../models/feedback.ts";

const TIMEOUT_MS = 4000;

/** What became of one report: the relay took it, refused it (its 4xx), or couldn't be reached in time. */
export type FeedbackDelivery = "accepted" | "refused" | "unreachable";

export interface FeedbackGateway {
  send(report: FeedbackReport): Promise<FeedbackDelivery>;
}

export function feedbackGateway(url: string, fetcher: typeof fetch = fetch): FeedbackGateway {
  return {
    async send(report) {
      try {
        const response = await fetcher(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(report),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        await response.body?.cancel();
        if (response.ok) return "accepted";
        return response.status >= 400 && response.status < 500 ? "refused" : "unreachable";
      } catch {
        return "unreachable";
      }
    },
  };
}
