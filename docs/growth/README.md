# Growth in the control plane

Open **Growth** at `/growth` on the admin origin. The question is whether
developers keep receiving verified events after getting one to their app.
A workspace is the unit. One person can own several and a team can share one.

## Population

The signup cohort covers today so far and the preceding 89 UTC dates.
Directory creation time determines membership. Count each current workspace
once, including those without environments. Join activity only from its
current shared environments. A deleted workspace disappears, and deleting
an environment can remove observations or move the observed first event.
Membership changes can reclassify a workspace.

Exclude workspaces with any current operator member and the entire workspace
owning the configured Acme report target. If a configured canary cannot be
read the query fails, so its traffic cannot silently inflate the result.
Production prefers the stable `DOGFOOD_WORKSPACE_ID` secret and falls back
to `DOGFOOD_ENVIRONMENT_ID`. The optional `DURABLEHOOKS_GROWTH_EXCLUDE`
secret adds comma-separated workspace or environment IDs. Use workspace
IDs for internal projects and former targets. Environment IDs resolve via
the directory, then via retained ledger attribution after deletion. A target
deleted before attribution may have no known owner. The screen warns when
the list is empty or any ID is unresolved. Unmarked internal use can count.
Names have no effect.

## Reading the numbers

- **First verified receipt** counts new workspaces with a signature-verified,
  non-generated request. Count at acceptance or verified release from hold.
  A source can receive before it has a destination. Exclude relay-only
  routes, include mixed routes once. Unsigned traffic and failed checks
  (even in report mode) do not qualify.
- **First successful delivery** counts new workspaces with a hosted 2xx
  for a verified non-test request in or after their first observed receipt
  hour. A replay may be the first success. A signature can come from a
  sandbox or anyone holding a signing key. An HTTP response cannot prove
  endpoint ownership or downstream processing. The counters contain no
  event IDs, so the first receipt and first success can be different events.
- **Time to activation** is the median difference between signup and
  first successful delivery UTC hour buckets among activated workspaces.
  The middle pair is averaged for even samples. Zero means the same hour.
  No activations means no median.
- **Day 7 and day 30** use the activation UTC date as day zero. The numerator
  is a distinct workspace with another qualifying receipt on exactly that
  date plus 7 or 30 days. Retries and replays alone cannot qualify.
  The denominator includes only activations whose entire target day has
  ended, separately for each horizon. Pending means no eligible denominator.
  Counts are shown at every size, with percentages from ten eligible
  workspaces. Small samples are descriptive.
- **Failures recovered** counts successful hosted verified delivery runs
  in the cohort from the first receipt hour with at least one automatic
  retry in that run. Fanout can count multiple times. A manual replay
  resets retries, so a first-try replay success adds no recovery.
- **Free to paid** divides new workspaces with a recorded subscription or
  a completed subscription cycle by all new workspaces. Free is the starting
  plan. Includes past-due and lapsed subscriptions, excludes grants alone.
  It measures subscription adoption, without confirming an invoice payment.
- **Estimated MRR** covers all current external workspaces, regardless of
  signup date. Sum standard monthly USD prices for active subscriptions
  within their recorded period, including scheduled cancellations until
  period end. Exclude grants, grace, past due, taxes, overages and discounts.
  The billing cache can lag. Missing subscription history contributes
  nothing. A zero is no qualifying record, even with billing disabled.
