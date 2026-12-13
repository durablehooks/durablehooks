# The usage ledger: design

Written on 2026-11-30. It answers a limit [definition.md](definition.md)
already names, "No SQL across environments", with the way out it names: a
feed from each environment into a store that can be asked about all of
them.

**What is built.** Slices 1 to 5 of the build plan: the whole pipeline,
and the control plane's reads of it and its screens.
The meter: `contexts/usage` (the domain, and `Metering`, the object's
side), and in `adapters/sqlite` the `usage_hours` table with its
backfill, the counts written beside the chart's (`MeterRows.ts`) and
`MeterRepositorySqlite.ts`. The ledger: the `Usage` database in
`adapters/d1` (`usageSchema.ts`, its own `usage-migrations/`,
`UsageDatabaseResource.ts`), and its use cases in `contexts/usage`
(`Ledger`, `UsageReads`, behind `LedgerRepository` and `Owners`) on
`LedgerRepositoryD1.ts` and `OwnersD1.ts`. In the object
(`apps/environment`): `Metering` runs, usage is one of the alarm's four
askers (`Alarm.ts`), reports go on the `UsageReportsEu` queue
(`UsageReportQueueResource.ts`), `settleUsage` and `usageHours` are calls,
and a purge hands the final reports to the queue, then keeps and answers
them. The meter Worker
(`apps/meter`) consumes the queue and its dead letters. The admin Worker
binds `Usage`: it keeps a deleted environment's usage, and answers the
reads of section 4 under `/v1/directory/usage` (`UsageView.ts` copies
them into the admin contract). Checked by
`test/integration/usage.test.ts` (the pipeline and the reads, on the full
stack), `usage-object.test.ts` (the object's reports on the real queue, on
a stack of its own) and `apps/environment/test/Usage.test.ts` (what the
object counts, reports and settles, on a clock it moves). The control plane's screens (slice 5): it opens on the Overview
(`apps/web/src/admin/pages/overview/`), the Workspaces list has each
workspace's received and failed over 7 days and a Busiest order (the
ranked read), a workspace shows its usage over a window with each
environment's, a deleted one included, and an environment a Usage
section with its storage and last report beside its live Activity, and
for a deleted environment, which has no Activity, its figures and chart
over 30 days as well. Each reads usage apart from the directory, so the
directory's part stands when the ledger cannot answer. Checked by
`apps/web/test/admin` and the journey
`e2e/journeys/hosted/control-plane.e2e.ts`, whose stacks report usage
every second.

**What it is for.** Three things read one set of numbers:

- the control plane, which today knows nothing of what a tenant is doing
  until an operator opens one environment;
