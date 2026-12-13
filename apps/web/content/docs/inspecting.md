---
title: Inspecting requests
description: Find a webhook you received: filter and search the Activity list, read a request's timeline and attempts, and see what the Overview says needs you.
---

Every webhook an environment receives is kept as a request, exactly as it
arrived.

## The Activity list

An environment opens on **Activity**. Choose **Receive → Incoming events** for webhooks from senders or **Send → Outgoing events** for events you publish. Choose **Events** for one row per
webhook or **Deliveries** for one row per destination delivery. Switching
keeps the time range and any open webhook. Filters specific to the previous
view stay in your browser history.

**Incoming events** lists every webhook the environment received,
newest first: what it is about (its event type, or its method and path),
its status, and when it arrived. Its status is one of:

| Status                   | Meaning                                                                   |
| ------------------------ | ------------------------------------------------------------------------- |
| **Captured**             | Kept here, sent nowhere: routing has no destination for its source.       |
| **Held**                 | It failed its source's signature check, so it was kept and not delivered. |
| **_n_ of _m_ failed**    | A delivery ran out of retries.                                            |
| **_n_ of _m_ pending**   | A delivery is still being sent or retried.                                |
| **_n_ of _m_ delivered** | Every delivery succeeded.                                                 |

A webhook with one delivery says its state alone: **Delivered**,
**Failed**, **Pending** or **Cancelled**.

On a phone, or with a request open beside the list, each row is stacked:
the event and its **Test** mark with the time, then its method, path and
status, then each column you chose, so none is cut off.

### The capture URL

