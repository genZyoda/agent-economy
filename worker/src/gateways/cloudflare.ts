// Cloudflare's GraphQL Analytics API: how many Worker requests and D1 rows the
// owner's account used each day, so the spend page can say how close it runs
// to the Free allowance and what Workers Paid would charge beyond its own.
// Optional: it runs only when the owner stored a read-only "Account
// Analytics" token and their account id as Worker secrets. Answers are
// parsed with Zod, capped in size and treated as data.
import { z } from "zod";
import { AppError } from "../errors.ts";
import type { CloudflareDay } from "../models/spend.ts";

const ENDPOINT = "https://api.cloudflare.com/client/v4/graphql";
const TIMEOUT_MS = 5000;
const MAX_RESPONSE_BYTES = 500_000;

const QUERY = `query Usage($account: string!, $start: Date!, $end: Date!) {
  viewer {
    accounts(filter: { accountTag: $account }) {
      workers: workersInvocationsAdaptive(limit: 1000, filter: { date_geq: $start, date_leq: $end }) {
        sum { requests }
        dimensions { date }
      }
      d1: d1AnalyticsAdaptiveGroups(limit: 1000, filter: { date_geq: $start, date_leq: $end }) {
        sum { rowsRead rowsWritten }
        dimensions { date }
      }
    }
  }
}`;

const count = z.number().nonnegative().catch(0);
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Answer = z.object({
  data: z
    .object({
      viewer: z.object({
        accounts: z
          .array(
            z.object({
              workers: z.array(z.object({ sum: z.object({ requests: count }), dimensions: z.object({ date: Day }) })).max(1000),
              d1: z
                .array(z.object({ sum: z.object({ rowsRead: count, rowsWritten: count }), dimensions: z.object({ date: Day }) }))
                .max(1000),
            }),
          )
          .max(1),
      }),
    })
    .nullable()
    .optional(),
  errors: z
    .array(z.object({ message: z.string().max(500).optional() }))
    .nullable()
    .optional(),
});

export interface CloudflareGateway {
  /** Requests and D1 rows per day for days start..end, inclusive (YYYY-MM-DD), waiting at most timeoutMs (default 5 s). */
  usage(start: string, end: string, timeoutMs?: number): Promise<CloudflareDay[]>;
}

export function cloudflareGateway({
  token,
  accountId,
  fetch: send = fetch,
}: {
  token: string;
  accountId: string;
  fetch?: typeof fetch;
}): CloudflareGateway {
  return {
    async usage(start, end, timeoutMs = TIMEOUT_MS) {
      let response: Response;
      try {
        response = await send(ENDPOINT, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ query: QUERY, variables: { account: accountId, start, end } }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        throw new AppError("unavailable", "Cloudflare's analytics didn't answer in time.");
      }
      if (response.status === 401 || response.status === 403)
        throw new AppError("forbidden", "Cloudflare refused the analytics token. It needs Account Analytics: Read on this account.");
      if (response.status === 429) throw new AppError("rate_limited", "Cloudflare's analytics asked to slow down. Try again in a minute.");
      if (!response.ok) throw new AppError("unavailable", `Cloudflare's analytics answered HTTP ${response.status}.`);
      const text = await response.text();
      if (text.length > MAX_RESPONSE_BYTES) throw new AppError("unavailable", "Cloudflare's analytics answer was too large.");
      let parsed: z.infer<typeof Answer>;
      try {
        parsed = Answer.parse(JSON.parse(text));
      } catch {
        throw new AppError("unavailable", "Cloudflare's analytics answer was not in the expected shape.");
      }
      // GraphQL reports failures in the body with HTTP 200; their text is Cloudflare's, so it is not passed on.
      if (parsed.errors?.length)
        throw new AppError("unavailable", "Cloudflare's analytics refused the query. Check the account id and token.");
      const account = parsed.data?.viewer.accounts[0];
      if (!account) throw new AppError("unavailable", "Cloudflare's analytics knows no account with that id for this token.");
      const days = new Map<string, CloudflareDay>();
      const dayOf = (date: string) => {
        const found = days.get(date) ?? { day: date, requests: 0, d1RowsRead: 0, d1RowsWritten: 0 };
        days.set(date, found);
        return found;
      };
      for (const row of account.workers) dayOf(row.dimensions.date).requests += row.sum.requests;
      for (const row of account.d1) {
        const day = dayOf(row.dimensions.date);
        day.d1RowsRead += row.sum.rowsRead;
        day.d1RowsWritten += row.sum.rowsWritten;
      }
      return [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
    },
  };
}