- **Infrastructure estimate** uses the [planning rate](../billing.md#retention)
  of $40 per million reported billable deliveries for the previous 30
  complete UTC dates. Includes internal and deleted environments because
  they cost money too. No rows means unavailable. Partial history can
  understate the estimate. Actual Cloudflare invoices are unavailable.
  Do not use the difference from MRR as profit.

The three verified counters start when the environment migrates. There is
no backfill or coverage guarantee. Before the rollout has aged through the
window, older signups can have missing or late firsts. Zero always means
none observed. Late reports can revise even mature cohorts. The ledger
keeps the latest explicit version of each verified counter, so repeated
reports do not add activity. Follow the [Meter and Admin rollout
procedure](../usage.md#verified-counter-rollout-and-rollback) to preserve
verified history during producer rollbacks and environment deletion.
Reads across the two databases are independent snapshots. The screen refreshes each minute.
It does not use best-effort milestone notices, browser analytics, user
identifiers from analytics, webhook contents, URLs or credentials.

## Reproduce the local demo

In a fresh checkout with no local workspaces, install dependencies, start
this command once to create both local databases, then stop that process
with Ctrl-C. Choose unused ports and a unique stage.

```sh
DURABLEHOOKS_AUTH=true DURABLEHOOKS_OPERATORS=growth@example.test \
DURABLEHOOKS_GROWTH_EXCLUDE=org_synthetic DURABLEHOOKS_DESTINATIONS=any \
DURABLEHOOKS_DEV_INGEST_PORT=5940 DURABLEHOOKS_DEV_API_PORT=5941 \
DURABLEHOOKS_DEV_WEB_PORT=5942 DURABLEHOOKS_DEV_ADMIN_PORT=5943 \
bun alchemy dev --stage dev_growth_1d376
```

Run `python3 docs/growth/seed.py` from the root while stopped. It writes
synthetic reporting rows only to the two local SQLite files and refuses a
populated directory. Restart the same command. Create the local operator
account once, using a disposable password.

```sh
curl -sS -o /dev/null -w '%{http_code}\n' http://localhost:5941/api/auth/sign-up/email \
  -H 'Origin: http://localhost:5941' -H 'Content-Type: application/json' \
  -d '{"name":"Demo operator","email":"growth@example.test","password":"local-demo-only-5941"}'
```

Sign in at <http://localhost:5943/growth>. Expect 24 workspaces, 18 verified
receivers, 14 activations, 9 of 14 returning on day 7 and 6 of 11 on day 30.
The fixture simulates ledger and subscription records without sending a
webhook or contacting a payment provider.

![Growth in light mode](desktop.png)

[Mobile view in dark mode](mobile.png)

## PostHog

Use a Trends insight for each event below. Filter on `source = server`,
choose **Property value → Sum → count** and use UTC. Counting events counts
nonempty hours. Unique users and funnels only make sense for the separate
opted-in browser events. Each server event has its own random ID.

| Event                         | What contributes                                                                                                                                                       |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `page requests`               | Successful HTML GETs served by Web, including dashboard documents and bots. Excludes tools, redirects, 304s, assets and client-side navigation.                        |
| `connections created`         | New routes added by successful API connect or provider setup, including OAuth completion. Idempotent retries do not count.                                             |
| `signups`                     | Account records created in the hour and still present when read, including unconfirmed accounts.                                                                       |
| `first successful deliveries` | Growth activations in that hour, once per eligible workspace in the 90-day signup cohort. Uses Growth's operator, local environment, canary and configured exclusions. |
| `webhooks received`           | The ledger's `requests` meter, including releases.                                                                                                                     |
| `delivery failures`           | The ledger's `failed` meter, not individual attempt errors.                                                                                                            |
| `subscription conversions`    | First recorded billing period start per workspace. Renewals and manual grants do not count.                                                                            |

Only activations use Growth exclusions. The other totals cover the platform.
For page and connection counts, Web and API skip requests carrying
`Sec-GPC: 1` or the `dh-no-count=1` preference cookie. A previously stored
local refusal reaches the server after an analytics-enabled page loads.
A separate CLI or API client does not share that browser preference.

The hosted deploy enables these totals with the existing public project
key mapped to `DURABLEHOOKS_POSTHOG_SERVER_KEY`. Set the repository variable `DURABLEHOOKS_POSTHOG_AGGREGATES` to
`false` to disable them on the next deploy. With no project key the
workflow disables both paths. Local stacks leave the server key unset.

The admin cron checks every five minutes. It starts with the latest UTC
hour that ended at least 15 minutes ago. It freezes nonzero totals in Usage
before calling PostHog, reuses event UUIDs on retry and advances one hour
per tick. A failed send logs `Hourly product analytics pending`. Queue
receipts deduplicate by transport ID. Usage retains a workspace activation
marker for the cohort and retry window so deleting a shared environment
cannot count the workspace twice. No workspace ID goes to PostHog. Old receipts are pruned in batches,
and pending exports expire after the 48-hour catch-up window. A longer
outage can leave gaps. Late reports and subsequent corrections do not
rewrite a frozen hour. Use the ledger for billing and reconciliation.

For a daily series across all seven metrics in PostHog SQL use

```sql
SELECT toDate(timestamp, 'UTC') AS day, event, sum(toInt64(properties.count)) AS total
FROM events
WHERE properties.source = 'server'
  AND event IN ('page requests', 'connections created', 'signups',
    'first successful deliveries', 'webhooks received', 'delivery failures',
    'subscription conversions')
GROUP BY day, event
ORDER BY day, event
```

### Internal hosted MCP investigations

Enroll only dedicated internal environments whose operators agree to
measurement. Set `DURABLEHOOKS_MCP_DOGFOOD_ENVIRONMENTS` for people and
`DURABLEHOOKS_MCP_PROBE_ENVIRONMENTS` for synthetic checks. Both take
comma-separated environment IDs and default to empty. A malformed list
disables both groups. An environment present in both lists is excluded.
Removing an ID stops new counts on the next deploy. The server project
key must be enabled. Requests with `Sec-GPC: 1` or `dh-no-count=1` skip
counting and cannot report outcomes. A browser preference may be absent
from an agent's requests.

Sum `count` on server events with the prefix `mcp dogfood ` or `mcp probe `.
Keep those series separate. Each authenticated call can contribute to
several counters.

| Suffix                | What contributes                                                                                                        |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `successful reads`    | Successful webhook read tools. Excludes protocol calls, operation polling and write proposals.                          |
| `investigation reads` | The subset examining outgoing events, requests, deliveries, timelines, issues, delivery metrics or destination health.  |
| `failed calls`        | Invalid tool calls, scope refusals and tool errors. Excludes authentication failures and rejected internal submissions. |
| `missing tools`       | The subset calling a name outside the server catalog. A tool requiring another grant does not count as missing.         |

Only enrolled human operators can submit `report_investigation_outcome`.
Ask for permission for each report and send `consent: true` only when
the operator agrees. Submit once without retries. Choose `diagnosed`
or `unresolved`. Report whether the operator needed the dashboard,
the API, both or neither. Each surface used increments its own
`dashboard fallbacks` or `api fallbacks` count. Set `missingCapability`
when a missing feature blocked the investigation, even if the agent
never called an unknown tool. This increments `missing capabilities`.

For a diagnosis with a known elapsed time, measure from the start of
the investigation to the diagnosis. Use `under_1m`, `1_to_5m` (under
five minutes), `5_to_15m` (through fifteen minutes) or `over_15m`.
The corresponding suffixes are `diagnosed under 1m`, `diagnosed 1 to 5m`,
`diagnosed 5 to 15m` and `diagnosed over 15m`. Omit unknown times.

Reports are voluntary and may be incomplete. Read counts cannot establish
how many cases or people were involved. Queue labels contain no tool
names, case details, identifiers, arguments, credentials or webhook
contents. No offline activity is collected.
