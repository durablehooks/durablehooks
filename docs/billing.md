# Plans, limits and retention: design

What a workspace's plan allows, how it is counted and enforced, and how
long an environment keeps its history. Decided by the owner on
2026-12-11 (prices, the unit, the provider, the period); this note says
how it is built. The [customer guide](../apps/web/content/docs/plans-and-usage.md)
and pricing page describe the same plans. With billing off the pricing
page shows a preview and no checkout instructions.

## The plans

|                                                 | Free            | Pro            | Scale          |
| ----------------------------------------------- | --------------- | -------------- | -------------- |
| Price                                           | $0              | $29 a month    | $249 a month   |
| Billable deliveries included                    | 10,000          | 250,000        | 3,000,000      |
| Over the allowance                              | refused at 110% | $8 per 100,000 | $6 per 100,000 |
| History                                         | 3 days          | 30 days        | 90 days        |
| Held webhooks kept                              | 3 days          | 7 days         | 7 days         |
| Environments (a member's local one not counted) | 2               | unlimited      | unlimited      |
| Members                                         | 3               | unlimited      | unlimited      |
| Retries a destination may be given              | 9               | 20             | 20             |

A held webhook is kept the shorter of the history and 7 days, the rule
retention has with or without a plan, so a plan says only its history.
A person owns at most 2 Free workspaces. Plans are data, in one module
(`contexts/billing/src/domain/Plan.ts`); nothing else names a number of
them. A workspace's plan is a row of the control database
(`workspace_plans`), and a workspace with no row is on Free. The billing
Worker reconciles subscriptions and operators can grant temporary plans.

## The unit: a billable delivery

One webhook sent to one destination. The `billable` meter counts, in the
transaction that creates the deliveries and the same row of
`usage_hours`:

- a webhook received or released: `max(1, deliveries) × chunks`, so a
  webhook routing sends nowhere counts once;
- a delivery a replay creates for a destination connected since: `chunks`;
- `chunks` is `max(1, ceil(bytes / 65,536))`: each 64 KiB of body past
  the first counts once more.

Free: retries, a replay that reopens a delivery, held webhooks (until
released) and test events. The `deliveries` meter (#67) stays as it is,
for the plain count.

## The period

Free and grants use calendar months in UTC. Paid workspaces follow the
start and end Polar reports for their monthly subscription. Each ledger
hour belongs to the period containing its first instant. The first partial
hour of a new subscription is excluded. A renewal hour counts once, in the
ending period. The dashboard shows the provider's renewal instant.

## Where it is decided, and where it is enforced

The object never asks per webhook. The meter Worker decides, and tells
each environment its **terms** with the settle it already sends after
every report (`settleUsage(hours, terms)`):

```
Terms {
  historyDays: number | null      // null: as the deployment says
  refuseUntil: DateTime | null    // Free past 110%: the period's end
  refuseHeldUntil: DateTime | null // held webhooks past 10x: the period's end
  decidedAt: DateTime              // when the meter began reading
}
```

After recording a batch, the meter sums `billable` (and
`requests_rejected`) over each touched workspace's period from the
ledger's days for Free or hours for a subscription, reads the workspace's plan, and works out the terms
(`contexts/billing`, pure: `Terms.of(plan, period, used)`;
`apps/meter/src/Terms.ts` joins it to the ledger and the object). An
environment the ledger holds no workspace for is told the terms of no
plan. A read that fails (the ledger, the plans) is logged at warning and
the batch is settled without terms, so what each environment keeps of
them stays as it was until its next report. The object keeps the terms
before it settles the hours, so terms it could not keep leave the report
unsettled, to be sent again and told again. Two batches may settle one
environment out of order. The object persists the plan revision, period
start and decision time alongside its limits. Within one revision and
period, usage can only increase, so a refusal survives a lower snapshot.
New revisions can release it immediately. Decisions without a plan use
their timestamp. The object
stores the last terms it kept (one row) and acts on them:

- **Refused.** `receive` refuses with `AllowanceReached` before anything
  is stored while `refuseUntil` is in the future; ingest answers 429 with
  `Retry-After` until then (whole seconds, at most a day: the sender
  retries). A test event is never refused for it. Refused webhooks are
  counted on nothing, so they cannot raise the count that refused them.
  The period ending lifts the refusal by itself, since a refused
  environment may never report again to be told.
- **Held webhooks not stored.** Past ten times the allowance in
  `requests_rejected`, a webhook that would be held is answered 401, as a
  held one is, and not stored or counted.
- **Kept.** History for the days the terms say, which win over the deployment's setting: see Retention.

The lag is the flush interval: a workspace may pass 110% by a few
minutes' webhooks before it is refused. The billing Worker also pushes a changed plan to every
environment immediately after saving it, including idle and refused ones.

With billing off (`DURABLEHOOKS_BILLING`, default off; with sign-in off
there are no workspaces and billing is always off), the meter tells every
environment the terms of no plan: refuse nothing, and keep history as
the deployment's retention says. The
API refuses nothing for a plan and has no usage of a workspace to show.

`DURABLEHOOKS_FREE_ALLOWANCE` changes Free's allowance on a local stack
only, so a test can pass it with a handful of webhooks; `alchemy.run.ts`
refuses it on a deployed stage.

## The limits at the API

Checked by the API Worker before the use case runs (it joins billing and
tenancy, as the object joins routing and delivery: `PlanLimits.ts`), once
`Access` has said the caller may do the thing at all, so a stranger is
refused as one. The rule is the billing context's (`Limits.ts`), the
counts tenancy's (`WorkspaceSizes`, one statement each). Refused with
`PlanLimitReached` (403: `limit`, `plan`, `allowed`, and a message that
names the plan's number, which `dh` prints as it is):

- a third environment on Free (`POST /v1/workspaces/:id/environments`; a
  member's local environment is never counted or refused);
- a fourth member on Free: an invitation when members and pending
  invitations already make three, not counting one to the same address,
  which the new one replaces; and accepting an invitation when the
  members alone already make three, so a workspace that filled meanwhile
  (invitations sent while it was on a paid plan) is not taken past it;
- a third Free workspace a person owns (an owner by the sign-in system's
  `member` table; a paid one not counted): Better Auth's
  `beforeCreateOrganization`, as a 403 with the code `PLAN_LIMIT_REACHED`,
  and asked first by `POST /v1/workspaces` for the typed refusal;
- a destination given more retries than the plan allows, at `apply`;
  routing itself stays plan-blind. `connect` takes no retries (a
  destination it adds has the schedule's nine, which no plan is below),
  so it asks nothing of the plan.

A workspace already past a limit keeps what it has; only adding is
refused.

## Retention

Retention is the delivery context's, the same with billing or without
(docs/definition.md, "Retention"; docs/architecture.md, "How a webhook moves", step
13): `Pruning` on the object's alarm, as its fourth asker (`retention`
in `AlarmTimes.ts`), deleting a bounded batch of requests received too
long ago in one transaction, each once none of its deliveries is pending
(a cancelled one is settled), with its deliveries, their attempts, the
change log's rows about them and `issue_deliveries`. A held request goes
at the shorter of the retention and 7 days. Issues, the five-minute
counts, the verdict counts and `usage_hours` are never deleted.

How long is `RetentionPolicy`, which `RetentionPolicy.told` fills, in
this order:

1. the days the terms last told say (`historyDays`: a plan's, with
   billing on);
2. else the deployment's `DURABLEHOOKS_RETENTION_DAYS`;
3. else for good: nothing is deleted for age.

The terms win, so a plan's 3 days hold on a deployment that keeps 30,
and a deployment that does not bill is held to its own setting. Terms
that change what is kept (`Limiting.tell`, writing the `limits` row only
when they differ) ask retention to look again (`Pruning.schedule`): at
once if anything has aged out under them, so a shorter history takes
effect without waiting for a wake-up asked for under the longer one.

**The storage ceiling.** Whatever the retention, an environment past
8 GB of its 10 GB also deletes its oldest settled requests, a batch a
run, until it is back under, and `receive` asks for a run while the
database is past it (`Pruning.checkSize`: `databaseSize` is cheap to
read). Without it a busy environment on a long history fails at ingest
when Cloudflare's limit is reached.

An attempt reported for a delivery deleted meanwhile (a claim that
lapsed) is `DeliveryNotFound`, which the dispatcher acks. Deletes are
rows written; they are part of the planning cost of $40 per million
billable deliveries.

## What a workspace sees

`GET /v1/workspaces/:id/usage` (any member; a key of an environment in
it too: `Access.toWorkspaceUsage`), read from the ledger by the API
Worker, which binds the Usage database (`WorkspaceUsage.ts`): the plan
and its limits (`name`, `allowance`, `historyDays`, `environments`,
`members`, `maxRetries`, and `price`: `monthlyCents` and
`overageCentsPer100k`), the period, billable deliveries used against the
allowance, the state (`ok`, `near` from 80%, `reached` from 100%,
`refused` from 110% on Free) and `refusedUntil`, and each environment's
share, by its name and slug in the directory. An environment the ledger
has and the directory no longer does is left out of the list and still
counted in the total. With billing off it answers `{ billing: false }`.

The dashboard's Settings has **Usage** in the workspace's section: the
plan, the period's gauge, the environments' table, history kept. The
Overview's attention banners gain one from `near` on, linking there; at
`refused` it says webhooks are refused until the period's end. With
billing off neither is drawn.

## What it costs, pinned

`adapters/sqlite/test/RowsWritten.test.ts` counts the rows each path
writes (one destination, two, a failure then success, held, a test event,
a replay, a pending delivery cancelled, a retention pass) and the indexes
on the tables they write, and fails when either rises. A cancel writes
two rows and changes no meter: the deliveries it cancels were counted,
and billed, when they were created. A delivery that fails for good is
written to three partial indexes of failed deliveries (the list, the
requests with one, and the overview's count by when each failed), an
entry each, and a replay that reopens it takes the three out: the third
is one row more for each failure and each replay of one. A delivery
delivered, first time or on a retry, is in none, so its price is
unchanged. The prices rest on those numbers.

## Taking payments

The API creates a Polar team customer for each subscription lifecycle.
The first uses the workspace ID. After lapse, checkout uses a new team
keyed by workspace ID and cycle number. Usage goes to the original Polar
customer ID so a delayed send cannot follow the workspace to a new team.
Keep product switching and new purchases outside Durablehooks disabled.
A returning payer may need support to find invoices on a retired team. The first confirmed owner to start checkout becomes its billing owner.
Only that person, while still a confirmed owner, can open the hosted portal
or request changes. Admins and other owners can see the status. A transfer
of the billing owner needs support. Checkout is reserved before the remote
call for 24 hours plus a minute, including on an ambiguous failure. The
browser navigates to Polar. Redirects grant no access.

Polar posts subscription events directly to `POST /v1/billing/polar` so a
refused, paused or unavailable tenant cannot block payment recovery. Verify
the raw bytes with Standard Webhooks. [Polar's signing rules](https://polar.sh/docs/integrate/webhooks/delivery)
use the decoded key for new secrets and the full UTF-8 text for secrets
generated before 8 September 2026. The verifier accepts both.
Check the organization and record the delivery ID before queuing a refresh.
The Worker reads the customer's current subscriptions, checks the workspace
and product IDs, and saves over the revision it read. Duplicate and late
events cannot roll a subscription back. A failed push to an object leaves
the revision pending. A five-minute cron picks up pending work, expired
grants and grace periods, and workspaces due for their hourly check. Each page
queues up to 50 workspaces and a continuation with the same cutoff and the
last workspace ID. Watch the age of the last check in the control plane.

Upgrade to Scale invoices the prorated difference immediately. Pro starts
at renewal on a downgrade. Past due keeps paid terms. When the subscription
ends, Free limits apply. History grace lasts 14 days from Polar's
`ended_at`. If it is missing, use the earlier of the last known period
end and the time the lapse was observed.
An operator can grant a plan for 30 days in the UI (1–365 by API) or revoke
it, with a reason in the operator log. Grants have no charge and cannot
replace a subscription or outstanding checkout. Confirmed owners get mail
at 80% and 100% when mail is configured. A jump to 100% sends one notice.

### Usage and recovery

The Usage database reserves each positive increase above the allowance
in one SQL statement, subtracting even unsent reservations. The event ID
contains workspace, meter, UTC day, period start and the previous reserved
total. A retry sends the identical ID and quantity. Either insertion or a
duplicate receipt marks it sent. Already exported usage keeps its rate
across an upgrade. The higher allowance applies to subsequent reservations.
The closing count freezes three hours after period end. Late usage in the
last 35 days can add a new delta at its original rate on the same subscription.
An invoice can therefore include usage from the previous cycle. Treat
unsent amounts after cancellation as uncollected. A new subscription
cannot inherit them.

### Set up Polar

Use a dedicated organization in each environment. Enable team customers,
limit each customer to one subscription and disable portal plan switching.
Bootstrap checks those organization-wide settings without changing them.

Create two [organization tokens](https://polar.sh/docs/integrate/oat)
for the same organization. Supply them from your password manager in the
shell running setup. Keep them out of `.env` and command history.

| Shell input                       | Scopes                                                                                                                       |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `DURABLEHOOKS_POLAR_SETUP_TOKEN`  | `organizations:read`, `meters:write`, `products:write`, `webhooks:write`                                                     |
| `DURABLEHOOKS_POLAR_ACCESS_TOKEN` | `organizations:read`, `customers:write`, `customer_sessions:write`, `checkouts:write`, `subscriptions:write`, `events:write` |

The temporary setup token stays on the laptop. Revoke it after a
successful setup. The Workers need only the runtime token and the API
Worker also needs the signing secret. The plan only reads. Before creating
resources or promoting a runtime token, apply checks each of the five
write scopes above with a request without a body. These routes require
a body. Only Polar's specific missing-body response (422) passes the
check. A permission error or an unexpected response stops setup.
Setup discovers the organization,
checks it with both tokens, and creates or verifies the following resources.

- Two [meters](https://polar.sh/docs/features/usage-based-billing/meters)
  filter the event names defined in `adapters/polar/src/Polar.ts` and sum
  the metadata field `quantity`. Durablehooks deducts the allowance.
- Both private monthly USD products have a base price and both metered
  prices from `Plan.ts`. Each metered rate in cents is divided by 100,000.
  Keeping both meters on each product preserves an upgrade's earlier rate.
- A signed raw subscription webhook uses API version 2026-10 at
  `/v1/billing/polar`. Setup obtains its secret directly from Polar.

Run one setup at a time. After an interruption, rerun it with the same
tokens. Setup finds its resources by metadata and the endpoint URL. It
stops on mismatched prices, duplicate matches and unmarked namesakes.
Inspect the conflict before retrying. It never deletes products, rotates
secrets or changes subscriptions.

If a previously configured production endpoint is missing, bootstrap
stops. In Polar, recreate the raw endpoint at
`https://api.durablehooks.com/v1/billing/polar` with API version 2026-10.
Subscribe to `subscription.created`, `subscription.active`,
`subscription.updated`, `subscription.canceled`, `subscription.uncanceled`,
`subscription.cycled`, `subscription.revoked` and `subscription.past_due`.
Rerun bootstrap with both tokens, then redeploy the API to pick up the
new signing secret. Retry failed events in Polar. Verify a signed
delivery returns 202 and the workspace reconciles before declaring recovery.

### Migrate an existing test deployment

Keep the original organization, products, meter filters and subscriptions.
Move the old `DURABLEHOOKS_POLAR_` values into one
`DURABLEHOOKS_POLAR_CATALOG` JSON value, substituting each original value
for its suffix below. Bootstrap generates this value for new setups.

```json
{
  "organization": "ORGANIZATION",
  "products": { "pro": "PRO_PRODUCT", "scale": "SCALE_PRODUCT" },
  "events": { "pro": "PRO_EVENT", "scale": "SCALE_EVENT" }
}
```

Before deploying, match each event name to the corresponding meter's
name filter and check both products still use both meters. In the sandbox
send a known overage on each plan. Verify the expected quantity on the
customer meter and the amount on the renewal invoice. An accepted event
alone doesn't prove the meter counted it.

### Verify in the sandbox

Use a separate [sandbox](https://polar.sh/docs/integrate/sandbox)
organization. For local verification you can use a single temporary
`DURABLEHOOKS_POLAR_ACCESS_TOKEN` with both sets of scopes. Leave
`DURABLEHOOKS_POLAR_SETUP_TOKEN` unset in that case. Use separate tokens
for production. Forward **only** `POST /v1/billing/polar`
from a stable HTTPS tunnel to the local API on port 4401. Use your tunnel
origin in both commands. Set `DURABLEHOOKS_SIGNUP_ALLOWLIST` to the email
address you will use. Use a domain that accepts mail. Polar rejects
reserved domains such as `example.com` when creating a team owner.

```bash
bun run bootstrap:polar:sandbox https://your-tunnel.example --plan
bun run bootstrap:polar:sandbox https://your-tunnel.example
```

The first command only reads. The second provisions the sandbox, then
starts a local stack on stage `dev_polar` with sign-in, billing and local
mail. The dashboard is at `http://localhost:4402/app`. Get confirmation
codes from `.alchemy/local/email/text/`. No GitHub settings are changed.
Restart the command after code changes. It builds the Workers without
file watchers and checks the catalog on each start.

Check checkout, renewal, both plan changes, portal and cancellation with
sandbox invoices. Check two workspaces sharing an email remain separate.
Replay a signed webhook and verify the subscription and usage appear once.
Check the queue, dead letters, pending receipts, unsent exports and last
check. Use the same event IDs on retries.

Stop the stack before releasing the tunnel. The command removes its
temporary webhook when the stack exits. If interrupted or cleanup fails,
keep the tunnel and run the following with the same origin and tokens.

```bash
bun run bootstrap:polar:sandbox https://your-tunnel.example --cleanup
```

This only removes the endpoint named `Durablehooks local sandbox` at
that URL. Check Polar for any older or manually created endpoints on the
tunnel and remove them before releasing the hostname. Revoke temporary
sandbox credentials after cleanup. Revoking a token leaves webhooks active.

### Enable production billing

1. After sandbox verification, supply the live tokens alongside the usual
   [bootstrap inputs](../CONTRIBUTING.md#the-bootstrap-stack), including
   the operators and existing Slack token. Run `bun run bootstrap:plan`,
   check the account and proposed changes, then `bun run bootstrap`.
   Production uses `https://api.durablehooks.com/v1/billing/polar`.
2. Bootstrap writes the generated `DURABLEHOOKS_POLAR_CATALOG` variable
   and the `DURABLEHOOKS_POLAR_ACCESS_TOKEN` and
   `DURABLEHOOKS_POLAR_WEBHOOK_SECRET` secrets in GitHub's `production`
   environment. Its state pins the organization and product IDs and
   contains the runtime credentials. Keep that state private. Omit both
   tokens on ordinary runs to leave billing untouched. Supply both again
   to refresh credentials. Existing Cloudflare permissions cover the
   billing schedule and migrations.
3. Review existing workspaces' usage and history before applying Free
   limits. Shortening retention can permanently remove settled requests.
   Set the `DURABLEHOOKS_BILLING` variable to `true` last and run the deploy
   workflow on verified `main`. Confirm `/pricing` directs owners to Usage,
   then check the plan, counts, mail and last billing check in production.

To roll back, set `DURABLEHOOKS_BILLING=false` and redeploy. This stops
collection and API enforcement. Objects clear cached terms on their next
settle, so an idle refusal can last to period end. **Polar subscriptions
continue to renew.** Reconcile them in Polar before leaving billing off.

## Not here

- Auto-pause and pausing a destination by hand: the delivery-controls
  track. Free's retries are bounded by its cap of 9 and its allowance
  meanwhile.

### Resuming checkout

Settings → Usage offers the billing owner the original plan while its
reservation is live. We retain the Polar checkout ID and plan, never the
URL. Resume reads the current subscription and the same checkout by ID.
Only an open checkout matching the customer, product, organization and
host is returned. A lost creation response or a legacy reservation may
have no ID. Keep the reservation until expiry in that case. Never clear
it to work around an unavailable provider. Validate GET access to
`/v1/checkouts/{id}` in the sandbox before enabling billing.
