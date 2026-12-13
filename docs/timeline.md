# The request timeline

Milestone 8a. The design for a request's timeline: one view of everything
that happened to a webhook, from the moment it arrived to the last attempt
of each delivery, drawn on the request's page in the dashboard and served
by the API. The mockup is `docs/mockups/timeline.html`. This is the design
as built: where building it settled what the first draft left open, or
did otherwise, the text says what was built.

This replaces "trace views" in the milestones. It is for customers: a deep
dive into their own flows, most of all when something went wrong (a
signature that did not match, a destination that keeps failing, a machine
that was not listening). It is not tracing for whoever runs the service:
exporting our spans over OTLP stays where `docs/definition.md` has it,
under Observability, for later, and nothing here depends on it.

## Decisions

| Decision         | Choice                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Who it is for    | The customer, about their own webhooks. Never shown to operators: the admin contract gains nothing.                                                                                                                                                                                                                                                                              |
| Where            | The request's page, led by the timeline. The deliveries card became the timeline, and the Verification card the Verify stage's detail. Body and Headers stay below.                                                                                                                                                                                                              |
| What it says     | The webhook's pipeline in the product's own words: Received, Verify, Route, Deliver. Nothing of how we are built: no queue, dispatcher, object, sweep, claim or alarm.                                                                                                                                                                                                           |
| Stages           | The whole pipeline is always drawn. A stage that did nothing for this webhook is greyed and says so in a word; its detail says why, with the way to set it up. Filters and transforms, when they come, are stages of the same list.                                                                                                                                              |
| Time             | One axis shared by every lane, compressed: a short interval is drawn wider as it is longer, ever more slowly, and any interval over a second is a break of fixed width labelled with its length. Readable whether it all took 80 ms or a day. It is placed in CSS and stretched by the browser to the card: nothing is measured.                                                 |
| What is recorded | Only what is recorded today, read from the environment's own tables and its change log: no new row is written for the timeline. Three things are kept that were not, on rows already written: the headers we added to each attempt (signatures as their kind and secret, never their value), the headers its response carried, and who asked for a replay or a check made again. |
| Surfaces         | The dashboard, through a new read in the public API contract (agents can read it too). No `dh` command yet.                                                                                                                                                                                                                                                                      |
| Who did it       | A replay and a check made again record who asked (the same label a secret records, `SetBy.ts`: a person or an API key), kept on its event in the change log, so the timeline says "Replayed by" them. The API answers the label as it is kept; the dashboard names a member from the workspace's members. Earlier rows say only when.                                            |
| Retention        | The change log is customer data: its rows about a request live exactly as long as the request.                                                                                                                                                                                                                                                                                   |
| Live             | Pushed as the rest of the page is: the watcher's frames read it again, as they read the deliveries and the verdicts, with the minute's safety read behind them. A pending delivery counts down to its next attempt, the page ticking once a second only while one does.                                                                                                          |

## What a person sees

The request's page, top to bottom. Each fact is said once: a stage's
state in a word on its row, why in its detail.

1. **The title:** the event type (or the method and path), with its
   source and **Test** for a test event as badges beside it, and one line
   of facts under it: the method and path, its size, when it arrived. Copy
   as cURL, Replay request and Edit and send are its actions. Replay
   request asks first, since it sends again to every destination routing
   names when it runs, those delivered too, whose handlers run again. The
   question names the environment and neither counts nor names the
   destinations, since routing may change before it runs; it points a
   failed delivery to its own Replay delivery. Cancel has focus first, a
   second confirm sends nothing more, and Back never asks it again.
2. **The timeline** opens as a list of attempts grouped by destination.
   On wide screens, **Timing chart** shows the same history on a shared axis. A row per stage
   (Received, Verify, Route), each its mark, its name and its state in a
   word, then under a Deliver heading a lane per delivery, its
   destination's name and its state in a word, with every attempt as a
   bar on the shared axis and every wait as a labelled break. A moment on
   a stage's row (its arrival, a check, its routing) is a dot, its words
   read out to a screen reader and shown to a pointer, and not written
   beside it. Verify's and Route's rows are chosen by clicking them; an
   attempt by its bar. A request with no delivery (held, or sent nowhere)
   has a Deliver row in the place of its lanes, **Skipped**. The one line
   under the card, **Folded time**, is there only when a wait was folded,
   which the drawing cannot say alone; the next attempt's outline says its
   countdown beside it. On a phone, and in the panel beside a list, there
   is no axis: the stages are rows to choose, as on the axis, and each
   lane a list of its attempts.