- billing on usage, which is decided and not yet designed in detail;
- limits (a free plan's allowance), which need a workspace's total within
  minutes.

Every claim about how Cloudflare or Alchemy behaves carries one of two
marks:

- **[read]**: read in Cloudflare's documentation or the vendored Alchemy
  source on 2026-11-30, not run.
- **[untested]**: neither. It is a plan.

## Words

- **Meter**: one thing that is counted, by name: `requests`, `attempts`.
- **Hour**: a whole hour in UTC, named by its start. Every count belongs
  to the hour it happened in.
- **Report**: what an environment sends: its totals for some hours.
- **Ledger**: the database the reports are written to, and everything
  derived from them there.
- **Settled**: an hour whose totals the ledger has confirmed it holds.

## The decisions, in one table

| Question                | Decision                                                                                                                                                                                                                                           |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where usage is counted  | In the environment's object, in the transaction that stores the request or the attempt, as the chart's counts are today. It is exact because it cannot disagree with what it counts.                                                               |
| Where it is asked       | Never in the objects. Cloudflare's guidance names it: "Avoid waking many objects to list, search, or aggregate when an index or analytics service can answer the query." **[read]**                                                                |
| The store               | A D1 database of its own, `Usage`, in the EU jurisdiction. Not the control database: a D1 database runs one query at a time **[read]**, and sign-in and ingest's lookups must not wait behind metering. It grows for ever; the directory does not. |
| What is not the store   | Workers Analytics Engine: sampled, kept three months, "no guarantee you can retrieve any one individual record" **[read]**. Pipelines into R2: right for raw product analytics, which can be added later beside this, and read-only.               |
| How it leaves an object | The object's alarm sends a report to a queue; a new Worker, the meter, writes a batch of reports to the ledger. Cloudflare's own fan-in example: persist first, flush from the alarm, make the receiver idempotent **[read]**.                     |
| What a report says      | Totals, never increments: "hour H, `requests` = 412". Each hour carries a version that only goes up, and the ledger keeps the newest, so a report sent twice or out of order changes nothing, and a corrected total can replace a wrong one.       |
| When an hour is done    | When the meter tells the object the ledger has it. Until then the object sends it again. A queue alone is not the guarantee: Cloudflare's example says "The buffer alone is not an end-to-end delivery guarantee." **[read]**                      |
| How fresh               | An object reports at most five minutes after a count changes. That is the lag of the control plane's numbers and of any limit.                                                                                                                     |
| Deleting an environment | Its last totals go on the usage queue before its storage is emptied, and are kept in the marker a purged object holds. Usage up to the deletion is still billed.                                                                                   |
| What operators see      | Counts, by environment and workspace. Already within "What operators see" in definition.md: no body, header or URL is ever in a report.                                                                                                            |
| Billing provider, plans | Not decided here. The ledger closes a period into frozen totals; whatever bills reads those.                                                                                                                                                       |

## 1. What is counted

One row per hour in each object, a column per meter:

| Meter                 | Counts                                                   | Billable?          |
| --------------------- | -------------------------------------------------------- | ------------------ |
| `requests`            | Webhooks accepted and stored, or released.               | Recorded.          |
| `request_bytes`       | The bodies of those, in bytes.                           | Recorded.          |
| `deliveries`          | Deliveries created for those, not retries.               | Recorded.          |
| `billable`            | Billable deliveries: deliveries (at least one) × chunks. | The unit.          |
| `attempts`            | Attempts the dispatcher made, a retry included.          | Recorded.          |
| `relay_attempts`      | Attempts a machine running `dh listen` made.             | Recorded.          |
| `delivered`           | Deliveries settled as delivered.                         | No: for health.    |
| `failed`              | Deliveries settled as failed.                            | No: for health.    |
| `requests_rejected`   | Webhooks stored and held by verification.                | For a limit alone. |
| `verified_receipts`   | Verified non-test receipts excluding relay-only routes.  | No.                |
| `verified_dispatches` | Hosted 2xx deliveries for verified non-test requests.    | No.                |
| `verified_recoveries` | Those successes with automatic retries in this run.      | No.                |

The [Growth report](growth/README.md) uses the last three meters. They
have no backfill. Producers send explicit zeros so the ledger can tell
a correction from an older producer that omits these fields. A successful hosted
delivery reads its request's test flag and verdict by primary key in
the transaction that records the attempt.

A webhook refused (paused, unknown address, too large) is never stored, so
it is not counted. A delivery the sweep fails as `Unreachable` counts as
`failed` and as no attempt: nothing was sent.

A webhook held by verification (docs/signatures.md: it failed its check
under `enforce`, and is stored and given no delivery) is counted on
`requests_rejected` alone, in the transaction that stores it, and not on
`requests` or `request_bytes`, so billing can leave it out. One that
failed its check under `report` was delivered, and counts as any other.
The meter begins with the migration that added it (`source_verdicts`),
and nothing before it is counted again. The ledger, the meter Worker and
the admin API's usage reads carry it as they carry any name.

A held webhook checked again and released (its check passed once its
source's secret was right, or its source no longer holds what fails) is
delivered then, so it is counted then: one on `requests` and its body on
`request_bytes`, in the hour it was released, in the transaction that
gives it its deliveries. Its `requests_rejected`, counted in the hour it
arrived, stays: it was held then. A held webhook checked again and still
held adds nothing.

A delivery is counted on `deliveries` once, in the hour it was created,
in the transaction that creates it: the deliveries a webhook is given
when it is received (in the same upsert as its `requests`, so a webhook
writes one row of usage however many destinations it goes to), those a
held webhook is given when it is released (likewise), and one a replay
creates for a destination routing has connected since. A replay that
reopens a delivery creates none, and a retry is an attempt of the same
delivery, so neither adds to it. A held webhook has no delivery until it
is released. The meter begins with the migration that added it
(`deliveries_meter`), with no backfill, so the unit billed can change
from webhooks received to deliveries without a history of its own
missing for long.

A billable delivery (docs/billing.md, "The unit") is counted on
`billable`, in the same upsert as `deliveries`, so it writes no row of its
own: a webhook received, or released, counts its deliveries, or one if
routing sends it nowhere, times its chunks; a delivery a replay creates
for a destination connected since counts its webhook's chunks. A chunk is
64 KiB of body, and every body is at least one
(`contexts/usage/src/domain/Billable.ts`). A held webhook counts nothing
until it is released, and a replay that reopens a delivery and a retry
count nothing. The meter begins with the migration that added it
(`billable_meter`), with no backfill.

A test event (`dh trigger`, the dashboard's **Send test event**) is sent
by Durablehooks itself, so its request is counted on none of `requests`,
`request_bytes`, `deliveries`, `billable` and `requests_rejected`, whatever its
verdict, held or released, and so are the deliveries a replay of it
creates. The attempts made delivering it are real sends to the
customer's destination, and are counted on `attempts`, `relay_attempts`,
`delivered` and `failed` as any are.

Which meters are billed, and at what price, is not in the schema: the
plans are `billable`'s (docs/billing.md). Every meter is recorded the
same way, so the choice can be made, or changed, without touching an
object.

The object also reads the size of its database when it reports
(`storage_bytes`). It is a reading, not a count: the ledger keeps the
latest per environment, and one per day. Storage changes only while an
object is awake, so the last reading holds for every day until the next,
and no object is woken to be measured. It shows who is near the 10 GB an
object may hold **[read]**, and is there if storage is ever billed.

**The meter is not the chart's counts.** `request_stats` and
`delivery_stats` are five-minute slots by source and destination, for the
overview's chart, and are not pruned either: retention (a plan's days,
or `DURABLEHOOKS_RETENTION_DAYS`) deletes requests, deliveries and
attempts, never a count, so a chart over a week counts requests a short
retention no longer lists. The meter is by hour, has no source or
destination, and is never pruned: it is small (a row an hour) and it is
money. Deleting is counted on no meter. They are written side by side in one transaction.

**History.** The migration that adds the meter fills it from the slots an
environment already has: `requests`, `delivered` and `failed` exactly;
`attempts` as delivered + failed + retried, all counted as the
dispatcher's; `request_bytes` as zero. So the control plane shows history
on its first day, and nothing before the meter is billed from it anyway.

### Why totals by the hour, and not the events

The events are not given up. Every request and every change is already a
row in its environment's object, with its time to the millisecond
(`requests`, `change_log`). The question is only what is copied to the one
place that is asked about every tenant.

Copying every event there would put a row in D1 for each webhook. A D1
database runs one query at a time and holds 10 GB **[read]**: a tenant
sending ten million webhooks a month would write ten million rows to it,
where the hours of that month are at most 4,320. Events for every tenant in
one place are what the lake is for, later.

What hours cost, knowingly:

- **A period starts on an hour, in UTC.** A total cannot be cut finer than
  it was counted.
- **Nothing is known that was not counted.** The meter has no source and no
  destination, so a price by source could not be worked out for the past
  once retention has pruned the events (where a deployment sets one). A new meter counts from the day it
  is added.
- **A day in a time zone a half hour off UTC** is drawn from whole UTC
  hours, so its edges are thirty minutes out. Invoices are in UTC.

An hour is the grain because nothing that reads the ledger needs finer:
billing reads periods, a limit reads a period so far, and the control
plane's charts across tenants read hours and days. A live chart in minutes
is one environment's, and comes from its object.

## 2. The pipeline

```
environment object ── alarm: report ──▶ UsageReports queue ──▶ meter Worker ──▶ Usage database
        ▲                                (dead letters)             │
        └──────────────────── settled ──────────────────────────────┘
```

### In the object

The object's table, `usage_hours`:

| Column            | Holds                                                       |
| ----------------- | ----------------------------------------------------------- |
| `hour`            | Start of the hour, in milliseconds. The primary key.        |
| one per meter     | The total for the hour.                                     |
| `version`         | Goes up by one with every count added to the row.           |
| `sent_version`    | The newest version put in a report. Zero until one is.      |
| `settled_version` | The newest version the ledger confirmed. Zero until one is. |
| `sent_at`         | When a report last carried the hour. Null until one has.    |

A row is unsettled while `version > settled_version`, unsent while
`version > sent_version`, and waiting (sent, not confirmed, nothing counted
since) while it is unsettled and not unsent. One partial index,
`usage_hours_unsettled`, keeps the reads to the few unsettled rows: the
unsent and the waiting hours are among them, and are read off it too
(which waiting hours are due, and when the next one is, by sorting those
few by `sent_at`). An index whose condition names `version` is written
again by every count, so it is a row more per count (two per webhook): an index per
condition would be two more. Without any, each report would read every
hour the environment has had (8,760 after a year of steady traffic,
several times a report). One more table, `usage_flush`, holds a
single row: how many reports have been sent since nothing was last left
unsettled, which the wait before sending again doubles with. (Its
`last_sent_at` is no longer used: each hour keeps its own time.)

1. **Count.** `RequestRepositorySqlite.add` and the attempt path of
   `DeliveryRepositorySqlite` add to the hour's row in the transaction they
   already hold, beside `StatsRows` (a new `MeterRows.ts`, in the same
   form).
2. **Ask to be woken.** After a call that can count (`receive`,
   `recordAttempt`, a machine's frames on the relay, a sweep that gave up
   on a delivery), the object asks for a wake-up no later than five
   minutes from now. It never fails the call it follows.
3. **Report.** On the alarm, after the sweep, once usage's own time has
   come, it sends one message if an hour needs it: one counted since it
   was last sent, or one waiting for the ledger whose own wait since it
   was last sent is over (`FlushSchedule.needsSending`). The report holds
   the oldest hours that need it, at most a week's worth, and nothing
   else. Each hour notes when it was sent, so its wait runs from its own
   send: newer hours sent meanwhile never put it off, and an hour whose
   report was lost is sent again within the cap however busy the
   environment is. The wait's length is the object's: ten minutes,
   doubling with each report sent while anything stays unsettled, to an
   hour. It asks to be woken again at once if more hours need sending
   than fitted, else when the first waiting hour's wait ends. When an
   instance starts it asks for what the report would want: within five
   minutes for hours counted and not sent, and the end of the first wait
   for hours sent and not confirmed.
4. **Settle.** The meter calls `settleUsage` with each hour and the version
   it stored. The object sets `settled_version`. A count added since leaves
   the row unsettled, and it is reported again.

   **Terms.** A settle may also carry the environment's terms
   (docs/billing.md, "Where it is decided"): how many days to keep its
   history, and until when to refuse a sender's webhooks, or the held
   ones (`Terms` in `apps/environment`, each field nullable). The object
   keeps the last terms it was told in one row (`limits`), written only
   when they changed (`Limiting.tell`), and acts on them: `receive`
   refuses (`AllowanceReached`, which ingest answers 429 with
   `Retry-After`; `HeldNotKept`, answered 401 as a held webhook is),
   storing and counting nothing, and retention prunes by their days,
   which win over the deployment's `DURABLEHOOKS_RETENTION_DAYS`
   (`RetentionPolicy.told`). A settle without terms changes nothing kept
   of them, so a meter from before terms changes nothing. An object never
   told any refuses nothing and keeps history as the deployment says. The
   delivery context keeps them in its own words (`Limits`), and
   `EnvironmentLive.ts` maps one to the other.

A report that cannot be queued fails nothing. The alarm does not throw for
it: an alarm is retried only six times **[read]**, so the object logs and
asks to be woken again, as the sweep does for the dispatch queue. Nor for
a report that could not be read from storage: that is logged, and usage
asks again after the flush interval.

**Which environment.** A report names its environment, and an alarm
carries no argument. Whether `ctx.id.name` is set inside the object, on
Cloudflare and in local workerd alike, was not checked, so the object does
not rely on it: it keeps its identifier in its own storage
(`durablehooks.environment_id`) the first time a call carries it
(`receive`, `applyRouting`), and an environment from before that reads it
from its stored requests (`RecordedEnvironmentId.ts`). An object that
knows neither has stored nothing, so it has counted nothing: its alarm
logs that and reports nothing.

### The one alarm, four askers

Today only the sweep asks for the alarm, and a paused environment takes it
back (`Sweep.run`, `Pauses.pause`). A paused environment may still hold
unsettled hours, so that would strand them.

`apps/environment/src/Alarm.ts` keeps one time per asker, in the object's
storage, and sets the alarm to the earlier; the rules are pure, in
`AlarmTimes.ts`. An asker's ask only moves its own time earlier, and
`cancel` by the sweep clears only the sweep's. When the alarm fires the
sweep runs, as it always has, and the report runs only if usage's own time
has come, so an environment busy with retries does not report on every
sweep. Each one's time is cleared before it runs, and each asks again for
what it still needs. It is the only code that touches the alarm, which is
the rule already (docs/pitfalls.md, and Cloudflare's "Avoid letting independent
timer owners overwrite the same object's alarm" **[read]**). When an
instance starts it asks for both (`Sweep.schedule`, `Metering.schedule`).

Two more askers came after usage, each with its own time and key, and
each run only once its own time has come: alerts (`AlertsWakeup`, when an
alert the rate rule held is due) and retention (`RetentionWakeup`, when
the oldest request kept ages out, soon again while a batch left more, or
at once when the database is past the storage ceiling;
docs/definition.md, "Retention"). The rules for all four are
`AlarmTimes.ts`; a new asker is a time there, never a call of its own.

Metering asks after every webhook, so asking is cheap: the instance keeps
the times and the alarm's in memory, and an ask that changes nothing
touches no storage. An instance that is evicted loses that memory; the
next reads the times and the alarm again when first asked, and asks for
each when it starts.

The flush interval is five minutes unless `DURABLEHOOKS_USAGE_FLUSH_SECONDS`
says otherwise (in seconds, a fraction of one on a local stack only);
then the waits to send again are two intervals, doubling to twelve, so a
test that reports every 50 ms also sends again within a fraction of a
second (`FlushSchedule.fromInterval`).

### The report

In `contexts/usage/src/domain/UsageReport.ts`, sent as its JSON form:

```
UsageReport {
  environmentId
  sentAt
  hours: [{ hour, version, meters: { requests: 412, attempts: 430, … } }]
  storageBytes        // null if it could not be read
  final               // true only from a purged object's marker
}
```

A queue message may be 128 KB **[read]**; a week of hours is a few
kilobytes.

`storageBytes` is `ctx.storage.sql.databaseSize`, which Alchemy's
`DurableObjectState` passes through as `state.storage.sql.databaseSize`;
the local runtime gives a size, which `usage-object.test.ts` checks. A reading
that throws or is not a whole number is null.

### The queue

`UsageReportsEu`, in the EU jurisdiction as the dispatch queue is, with a
dead-letter queue in the same jurisdiction, `UsageReportsDeadEu`, which
Cloudflare requires **[read]**. Without one, a message that runs out of
retries is deleted **[read]**. Alchemy's consumer takes `deadLetterQueue`
**[read]**. Both are declared in `UsageReportQueueResource.ts`, beside
`UsageReportMessage`, a report's JSON form, one message per report, sent
in batches of at most 100.

The queue is there to take bursts and to let the meter write many reports
as one statement. It is not what makes delivery sure: the object's own
re-sending is.

### The meter Worker

`apps/meter`, a queue consumer like the dispatcher, with batches of up to
100 messages, the most a consumer is given **[read]**, gathered for at
most two seconds, and tried five times before a batch is dead-lettered.
What becomes of each message is decided in `Batches.ts`, tested without a
queue; `MeterWorker.ts` joins it to the queues, the ledger and the
objects. Each message is decoded on its own first: one that does not
decode (our bug, or not one of ours) is kept as a dead letter, by the
queue's identifier of it, and acknowledged, so it does not take the batch
round the retries. The rest are one `Ledger.record`:

1. **Attribute.** For an environment the ledger has no workspace for (not
   seen yet, or seen when the directory had no row for it), look its
   workspace up in the directory (the `Owners` port) and store it in
   `usage_environments`, or a row with none. A workspace is stored once
   and kept, never replaced by null, so a deleted environment's usage
   still has an owner. With sign-in off there is no directory, and the
   workspace is null. A directory that cannot answer is logged and does
   not hold up the batch: the environment is asked about again with its
   next one. The port is `OwnersD1.ts` on the control database, which the
   meter binds: one statement, their identifiers one JSON value. With
   sign-in off it answers nobody without a query.
2. **Write the hours.** Each hour is written at the highest version the
   batch holds for it, whatever the batch's order, and a row is kept only
   if that version is newer than the one stored. Not "the larger number":
   a total we one day have to correct downward must be able to replace
   the wrong one. A meter named as zero resets an existing row at the new
   version. An omitted meter does the same except for the three verified
   counters. Each verified counter keeps the newest report version that
   explicitly measured it, both within a batch and across batches. A
   queued version 4 can therefore supply verified receipts after a legacy
   version 6 supplied only ordinary counts. Settlement still uses version 6.
   Explicit verified zeros occupy rows so a delayed positive count cannot
   undo a newer correction. This costs up to three additional hourly rows
   per reported hour and three daily rows per environment per day.

   Both the meter and admin Workers write these rows. Follow the
   [rollout and rollback procedure](#verified-counter-rollout-and-rollback)
   when changing either writer or the environment producer.

3. **Roll up.** One statement recomputes the day's totals for the
   environments and days in the batch, from the hours. Derived numbers are
   always recomputed, never added to: the control database code has no
   transactions, and a recomputation is safe to repeat.
4. **Note the reports**, on the environment's row: the earliest and latest
   time it sent, its newest storage reading (by when it was read, not when
   it arrived), when its final report was sent; and each day's largest
   reading.
5. **Settle.** Tell each object which hours and versions are stored.
   `Ledger.record` answers, per environment, every hour its reports named,
   at the highest version they carried: the ledger holds that version or
   a newer one, so it is safe to settle. Ten objects are told at a time.
   A call that fails is logged and nothing more: the object sends again.
   A deleted environment answers `EnvironmentGone`, which is ignored.
   That includes the final reports a purge puts on the queue.

If `record` fails, the batch fails, and the queue delivers again what was
not acknowledged.

Every step is one statement and harmless to repeat. A batch that fails
part-way is delivered again and ends in the same state.

A query may bind 100 parameters **[read]**, which a batch of rows passes
at once. The rows go as one JSON parameter, read with `json_each`
**[untested]** on D1; SQLite has it, and `adapters/d1/test` runs on SQLite,
on a database that refuses a statement binding more than 100. A list
longer than 500 rows (tens of kilobytes) is split over several statements,
so no one value grows large either. The zeroing statement is an
`UPDATE ... FROM` (SQLite 3.33). Both run on the local D1 simulator, in
`usage.test.ts`; on Cloudflare's D1 they are **[untested]**.

The meter also consumes the dead-letter queue: each dead letter is logged
as an error and kept in `usage_dead_letters`, so the control plane can say
that reports are failing. A report holds only counts, so keeping one
breaks no rule.

### Verified counter rollout and rollback

The Meter Worker consumes queued reports. The Admin Worker also writes
final reports directly during environment deletion. Both need the ledger
that keeps each verified counter's latest explicit version. Check the
deployed revisions of **both** writers before relying on verified history.

- During a partial rollout, defer environment deletions and retries of
  unfinished purges until both writers are compatible. Suspend an
  environment if traffic must stop immediately. Allow in-flight deletes
  to finish before changing writer versions.
- When rolling back the environment producer, keep the compatible Meter
  Worker consuming the queue and the compatible Admin Worker handling
  deletes. If Admin runs older code, defer purges until it is restored.
  Deferring purges alone cannot protect ordinary queued reports from an
  older Meter Worker. Keep the ledger fix in any rollback build.
- An old writer can replace a verified total with zero when a newer
  report omits it. Replaying that same report cannot restore the value.
  A purged object cannot supply a correction. Treat affected hours as
  incomplete. Activity never measured by a compatible producer is also
  unavailable. These counters do not affect invoices.

### Deleting an environment

`purgeStorage` empties an object and leaves a marker. With the ledger:

1. Before the directory row goes, the admin Worker stores the
   environment's workspace in `usage_environments`. The delete handler
   joins the two contexts there, as an app may. So a ledger that cannot
   answer stops deletes while it is down. That is on purpose: the
   environment's usage must keep an owner, and once the directory's row
   is gone nobody can say whose it was. To stop an environment at once,
   suspend it, which needs no ledger.
2. `purge` reads the unsettled hours as final reports (`Metering.final`,
   chunked a week to a report, with no storage reading: the database is
   about to be emptied) and puts them on the usage queue before anything
   is deleted. The meter records them as it records any report. Only then
   does it empty storage and write the reports into the marker, in the
   same `put` as the marker, so the two land together. So an object that
   stops between emptying storage and writing the marker has already
   handed its usage on. If the queue refuses, the purge fails with
   storage untouched, and the instance answers calls again. It answers
   the reports; purging again answers the same reports from the marker
   and sends nothing. An object that never learned its environment, or
   has nothing unsettled, sends and answers none.
3. The admin Worker's `EnvironmentStore.purge` records those reports
   itself (`Ledger.record`), as well as the meter: the object is gone, so
   there is nobody to settle, and the delete should succeed only once the
   usage is in the ledger. Both write the same hours at the same versions,
   so the second changes nothing. If recording fails the purge fails, the
   delete fails, and running it again, which a delete is already built
   for, purges again, gets the same reports from the marker and records
   them. On that second run the directory's row is gone, so step 1 has
   nothing to read: the first run stored the workspace.

A purged object answers `settleUsage` as it answers everything:
`EnvironmentGone`, which the meter ignores.

### What can go wrong

| What happens                                    | What follows                                                                                    |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| The queue refuses a report                      | The hours stay unsettled; the object asks to be woken and sends again.                          |
| A message is lost, or dead-lettered             | No settle arrives; the object sends again after its wait.                                       |
| A report arrives twice, or after a newer one    | The ledger keeps the newest version.                                                            |
| The settle call is lost                         | The object sends again; the ledger changes nothing and settles again.                           |
| The ledger is down                              | The queue retries, then dead-letters; objects keep sending, further apart, until it is back.    |
| The object is evicted before asking to be woken | It asks when it next starts, as the sweep does.                                                 |
| The environment is paused                       | The flush keeps its own wake-up and still reports.                                              |
| A report can never be read (our bug)            | It dead-letters every time, and the control plane shows it. Nothing is lost: the object has it. |

## 3. The ledger

A second D1 database, declared beside `Control` in `adapters/d1` with its
own schema file and migrations folder, bound through the same
`RetryingD1`. A jurisdiction can only be set when a database is created
**[read]**, so it is `eu` from the first deploy. A second database needs
no new permission for CI: `D1 Write` and `Queues Write` are in
`CiDeployToken.ts` already. Checked against what Alchemy's providers call
**[read]**: a database is made, migrated and queried through D1's API, and
a queue, its consumer and the consumer's dead-letter queue through the
Queues API.

| Table                 | Key                           | Holds                                                                                                        |
| --------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `usage_environments`  | `environment_id`              | Its workspace (or null), first and last report, latest storage reading and when, when its final report came. |
| `usage_hourly`        | `environment_id, hour, meter` | The total, the version it came with, and when it last changed. Only hours with activity have rows.           |
| `usage_daily`         | `environment_id, day, meter`  | The day's total, recomputed from the hours.                                                                  |
| `usage_storage_daily` | `environment_id, day`         | The largest storage reading that day.                                                                        |
| `usage_dead_letters`  | `id`                          | Reports that could not be recorded: when, which environment, why, the message as text.                       |

A meter is any name: one an object starts counting later is stored and
read back with no change here. Each row keeps the version of the report
that wrote it. Verified counters may lag the ordinary hour version. A dead
letter's `id` is the queue's identifier of the message, so one delivered
twice is kept once. Times are milliseconds since the epoch, a day by its
start in UTC.

One row per meter, not a column each as in the object: the ledger lives
longer than any list of meters, and outbound webhooks will add theirs.

The workspace is only on `usage_environments`. Every question by workspace
joins through it, inside the one database, so an environment attributed
late is attributed everywhere at once.

**Indexes.** `usage_hourly (hour)` and `usage_daily (day)` for
"everything in the last 24 hours" and "everything this month";
`usage_hourly (meter, hour)` and `usage_daily (meter, day)` for ranking by
a meter; `usage_environments (workspace_id)`, from which a workspace's
rows are reached by the primary keys; `usage_environments (storage_bytes,
environment_id)` and `usage_dead_letters (at, id)`. `LedgerRepositoryD1.test.ts`
checks every read's plan.

**Size.** Rows exist only for hours with activity. An environment busy
every hour of a month writes about 4,300 hourly rows and 180 daily ones.
A database may hold 10 GB **[read]**. Hourly rows older than 90 days can
be deleted once their days are rolled up and their period closed; that
needs a scheduled run, which arrives with billing, and is not needed
before.

**What grows the bill.** D1 charges by rows written, and each report
rewrites the rows of its open hour. The flush interval is the knob: five
minutes by default, set by `DURABLEHOOKS_USAGE_FLUSH_SECONDS` (read in the
object's outer Effect, as `DURABLEHOOKS_RETRY_SECONDS` is), which the
tests set to 50 ms.

## 4. What reads it

A new context, `contexts/usage`, holds the domain (`Meter`, `UsageReport`,
a window of time), the object's side (`Metering`: report, settle, when to
wake) and the ledger's side (`Ledger`: record a batch, attribute an
environment, keep a dead letter; `UsageReads`: the questions below), each
behind ports. `adapters/sqlite` implements the object's port, `adapters/d1`
the ledger's.

The reads are general rather than one per screen, since the screens and
billing will change. Each takes a `UsageRange` (from and until on whole
hours or whole UTC days, and which: hours are read from `usage_hourly`,
days from `usage_daily`) and, where it can, a `UsageScope` (everyone, a
workspace, the environments with no workspace, one environment), and
answers meters as a record by name:

- `totals` and `series` (every step of the range, empty ones included) for
  a scope;
- `workspaces`: ranked by a meter, or a given list; each with its meters
  and how many of its environments counted anything, the environments with
  no workspace as one group;
- `environments`: of a workspace, a given list, or ranked by a meter; each
  with its meters, workspace, latest storage reading and last report.
  A ranked read is one statement, so the order and the totals beside it
  cannot disagree;
- `active`: how many environments and workspaces counted anything;
- `largestStorage` and `deadLetters`.

The reads know nothing of windows. `UsageWindow.rangeOf` turns the control
plane's (`24h` by the hour, `7d` and `30d` by the UTC day, each ending with
the step `now` is in) into a range; a billing period will be its own.

**The control plane** (`AdminApi`, served by the admin Worker, which binds
`Usage` and only reads it, but for a deleted environment's final
reports). Each read takes `window=24h|7d|30d` (24h if left out), answers
the window's grain, `from` and `until`, and is not logged. Totals come
with the window just before's (`UsageRange.previous`), so a screen can say
how a number moved. The ledger's identifiers are named from the directory
(`TenantDirectory.lookUp`); one it no longer has keeps its identifier and
a null name. A read answers whole or fails as unavailable: no partial
answers.

| Path (`GET`, under `/v1/directory/usage`)       | Answers                                                                                                                                                                                                                                                                                          | For                                      |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| `/overview`                                     | Every tenant's totals, the previous window's and a series; how many environments and workspaces were active; the directory's sizes; the ten busiest workspaces (`requests`) and the ten most failing (`failed`); the five largest environments against 10 GB; reports that could not be recorded | The Overview, the new home               |
| `/workspaces?rank=<meter>&limit=` or `?ids=a,b` | Workspaces ranked by any meter (at most 100, 10 by default), or one row per id in the order given; each with its meters, active environments and name                                                                                                                                            | Overview; columns on the Workspaces list |
| `/workspaces/:workspaceId`                      | Its totals, the previous window's, a series, and every environment the ledger holds for it, deleted ones marked by their final report; 404 only when neither the ledger nor the directory knows it                                                                                               | The workspace screen                     |
| `/environments/:environmentId`                  | Its totals, the previous window's, a series, its newest storage reading, its last and final reports; 404 only for one the ledger never heard of                                                                                                                                                  | The environment screen                   |

The directory's sizes (workspaces, people, environments, how many are
suspended, and how many workspaces and people were made in the window)
are counted in the control database, not the ledger, which hears only of
environments that counted something. The usage reads are separate
endpoints from the directory's, so the directory's screens answer while
the ledger does not. A report that could not be recorded is shown by when,
which environment and why, never by the message it carried. Ranking by
share failed, which the plan named, is left to the screen: the ranking
reads a meter, and `failed` beside `delivered` is the share.

The admin API's paths must be none of the public API's, so these go under
`/v1/directory/usage`. An environment's live counts and newest deliveries
still come from its object, as now: the ledger is minutes behind and has
no deliveries.

**Tenants.** A Usage screen in the dashboard, reading the same ledger
through the public API with `Access` deciding which workspace. It is a
later slice, and it is why billing reads the ledger too: the screen and
the invoice cannot then disagree.

## 5. What billing will need, and what is ready for it

Partly built: plans, limits and retention are docs/billing.md, and what
of them stands today is said beside each below. Nothing above changed for
them.

- **Periods.** A scheduled run closes a workspace's period a few hours
  after it ends: one frozen row per workspace, period and meter, summed
  from the days. A closed row is never edited; a late report shows as an
  adjustment in the next period. The object's re-sending means "late" is
  a failure that lasted hours, not the ordinary case.
- **The provider.** Behind a port. Quantities are pushed with a key made
  of the workspace, the meter and the day, so a push sent twice bills
  once.
- **Limits.** Built. After recording a batch, the meter sums each
  touched workspace's `billable` and `requests_rejected` over its period
  from the ledger's days (`UsageReads.workspaces`, the environments'
  workspaces from `UsageReads.ownersOf`), reads the workspaces' plans,
  and tells each environment its terms with the settle it sends anyway
  (`apps/meter/src/Terms.ts`, billing's `Terms.of`). The object keeps the
  last it was told and enforces them at ingest from its own storage, as a
  pause is enforced: it never asks per webhook. The lag is the flush
  interval. Billing is off unless `DURABLEHOOKS_BILLING` says otherwise,
  and then every environment is told the terms of no plan.
- **Plans and subscriptions.** Plans are data (`contexts/billing`); a
  workspace's plan is a row of the control database's `workspace_plans`,
  Free with none. The billing Worker mirrors Polar subscriptions and the
  control plane writes temporary grants. See docs/billing.md for closing
  periods and retrying exports.

Decided since (docs/billing.md): the meter billed is `billable`, not
`requests`; Free is refused at 110% of its allowance until the period
ends; the provider is Polar; a period is the calendar month in UTC until
a subscription has a cycle of its own.

## 6. The build plan

Each slice is one pull request. The checks named are the ones to run, with
`bun run verify:fast`; CI runs the rest.

1. **The meter.** `contexts/usage` (domain, and the object's side of the
   application), `MeterRows.ts`, the `usage_hours` migration with its
   backfill, the counts added in both repositories. Nothing outside an
   object changes. Checked in `adapters/sqlite/test`: every path that
   counts, the backfill, and `Migrations.test.ts`.
2. **The ledger.** The `Usage` database, its schema and migrations,
   `Ledger` and `UsageReads` with their D1 repositories. Checked in
   `adapters/d1/test` on SQLite: a batch recorded twice, out of order, a
   late attribution, each read.
3. **The pipeline.** The two-asker wake-up, report and settle in the
   object, the final report in the marker, the queue and its dead letters,
   `apps/meter`, the admin Worker's part of a delete, the stack. Checked
   by `test/integration/usage.test.ts` (webhooks in, exact totals read
   back by an operator; a deleted one's usage stays) and
   `usage-object.test.ts` (the object's reports on the real queue, sent
   again and settled back) and `apps/environment/test/Usage.test.ts` (the
   object's reports, re-sending and settling; a paused environment still
   reports), and by `deliver.test.ts`,
   `receive.test.ts`, `relay.test.ts` and `admin-environments.test.ts`,
   which cross the paths it changes.
4. **The control plane's API.** The reads of section 4 in `AdminApi` and
   the admin Worker, each copied into the admin contract's own Schemas.
   Checked by `admin-tenants.test.ts`, with the test that the public API
   and the web origin answer these paths as unknown.
5. **The control plane's screens.** The Overview as home, usage on the
   lists, the workspace screen's totals. Checked in `apps/web/test/admin`,
   running, and by `e2e/journeys/hosted/control-plane.e2e.ts`.

Later, each its own plan: the tenant's Usage screen; limits; periods and
the provider.

When a slice lands, definition.md changes with it: the limits table (the
way out is taken), the architecture's list of Workers and stores, and
"What operators see".

## Known gaps in this design

- **Nothing here has run on Cloudflare.** The marks say what was only
  read; the pipeline has run on the local simulators.
- **`json_each` and `UPDATE ... FROM` on D1** run on the local simulator.
  If Cloudflare's D1 refuses either, a batch is written in several
  statements of at most 100 parameters.
- **A purge that stops between emptying storage and writing the marker
  leaves no marker**: a storage transaction has no `deleteAll` **[read]**,
  so the two cannot be one write. Its usage is not lost, as it went on
  the queue first; the object starts again empty, and purging again
  writes the marker, with nothing to report. Only two failures at once
  lose it from the ledger: the object stops there, and the ledger cannot
  be written for longer than the queue's retries. A purged object cannot
  send again, so that report stays a dead letter, kept with its text, to
  be put right by hand.
- **Ordinary meters only create rows for positive totals.** So an hour corrected to nothing at all by a newer version leaves
  no row, and an older report arriving after it would be stored. Nothing
  sends such a correction: an object only adds. If a tool that restates
  hours is ever written, the ledger needs the hour's version kept apart
  from its meters first.
- **A scheduled run is not in this plan.** When billing adds one, check
  that CI's token may deploy a Cron Trigger before it merges: no test
  would say.
- **The all-tenant questions scan every environment's rows for the
  window.** Fine for thousands of environments; beyond that they want a
  rollup with no environment in its key, recomputed the same way.
- **The ledger's hours are the object's clock.** An hour is whatever the
  object's `Clock` said when it counted, which is Cloudflare's time.
- **Backfilled history has no bytes**, and counts a machine's attempts as
  the dispatcher's.
- **The sweep's giving up is told from a machine's attempt by what it
  records** (`sentNothing` in the delivery context's `Delivery.ts`: a
  machine's delivery, `Unreachable` for one of the sweep's two reasons, in
  no time). A machine that reported exactly that would not be counted as a
  relay attempt; relay attempts are not billed.
- **The interval is the longest a count waits, not the shortest.** A
  count asks to be woken within it, and an earlier ask by usage itself
  (a report that did not hold every hour) is kept.
- **A report that never decodes is sent for ever**, at most once an hour.
  It is visible, and stops when the bug is fixed.
- **The largest batch is hundreds of statements.** A hundred reports of a
  week of hours each is about 240 runs of 500 rows, two statements each.
  D1 allows 1,000 queries per Worker invocation on a paid plan
  **[untested]**, from memory, and the ordinary batch is a few
  statements. The meter does not split a batch to stay under it: a batch
  that hit it would fail, be retried and be dead-lettered, and the
  objects would send their hours again.
- **`ControlDatabaseUnavailable` is the Usage database's error too.** Its
  message and `RetryingD1`'s log name the database; the class keeps the
  control database's name.
- **A settle the meter could not make** waits for the object's next
  report, at most an hour away. Nothing retries it sooner.
