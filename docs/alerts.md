# Error reports and outage alerts

Two optional ways to have problems with your back office reach an agent without you noticing them first.

## Error reports (optional)

Connect an error tracker and every new or reopened error becomes a run for
your `cto` department (Employee 0 without one), with the job
`error-triage`. Life Journey, when it hands work to T3 Code, starts a session
for each such run in your agent project, so an agent looks into every error
without you pressing anything; its menu has a switch to turn that off. The
back office still never calls a model: it only files the run.

Today the tracker is [Sentry](https://sentry.io), through an internal
integration in your own Sentry organisation:

1. In Sentry, **Settings → Developer Settings → Custom Integrations → Create
   New Integration → Internal Integration**. Set the webhook URL to
   `https://<your back office>/v1/hooks/sentry`, give it **Issue & Event:
   Read**, tick the **issue** webhook, and save.
2. Copy its **Client Secret** and store it in your Worker:
   `npx wrangler secret put SENTRY_WEBHOOK_SECRET --config worker/wrangler.jsonc`
   (it is read from standard input, so you can pipe it in).

Until that secret is set, `/v1/hooks/sentry` answers 404. A delivery counts
only with Sentry's signature over its exact body; a new issue files run
`sentry-<short id>` once however often Sentry retries, a reopened one files
one run per day it reopens, resolving or archiving files nothing, and no
more than 20 error runs are open at once. Text that came from the error
(its title, where it happened) is cleaned so it can't form a link or
formatting, and is labelled as data in the run. Until a session claims a run by adding its
thread link, nothing else can rename, rewrite or close it; to take one on by
hand (with Life Journey's switch off, say), send the thread link, or any link
to where the work happens, in the same report as your first change.

## Outage alerts (optional)

Error reports go through the back office's database, so they can't arrive
while the database itself is down: on Cloudflare's Free plan, D1's daily
allowance is shared by every database on your account, and past it every
request fails until midnight UTC. For that, and for any other server error,
the Worker can tell an address of your choice directly, without touching D1:

```sh
npx wrangler secret put ALERT_WEBHOOK_URL --config worker/wrangler.jsonc
# optional: sign each alert
npx wrangler secret put ALERT_WEBHOOK_SECRET --config worker/wrangler.jsonc
```

Point it at something that starts an agent session per request, such as your
agent app's webhook trigger, with a prompt that says what to do: find the cause,
fix it through a pull request, and tell you. Each alert is a small JSON
object with fixed fields only (`source`, `kind`, `id`, `status`, `route`,
`reason`, `origin`, `at`; `reason` is `d1_daily_limit` when D1 refused the
day's work, otherwise `server_error`), never anything a request contained.
With the secret set, it carries `X-Agent-Economy-Signature: sha256=<hex>`, the
HMAC-SHA256 of the body. The same failure (route, status and reason) alerts
once per 30-minute window from each Worker instance, with the same `id`, so
have the receiver drop repeats of an `id`; only https addresses are used. When D1's limit is
hit, requests answer 503 saying the allowance comes back at midnight UTC.

To watch that these paths still work from a monitor of your own, store a
token for it and have the monitor read `GET /v1/health/alerts` with
`Authorization: Bearer <token>`:

```sh
npx wrangler secret put ALERTS_HEALTH_TOKEN --config worker/wrangler.jsonc
```

It answers `{ "checkedAt", "checks": [{ "name", "ok", "lastEventAt", "detail", "count"? }] }`
with three checks: `sentry-webhook` (the secret is set; the last signed
delivery), `outage-path` (the address is set; the last alert a receiver took)
and `alert-runs` (runs filed from error reports in the last 7 days; `ok` is
false when the database can't be read). Only yes/no, fixed words, a count and
times. The times are kept outside D1, so it still answers while D1 is down.
That token opens this one read and nothing else; without it the route isn't
there.