3. **What was chosen,** below the timeline: an attempt's detail (its
   response, what we sent, and Replay delivery, the filled button when the
   delivery failed, sent at once; one already delivered, whichever of its
   attempts is shown, asks first, as Replay request does: "Replay the
   delivery to billing in production?", saying its handler, which
   succeeded, runs again, Cancel with focus first, a second confirm or a
   press while its replay is on its way sending nothing, and Back never
   asking again), or a stage's (the
   Verify stage's is what the Verification card was: the verdict, every
   check made of it step by step, Check again and Set secret, and the
   commands from the terminal; Route's, each destination and how it came
   to be one, or why there were none). What is chosen is in the address
   (`?step=verify`, `?step=route`, `?attempt=att_...`), so it can be
   linked to; choosing replaces the address rather than adding to the
   history, so Back leaves the page. Nothing chosen opens on the first
   thing that is wrong (a check that failed, a source routed nowhere,
   then the last attempt of the first lane whose last attempt failed), or
   else on the last attempt. A lane replayed and delivered since it
   failed is not wrong: it opens on the attempt that delivered it, its
   failures and the replay's mark still on the lane before it. A
   delivery replayed from the page is followed: its latest attempt stays
   the one shown, in the same card, so focus stays on Replay delivery
   (and a list beside it answers J, K and Esc), even once another
   delivery's failure is the first thing wrong, until something else is
   chosen; on its own page a replay drops the address's choice for it.
   Beside Deliveries a row is one delivery, and opens on that delivery's
   own last attempt, never on another destination's failure, or on Route,
   where it is named, while it has none. A delivery with no attempt is
   replayed from its lane, whose button goes once it is pending again,
   so focus moves to what is chosen below the timeline.
4. **Body and Headers,** as they arrived.

### The stages

Each stage is in one of four states: done, failed, waiting (it has not
happened yet, and will), or idle (it does nothing for this webhook, and
says why).

| Stage    | Done                                                                                                                                            | Failed                                                                 | Waiting                          | Idle                                                                                                        |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Received | No word: its moment, to the millisecond, on the dot. Its method, size and arrival are the title's facts, and a test event is the title's badge. | (never: a request refused at the door is not stored)                   |                                  |                                                                                                             |
| Verify   | "Verified"; held and then let through, "Verified" or "Released". Its detail: the steps.                                                         | "Held", or "Failed, delivered" under report; the reason in its detail. | (never)                          | "Not verified"; its detail: "Not verified: `stripe` does not verify its webhooks", and Set up verification. |
| Route    | "Routed"; one a replay added is a mark at its time; the detail names each, "as it arrived", "once it passed a check" or "added by a replay".    |                                                                        | Held: "Skipped".                 | "Not routed"; its detail: "No connection for `stripe`", and See connections.                                |
| Deliver  | Each lane's word: "Delivered".                                                                                                                  | "Failed".                                                              | "Retrying", "Waiting", "Paused". | With no lane (unrouted or held), a row of its own: "Skipped"; every delivery cancelled, "Cancelled".        |

A webhook held and then checked again is drawn as it happened: Verify
failed, a break of however long it waited, the check made again (passed,
"Released"), and Route and Deliver from that moment. The first check and
every later one are each a mark on the Verify row; the stage's detail
lists them in order.

Received, Verify and Route are one call to the environment, and only the
arrival is kept, so on arrival the three share that moment: the timeline
does not claim a check took any time it did not measure. What follows
arrival (the first attempt, a check made again, a replay) has times of its
own.

### A delivery's lane

