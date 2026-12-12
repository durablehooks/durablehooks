# Plans, limits and retention: design

What a workspace's plan allows, how it is counted and enforced, and how
long an environment keeps its history. Decided by the owner on
2026-12-11 (prices, the unit, the provider, the period); this note says
how it is built. Taking money (Polar: checkout, the portal, subscriptions,
usage pushed hourly) is the next pull request, and the pricing page and
its docs come with it. Until then billing stays off on `prod`.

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
(`workspace_plans`), and a workspace with no row is on Free. Nothing in
this pull request changes a row: Polar will, and an operator may grant one
by hand, both next.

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

A calendar month in UTC (`BillingPeriod.ts`). Paid plans will follow
their Polar subscription's cycle when there is one; the ledger counts by
the hour, so either is a sum of hours. In this pull request every period
is the calendar month.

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
ledger's days, reads the workspace's plan, and works out the terms
(`contexts/billing`, pure: `Terms.of(plan, period, used)`;
`apps/meter/src/Terms.ts` joins it to the ledger and the object). An
environment the ledger holds no workspace for is told the terms of no
plan. A read that fails (the ledger, the plans) is logged at warning and
the batch is settled without terms, so what each environment keeps of
them stays as it was until its next report. The object keeps the terms
before it settles the hours, so terms it could not keep leave the report
unsettled, to be sent again and told again. Two batches may settle one
environment out of order: each batch's terms carry when it began reading
(`decidedAt`), and the object passes over terms decided before the newest
it was told (`Limiting.tell`), so an older read never undoes a newer
refusal; a new period's are decided later and always kept. The object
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
minutes' webhooks before it is refused. A terms change reaches an
environment only when it next reports; a plan bought or cancelled will be
pushed to the objects by the billing slice, not left to the next report.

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
and billed, when they were created. The prices rest on those numbers.

## Not here

- Auto-pause and pausing a destination by hand: the delivery-controls
  track. Free's retries are bounded by its cap of 9 and its allowance
  meanwhile.
- Mail at 80% and 100%: with billing, which has the owners' addresses to
  hand; the dashboard says it meanwhile.
- The control plane's view of plans, and granting one: with billing.