Beside the title is a **Capture URL** to copy: your environment's
[ingest address](/docs/receiving#your-ingest-address) with a source
routing does not use yet, `inbox` (or `inbox-2`, and so on, when routing
already names it). Send anything to it, JSON or plain text, and it is
listed here as **Captured**. It is for looking at what a sender sends:
nothing is forwarded or verified until you connect it to a destination,
from **Set up forwarding** or
**Sources**. Before your first webhook, the list shows the URL under
**Send a webhook to this URL**, with a `curl` command for it. `dh inbox` prints the same
URL: see [the CLI](/docs/cli#capturing-webhooks). It stays up to date while it is open: **Live** means a new webhook
shows the moment it arrives, without a reload. If the dashboard cannot keep
its connection to the environment, it says **Refreshing every 5s** instead,
and reads the list again every five seconds until it can. Narrow it with
the filters above the list, one chip each: click a chip to pick from its
choices. A chip that narrows the list is filled in and has a **×**, which
sets it back to its default: **All** for **Source**, **Any** for
**Verification** and **Outcome**, and **Any time** for **Time**.

| Filter           | Choices                                                                    |
| ---------------- | -------------------------------------------------------------------------- |
| **Source**       | **All**, or one source: the first segment of a path, routed or captured.   |
| **Verification** | **Any**, **Verified**, **Failed**, or **Not checked**.                     |
| **Outcome**      | **Any**, **Failed**, **Pending**, or **No deliveries** (captured or held). |
| **Time**         | **Last hour**, **Last 24 hours**, **Last 7 days**, **Any time**.           |

The filters are part of the page's address, so a link to it shows the same
list.

### Event type

Each row is named by the webhook's **event type** when it says one, such
as `invoice.paid` or `push`, with its method and path beside it, and by its
method and path when it does not. Durablehooks reads the event type once,
as the webhook arrives:

1. From the provider's own header, where it sends one: `X-GitHub-Event`
   (GitHub), `X-Gitlab-Event` (GitLab), `X-Gitea-Event` (Gitea),
   `X-Event-Key` (Bitbucket), `X-Shopify-Topic` (Shopify) or
   `X-WC-Webhook-Topic` (WooCommerce).
2. Otherwise, from a JSON body: the first of its top-level `type`,
   `event`, `event_type`, `eventType` or `topic` that is text, as Stripe,
   Svix and Standard Webhooks senders write `type`.

A request opened beside the list, or on its own page, is titled with its
event type too.

### Columns from the body

**Columns**, at the end of the filters, shows a field of each webhook's
JSON body as a column of the list: type a path into the body, such as
`data.object.amount`, and **Add**. A path is keys joined by dots, with
`[0]` for an item of a list (`items[0].id`), and the list shows up to
three. A value is shown as it reads: text without quotes (`usd`), a
number or `true` as it is, `null` where the body says null, an object or
a list as JSON, and a dash where a body has nothing there or is not JSON.
A value whose JSON, quotes and escapes included, is longer than 200
characters is cut there, ending in `…`. Remove a column with its **×** in
the same place. The columns are part of the address, like the filters, so
a link shows them too.

### Searching bodies and headers

The search field at the start of the filters finds the webhooks whose body
and headers match what you type. Type one or more terms, separated by
spaces, and press **Enter**: a webhook is listed when every term matches.
A search has at most 8 terms and 500 characters.

| You type                     | It finds webhooks whose…                                                     |
| ---------------------------- | ---------------------------------------------------------------------------- |
| `acme`                       | body or headers contain `acme`, in any case                                  |
| `"card declined"`            | body or headers contain the words in quotes, spaces included                 |
| `type:invoice.paid`          | JSON body has `invoice.paid` at `type`, exactly                              |
| `data.object.amount:1200`    | JSON body has `1200` at that path, as a number (`1200`, `1200.0`) or as text |
| `data.object.paid:true`      | JSON body has `true` there, as `true` or as text                             |
| `customer.name:"Acme Inc"`   | JSON body has `Acme Inc` at that path: quote a value with spaces             |
| `header.x-github-event:push` | header `X-GitHub-Event` contains `push`, in any case                         |

A path is written as for [Columns](#columns-from-the-body): keys joined by
dots, with `[0]` for an item of a list. A term with a colon is a field or
a header, so to search for text with a colon in it, put it in quotes
(`"10:30"`). Under the filters, the list says back the terms it searched
for; a search it cannot read says why there instead, such as a path that
is not one.

The search works with the other filters and with columns: pick a source
or **Last 24 hours** to search fewer webhooks. Like them, it is part of the
address, so a link shows the same search, and the browser's back button
undoes it.

Durablehooks searches the newest webhooks first, and at most 2,000 of them
at a time, so that a search never slows down receiving. Of each, it reads
the first 256 KiB of the body, and a field only of a body no larger, and
it reads at most 32 MiB of bodies at a time, so with large bodies it may
stop before 2,000. When a search stops before the oldest webhook with fewer than a page of
matches, the list says so, such as **Searched the newest 2,000 requests**,
and **Search older** goes on from where it stopped. A search with no match
in those says **No match in the newest 2,000 requests**, with **Search
older**.

The same field takes a request's or a delivery's id: see
[Finding a request](#finding-a-request).

### Verification

A webhook whose source [verifies](/docs/verifying-signatures) and that
failed its check says **Held** in its Status column (it was not
delivered), or is marked **Failed, delivered** (it failed under report
mode). One that passed is not marked: **Verification** narrows the list to
**Verified**. A test event sent from Durablehooks is marked **Test**.

### Saved views

Narrowed a list the way you look at it often? **Save view**, at the end
of the filter bar on **Activity** and **Deliveries**, keeps it under a
name: its filters, its search and its columns, not the page you were on.
It is listed under **Saved views** in the sidebar, and opens the list
narrowed that way again, marked while it is the list shown.

Each view's **⋯** menu renames it, removes it (after asking), or, on its
own list narrowed differently, **Update to the current filters**. Views
are yours alone: nobody else in the workspace sees them, and each
environment has its own, up to 50. There is no `dh` command for them.

## A request

Click a request to open it beside the list, so you can read it and stay
where you were. At the top are its event type, with its source and
**Test** for a test event beside it, and under it its method and path, its
size and when it was received; below them, its timeline, from the moment
it arrived to the last attempt of each delivery; and at the bottom
**Body** and **Headers**,
exactly as it arrived (JSON laid out, text as text, and other bytes noted
by their size).

The open request is part of the list's address too, so a link opens the
list with it beside it, and the browser's back button closes it. With the
keyboard, once you are in the list or the request beside it (click it, or
**Tab** to it), **J** and **K** move to the next and previous request (and
the one beside the list with them), **Enter** opens it, and **Esc** closes
it. Elsewhere on the page they type as letters do.
In a narrow window the request takes the whole width, with a close button
at its top.

**Open on its own page** (the arrow at the top of the panel) opens the
request on a page of its own, with the same parts laid out wider, at an
address you can share.

**Replay request** at the top sends the request again to every
destination its source is connected to now in this environment, including
those that already delivered it, whose handlers run again. So it asks
first, naming the environment, with **Cancel** selected. Routing may have
changed since the request arrived, so the question names no destinations
from the timeline. To retry one failed delivery, use
**Replay delivery** on its attempt instead: see
[Deliveries](/docs/deliveries#replay).
**Copy as cURL** copies a `curl` command that sends the same request to
your ingest address again, as a new request: a way to send it once more
while you work on your app.
**Edit and send** sends its body and headers, changed as you like, as a
new test event from the same source: see
[Deliveries](/docs/deliveries#edit-and-send).

### The timeline

The **Timeline** groups attempts by destination. Choose an attempt to see
its response. If the request opens in a side panel, select **Open on its own page**.
On a wide screen, open **Timing chart** there to compare attempts and waits
across destinations. Both views show the same stages.

| Row          | What it says                                                                                                                                                                                                                                                                       |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Received** | When it arrived, on the line of time.                                                                                                                                                                                                                                              |
| **Verify**   | **Verified**, **Held**, or **Failed, delivered** when its source only reports, a held webhook checked again under report mode included. **Released** for a held webhook checked again and delivered since its source no longer verifies. **Not verified** when it does not verify. |
| **Route**    | **Routed**; **Skipped** for a held webhook; **Not routed** when its source goes nowhere.                                                                                                                                                                                           |
| **Deliver**  | A lane per delivery, each **Delivered**, **Retrying** (**Due** before its first attempt), **Waiting** (for your machine), **Paused**, **Pending** or **Failed**. With none, **Skipped**.                                                                                           |

A stage that did nothing for this webhook is drawn grey. Why it stands as
it does is its detail, below the card: choose its row. In the chart, rows share
one line of time, so what happened at the same moment lines up. It stays
up to date while it is open (**Live**), and a delivery waiting for a
retry counts down to it: **next attempt in 12 s**, with **as Retry-After
asked** when your app's answer asked for a longer wait
([Retries](/docs/deliveries#retries)).

In the timing chart, each attempt is a bar, green where your app answered with a `2xx` and red
where it did not, labelled with its status and how long it took
(`503 · 312 ms`, **Timed out**, **Could not connect**). Between them:

- **A wait.** Anything up to a second is drawn to scale. Anything longer
  is drawn as a gap of the same width, whatever its length, with the
  length written over it (`30 s`, `2 h 4 m`), so a webhook delivered in
  80 ms and one retried over a day both fit. The wait after a failed
  attempt is its retry's, labelled with how the attempt ended and, where
  there is room, how long it waited: **503 · retry after 30 s**, or
  **429 · retry after 10 m · as Retry-After asked** when the answer
  asked for longer. A
  delivery for your machine shows how long it waited for it (**waiting
  for your machine · 4 m**); one in an environment that is paused,
  **paused** and for how long.
- **A mark.** A replay, with who asked: **Replayed by Sam** for a member,
  **Replayed with an API key** for a program, or **Replayed** with sign-in
  off. **Now sent to** a new URL, when the destination's URL changed in
  routing. **Cancelled by Sam** where a delivery was cancelled, and its
  lane says **Cancelled**. Attempts after a mark are still the same
  delivery.
- **A folded run.** When a lane has too many attempts to fit, three or
  more attempts in a row that failed the same way are drawn as one bar, such as
  **Timed out ×5**, with the last of them apart. Choosing the bar shows
  each attempt in it. A very long lane shows its first 10 and last 40
  attempts, and says how many it leaves out between them (**25 more
  attempts**).

When a wait is folded, a line under the card says so: **Folded time**. On a
narrow screen there is no line of time: the stages are rows to choose, and
each lane is a list of its attempts, with the time since the line before
in the margin.

### Choosing what to read

Choose a stage or an attempt in either view and its
detail opens below. On a request's own page the address says what is
chosen, so a link to it opens on the same thing; beside the list, **Open
on its own page** opens on what you chose. With nothing chosen, a request
opens on the first thing that is wrong (a check that failed, a source
routed nowhere, a delivery whose last attempt failed), or else on the last
attempt. A delivery you replayed and that was delivered opens on the
attempt that delivered it, with the attempts that failed before it and
who replayed it still on its lane. A delivery you replay here stays the
one shown, its latest attempt, even when another destination's failure
is then the first thing wrong. A row of **Deliveries** opens on that
delivery's own latest attempt, even when another destination's failed,
or on **Route**, where it is named, before it has an attempt.

**An attempt** shows where it was sent, when it started and how long it
took, and then:

- **Response**: the status and the headers your app answered with, and
  the start of its body. An attempt that **Timed out** or **Could not
  connect** says which, and after how long or why. A cookie your app set
  is named, and its value is **Not kept**.
- **Delivery headers**: every header Durablehooks added to the request's own,
  with its value (`x-durablehooks-delivery-id`, `x-durablehooks-attempt`
  and the rest), except a signature, which is described instead: **Signed
  with your destination's secret ending a3f9** for ours, and for a
  verified webhook the provider's made again, such as **Stripe signature
  made fresh with the source's secret ending 9c1e**. While a secret is
  being rolled, a second line names the previous one. The headers your
  sender sent are named under **Forwarded**, not repeated: **View in
  Headers** shows them.

A signature's value is never shown, here or anywhere: a test event's body
is whatever its sender chose, so a signature shown back would sign any
body for whoever can send one. An attempt made
before Durablehooks kept these says **Not recorded for this attempt**.

**Replay delivery** on an attempt sends that delivery again: another attempt of the
same delivery, at the end of its lane. A delivery that was already
delivered asks first, whichever of its attempts you are reading, since
its handler runs again.
It goes to the destination's current
URL, or the URL it last used if the destination was removed from routing or
moved to or from `dh listen`. While a delivery is pending,
**Cancel delivery** beside it stops it: see
[Deliveries](/docs/deliveries#cancel).

**Verify** shows the verdict's mark, what it was checked as, its
**Mode**, and the secret that matched; then the check step by step, a
line each, under **Checked on arrival** and each **Checked again**, with
who asked: the header found and read, when it was signed against when it
arrived, and which secret matched, by its last four. For one that failed,
its **Reason**, with what to do behind the ⓘ beside it: see
[Verifying signatures](/docs/verifying-signatures#reading-why-one-failed).
A held webhook has no deliveries and no **Replay request**: its Verify row says
**Held** and its Deliver row **Skipped**, and **Check again**,
on the Verify card, checks it with the source's secrets now, and delivers
it if it passes. The
timeline then draws it as it happened: the first check, how long it was
held, the check made again, and its deliveries from that moment.

**Route** lists where routing sent it, each destination with when: **as it
arrived**, **once it passed a check**, or **added by a replay** (a replay
of the request gives it a delivery to a destination connected since). A
webhook routed nowhere says why, with **See connections**.

## Finding a request

On **Activity**, its search field, **Search webhooks, bodies and
headers**, is the quickest way to a webhook: press **⌘K** (on Windows and
Linux, **Ctrl+K**) to go to it. On every other screen the same field is
across the top.

- A request's id (`req_…`), or one of its deliveries' ids (`dlv_…`), such
  as one your app logged from `x-durablehooks-delivery-id`, opens that
  request beside the Activity list.
- Anything else searches **Activity** for it: see
  [Searching bodies and headers](#searching-bodies-and-headers). The
  list's other filters stay as they are.

## The Overview

**Overview** leads with what needs you. A destination that is failing (its
deliveries are being retried and its last attempt did not succeed) has a
banner, **billing is failing**, with a line of facts: what it last
answered (such as `503 Service Unavailable`, a timeout, or that it could
not connect) and when, how many deliveries are retrying and when the next
attempt is, and how many ran out of retries, as in `503 Service
Unavailable · 2m ago · 12 retrying · next attempt in 2 min · 3 failed`,
with **View 12 deliveries** and **View 3 failed**. A destination
that is not failing but has deliveries that ran out of retries has a
banner of its own, **Deliveries to billing failed**, with the same facts:
what it last answered, how many are still retrying and when the next
attempt is when some are, and what failed (`200 OK · 2m ago · 2 retrying ·
next attempt in 2 min · 3 failed`), with **View 2 deliveries** when some
are retrying and **View 3 failed**. More than two
destinations that need you are one banner, **3 destinations need
attention**, naming them, with **View pending deliveries** when any of
them has deliveries retrying and **View failed deliveries** when any has
deliveries that ran out of retries. A banner counts only what is failed
now: once you replay a failed delivery and it is delivered, it needs
nothing, and when every one is, the banner goes. The first banner also has **Set up
alerts**, or **Alerts on** once someone is told. A source that verifies with
no secret, or from which everything failed verification in the last day,
has one too, which leads to its screen.

A new environment, with no request, no source and no routing, shows
**No webhooks yet** and **Get started** instead of the rest. Where
requests are deleted after a retention period, routing, sources and the
counts below are kept, so an environment that is set up keeps its window,
figures and tables when none of its requests are left. While its window
is empty too, **Send a webhook** opens Get started at that step.

Then it counts what the environment received and delivered over the last
hour, 24 hours or 7 days (**1h**, **24h**, **7d**):

- **Requests received**, against the window before.
- **Delivered**: how many sends succeeded in the window, of those and
  the deliveries failed now and pending now, such as `18 of 30`, so it
  never says everything was delivered while some wait. It counts sends,
  not distinct deliveries: one that failed and was replayed and delivered
  counts once, but one replayed after it was already delivered, by
  **Replay delivery** or **Replay request**, counts each time it succeeds.
- **Failed**: how many of the deliveries that failed in the window are
  failed now, and how many are retrying (`12 retrying`). Past 1,000 failed
  now it says **1,000+**; **Delivered** then gives the count delivered
  with no share, and a banner says how many failed in the window
  (`1,400 failed in the last hour`), not how many are failed now.
- **Median response**: how quickly your app answered, with the 95th
  percentile.

Where a source verifies, **Held** counts the webhooks held in the window,
and under it how many are held now (`3 still held`), however long ago
they arrived.

Below are a chart of deliveries over the window and two tables. The chart
is history: a failure stays where it happened after you replay it.
**Destinations** says how each stands: **Failing**, **Failed** (deliveries
ran out of retries in the window and are failed still), **Retrying** (deliveries wait, and it
answers again), **Unknown** (its last attempt failed, and too many
deliveries are pending to tell whether its own are retrying),
**Healthy**, or **No deliveries**; what it last answered
and when it is next tried; and how many sends to it succeeded, counted
as **Delivered** is, such as `0 of 12`.
**Sources** shows incoming volume, the verification policy and delivery
counts. **Enforced** and **Report only** describe how signatures are
checked. Open an individual request for its verdict. **Held** counts
webhooks awaiting review, including ones received before you set a secret.
A source without a route is **Not connected**.

## From the terminal

```bash
dh requests list --deliveries failed --since 24h
dh requests list --verification failed  # or verified, or none
dh requests list --field data.object.amount  # up to three
dh requests list --search 'type:invoice.paid header.x-github-event:push "card declined"'
dh requests get req_01...
dh activity --window 24h
```

See [the CLI reference](/docs/cli#watching-and-reading). `dh` has no
command for the timeline yet; the API serves it, at
`GET /v1/environments/:environmentId/requests/:requestId/timeline`.
