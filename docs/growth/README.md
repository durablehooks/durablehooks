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