What a lane shows, in words a customer uses. Beside its destination's
name the lane says how it stands in a word ("Delivered", "Retrying",
"Due", "Waiting", "Paused", "Failed", "Cancelled"); a screen reader hears it in full
with the name ("billing: Retrying · attempt 3 next"), and where it is sent
is the name's title.

| What happened (the record)                           | What the lane says                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An attempt (`AttemptRecorded`)                       | A bar, green or red, labelled with its status and duration (`503 · 312 ms`) or how it failed ("Timed out", "Could not connect").                                                                                                                                                                                    |
| A failed attempt with a retry scheduled              | A break after it, labelled from the attempt: "503 · retry after 30 s", or the status alone where that would run into what follows (the break's length is on the axis above). A wait the answer's `Retry-After` made longer than the schedule's (`retryAfter` on the attempt's event) adds "· as Retry-After asked". |
| A pending delivery                                   | A faint bar at its end: "next attempt in 1 m 12 s", counting down, with "· as Retry-After asked" when the answer's `Retry-After` set it. The lane says "Retrying" (heard "Retrying · attempt 3 next"), or "Due".                                                                                                    |
| Its retries used up                                  | A mark where it ended, and the lane says "Failed" (heard "Failed after 6 attempts").                                                                                                                                                                                                                                |
| A delivery a machine sends, waiting                  | A break: "waiting for your machine · 4 m" (`dh listen`).                                                                                                                                                                                                                                                            |
| A machine delivery not taken within the hour         | A mark, the lane says "Failed", and where it ended "No machine was listening" or "No machine took it within an hour", with Replay; what to do is the mark's title.                                                                                                                                                  |
| A replay (`DeliveryReplayed`)                        | A mark, "Replayed by Sam" ("with an API key", "by a member" for one no longer in the workspace, nothing more with sign-in off), and the attempts after it continue the lane, heard "Delivered after a replay" once one goes in.                                                                                     |
| The destination's URL changed (`DeliveryRetargeted`) | A mark, "Now sent to `https://…`"; each attempt's detail says where it went.                                                                                                                                                                                                                                        |
| Cancelled by hand (`DeliveryCancelled`)              | A mark where it was cancelled, "Cancelled by Sam" (worded as a replay's), ending a wait that was under way; the lane says "Cancelled" (heard "Cancelled after 2 attempts"), and nothing is next. One never attempted offers Replay at the mark.                                                                     |
| The environment suspended, then resumed              | A break: "paused · 2 h", on every pending delivery while it lasts; once it has ended, only on a machine's delivery (see Limits).                                                                                                                                                                                    |
| Queued again, offered, claimed, swept                | Nothing. These are how we work, not what happened to the webhook.                                                                                                                                                                                                                                                   |

### An attempt's detail

A card, "Attempt 2 of 6 to `billing`", with its outcome, duration and
start in its head, and Replay delivery for its delivery.

- **When and where:** Sent to (the URL it went to; for an attempt from
  before that was kept, the lane's address, or "Not recorded for this
  attempt" once the destination has moved since), Started, Took.
- **The response:** its status, its headers (a `set-cookie` by name only,
  "Its value is not kept"; past what is kept, "Only the first of its
  headers were kept."), and its body's excerpt as before. A timeout or a
  connection that failed says which, in a sentence.
- **What we added:** the headers we added, each with its value, except a
  signature: ours shows "Signed with your destination's secret ending
  `a3f9`" (and "Also signed with the previous secret ending `…`, accepted
  while it is rolled" for each key while a roll overlaps), a provider's
  made fresh "Stripe signature made fresh with the source's secret ending
  `9c1e`", and a sender's own Standard Webhooks signature beside ours "The
  sender's own signature, sent as it came". Only the secrets that signed
  are named: a scheme whose header carries one signature signs with the
  current secret alone (`Pattern.signsWith`). The headers forwarded from
  the request are named, so a header of the sender's we dropped (an
  `x-durablehooks-*`) is told apart, with a link to the Headers tab for
  their values, which are not repeated.

An attempt drawn in a run (below) says so above its detail, "Drawn as one
bar: 5 attempts that failed alike.", with a button for each.

A signature's value is never shown, for the reason `docs/signatures.md`
gives for never showing the signature expected: a test event's body is the
caller's, so a signature shown back would sign any body for whoever can
send one. Attempts made before this was kept say "Not recorded for this
attempt".

## The time axis

Every moment the timeline shows (a stage's time, an attempt's start and
end, a mark) is a point on one axis shared by every row, so what happened
at the same time lines up. Between two neighbouring points the axis is
drawn as wide as `w(Δ)`:

- `Δ` up to a second: `4 px + 56 px × √(Δ / 1 s)`. A 3 ms check and an
  84 ms attempt are both visible and still in order of length.
- `Δ` over a second: a break of 56 px, drawn as a jagged gap, labelled with
  its length (`30 s`, `2 h 4 m`). A bar that spans a break (a 30-second
  timeout) carries the break inside it.

Then what is not a break is stretched, at most six times, to the room the
card has, and the breaks keep their width: a webhook delivered in 80 ms
reads like a browser's network panel, one retried over a day as a row of
bursts.

The room is the browser's to know, so nothing is measured. A place is kept
as two numbers, the breaks before it and the width before it of what is
not a break, at its narrowest, and written as CSS: the breaks' width, plus
that place's share of `min(100% − every break, 6 × what is not a break)`.
The browser stretches it to the card; the axis at its narrowest (every
break plus what is not one, unstretched) is the timeline's least width,
which is what scrolls when even that does not fit. The clock is written
where a burst begins, where there is room for it at the narrowest (so it
has room at any width), and each break's length on the axis's own row,
above the break. A label is drawn on the card's colour, so it reads over a
break. Something still going on (a wait for a machine, a pause) has a
break of its own after the last moment, since it has no end to draw to.

When the lanes do not fit, a run of three or more attempts of one delivery
that failed the same way (the same status, or the same kind of failure),
with only their retries' waits between them, is drawn as one bar, "Timed
out ×5", and the last attempt of the run stays apart, since it is the one
a person most often wants. Whether they fit is judged against a fixed
room, the 640 px a card has for its axis on a wide screen, not against the
window, so the drawing is the same at any width. Choosing the bar chooses
its first attempt, whose detail lists every attempt in it. Only if the
timeline is still wider than its card does it scroll, opened at its end,
where the latest is.

The axis is pure (`domain/TimelineAxis.ts`: moments in, places, breaks and
their CSS out; `offset` is the same rule in pixels for a room given,
which the tests read), tested as such. Narrower than `sm`, there is no
axis: each lane becomes a list of what happened in it (its attempts, each
to be chosen, a replay, a retarget, a wait for a machine or a pause, how
it ended, the next attempt's countdown), the gap since the line before
written in the margin; a retry's wait is that gap, not a line of its own.

The timeline is a list to a screen reader: each row and lane a list item,
each attempt read as "Attempt 2: 500, 1.2 seconds, after a wait of 30
seconds". The bars are drawn beside the words, never instead of them.

## Where it comes from

No row is written for the timeline. It is read from the environment's own
database, in one call to its object:

- the request's summary, the list's columns (`findSummary`): arrival,
  source, its verdict and the check's steps, never its body;
- its deliveries and their attempts;
- the change log's rows whose subject is the request or one of its
  deliveries (`change_log_subject_id`, read a hundred identifiers at a
  time), for what only the log has: a check made again, a replay and a
  cancel, each with who asked, a retarget, the order attempts were recorded in (an
  attempt's start is its sender's clock, a machine's for `dh listen`), and
  a machine's delivery resumed after a pause;
- while the environment is paused, since when (the pause's own record,
  kept only while it lasts).

**The change log is customer data.** What only the log has is part of
what a customer is shown, so the log's rows about a request are kept
exactly as long as the request: any retention, export or deletion of
requests takes the rows whose subject is the request or one of its
deliveries with it, and never prunes the log on its own schedule.
Retention (a plan's days, or `DURABLEHOOKS_RETENTION_DAYS`,
docs/definition.md) does exactly that: a request it deletes goes with its deliveries, their
attempts and those rows, in one transaction, and a request still
pending a delivery is kept until it settles, so a timeline is shown
whole or not at all. With neither, nothing is pruned for age.

What is newly kept, on rows already written (so the free plan's count of
rows written does not move):

- **The headers a hand-out added,** summarised as the timeline shows them
  (names, values, and for a signature its kind and its secrets' last four),
  written on the delivery's row with the claim, and taken by the attempt
  that claim comes to when it is recorded. The summary is made where the
  headers are made (`DeliveryHeaders.ts` returns it beside them), so
  nothing reads a signature to redact it, and it names exactly the
  secrets that signed. A machine's attempt gets the same, from its `Take`.
- **The response's headers,** at most 50 and 8 KB (of names and values,
  as UTF-8, the last value cut at a character), by `HttpSender`
  (`adapters/http`), for the dispatcher and `dh listen` alike. A
  `set-cookie` is kept by name only. A machine reports them in `Outcome`
  as a new optional field (the relay's protocol only grows); an older `dh`
  reports none, and its attempts say so. What a machine reports is its
  client's to choose, so the same rule is applied again where every
  attempt is recorded (`asKept`, in `settle`).

- **Who asked** for a replay, a cancel or a check made again, on the
  event the log writes for it (`by`).

Two new columns on `attempts` (`sent_headers`, `response_headers`) and one
on `deliveries` (`handed_out_headers`), JSON, nullable: a migration that
only adds.

## The contract

Two reads, in `packages/api` (`Timeline.ts`), behind `Access.toEnvironment`
like every other:

- `GET /v1/environments/:environmentId/requests/:requestId/timeline` gives
  the request's summary, its stages and its lanes, with attempts as
  summaries (number, start, duration, status or failure kind, URL).
- `GET /v1/environments/:environmentId/deliveries/:deliveryId/attempts/:attemptId`
  gives one attempt whole: its response (headers, excerpt) and what we
  sent. Read when an attempt is chosen, so a lane of many attempts stays a
  small answer.

Who asked for a replay, a cancel or a check made again (`by`) is answered as it is
kept: the label `SetBy.ts` gives a caller (a member's account identifier,
an API key's `key_...`, or `anyone` with sign-in off), as a secret's
`setBy` is. A client words it as it words `setBy`; to name a member, it
matches the label with a `userId` of the workspace's members
(`GET /v1/workspaces/:workspaceId/members`).

Stages are a tagged union (`Received`, `Verify`, `Route`, `Deliver`), each
with its state and, when idle, why. A lane's steps are a tagged union too
(`Attempt`, `Waited` with `retry`, `machine` or `paused`, `Replayed`,
`Cancelled`, `Retargeted`, `Next`, `Ended`, and `Folded` for the attempts a long lane
leaves out), worked out on the server, in the delivery
context's domain, so an agent reading the API is told what happened and
not left to infer it. The union grows: a filter or a transform is a stage
added to the list, a connection's own steps a step added to a lane; a
client draws a stage it does not know by its title and state alone.

## Code shape

- `contexts/delivery/src/domain/RequestTimeline.ts`: the fold from a
  request, its deliveries, their attempts and their events to stages and
  lanes, and every rule of what is said and what is left out (requeued,
  offered and the claim are never steps). Pure, tested beside it with the
  clock in the test's hands. The verdict comes in as the delivery context
  keeps it, so the context imports nothing of signatures.
- `contexts/delivery/src/application`: `Timelines.read` on the existing
  repositories and a port to the context's own history (`DeliveryHistory`,
  on `ChangeLog.forSubjects`); `adapters/sqlite` implements it
  (`DeliveryHistorySqlite.ts`) and the new columns, tested against SQLite
  in memory.
- `contexts/signatures/src/domain/DeliveryHeaders.ts`: returns the summary
  beside the headers, naming the keys a pattern signs with
  (`Pattern.signsWith`). `adapters/http`: the response's headers.
- `apps/environment`: `requestTimeline` and `attempt` on `EnvironmentRpc`,
  `EnvironmentCore.ts`, `EnvironmentClient.ts`; the claim and `Take` keep
  the summary; `Outcome` takes response headers.
- `packages/api`: `Timeline.ts`, the two endpoints above the
  `Authentication` middleware; `apps/api/src/ApiWorker.ts` handles them.
- `apps/web/src/app`: `queries/GetTimeline.ts` (tagged `RequestTag`, and
  read again by its entry for a change about its request, `requestOwn`;
  `refetchInterval: WatchRules.safetyRead`) and
  `queries/GetAttempt.ts` (read only for the attempt chosen), and
  `ListMembers` only to name a member who replayed or checked again, never
  with sign-in off; `domain/TimelineAxis.ts` (the axis) and
  `domain/Timeline.ts` (every sentence, and each stage's and lane's word);
  `#ui/track` (rows on one axis: bars that are buttons, breaks, marks and
  labels, names held in place while the rows scroll);
  `components/Timeline.ts` (the card, its rows the way to choose a stage),
  `components/AttemptDetail.ts`; `pages/requests/RequestPage.ts`
  laid out again around them, the Verification card's content moved into
  the Verify stage's detail. `?step` and `?attempt` in the route's search.
  The countdown ticks once a second only while a lane is pending, and is
  left out of the devtools' recording.

Operators: nothing. `OperatorView.ts` copies field by field and copies
none of this; the admin contract has no timeline.

## Limits

- A lane draws at most its first 10 and last 40 attempts, the rest folded
  into one break that says how many; the answer carries the count. The
  attempts folded away cannot be chosen on the timeline; each is still
  read whole by its identifier, which the delivery's own read lists.
- The timeline names the destinations a request has deliveries for, at
  most what routing allows a source.
- A replay or a check made again before who asked was recorded says only
  when.
- A pause that has ended is drawn only on a machine's delivery, whose
  resume the log records (`DeliveryResumed`), and from the lane's last
  point before it: when a pause began is kept only while it lasts, and the
  log has no event for a pause or its end. On a delivery the dispatcher
  sends, an ended pause leaves no trace, and its next attempt simply comes
  later.
- A retry's wait runs from the end of the failed attempt to the start of
  the next, so it includes the time its message spent on the queue (or
  waiting for the sweep, when one was lost).

## The plan

Built one slice at a time, each its own commit on one branch, implemented
by a subagent and reviewed here. Each runs `bun run verify:fast` and the files
named, never `verify`, and says which it ran.

1. **The fold.** `RequestTimeline.ts` and its tests: every row of the two
   tables above, the held-and-released webhook, a machine's delivery, a
   pause, a replay after failing, the fold of a long lane.
2. **What is kept.** The migration, the summary from `DeliveryHeaders.ts`,
   response headers in `HttpSender`, `ChangeLog.forSubjects`, `Timelines`,
   in `adapters/sqlite/test` and `adapters/http/test`.
3. **The object and the API.** The two RPC calls and endpoints, the
   claim, `Take` and `Outcome`, `docs/relay.md`. Checked with
   `apps/environment/test/Timeline.test.ts` (retries, replay, the timeline
   read back), `apps/environment/test/CheckingAgain.test.ts` (Verify:
   verified, held, checked again; what was sent shows no signature's
   value) and
   `apps/environment/test/Taking.test.ts` (a machine's attempt, an
   `Outcome` without headers).
4. **The dashboard.** The axis and words with their tests, the
   components, the request page, scenes and stories in `apps/web/test/app`;
   then the page running against a stack, read through the devtools, in
   light and dark and at a phone's width.
5. **Docs and the journey.** "The timeline" in
   `apps/web/content/docs/inspecting.md`, led by the dashboard;
   `docs/definition.md` (milestone 8 renamed, the decision recorded); a
   local journey, `e2e/journeys/local/timeline.e2e.ts`: a verified
   webhook to two destinations, one failing then recovering, read on the
   page as a person sees it.

Then the pull request, and CI.

## Open questions

- Whether `dh` gets `dh requests timeline` once the API has settled.
