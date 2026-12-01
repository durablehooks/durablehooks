---
title: Inspecting requests
description: The Requests list and its filters, a request's page and its timeline, finding a request by id, and the Overview's numbers.
---

Every webhook an environment receives is kept as a request, exactly as it
arrived.

## The Requests list

**Requests** lists every webhook the environment received, newest first,
with its source, path, size and when it arrived, and how its deliveries
went. It stays up to date while it is open: **Live** means a new webhook
shows the moment it arrives, without a reload. If the dashboard cannot keep
its connection to the environment, it says **Refreshing every 5s** instead,
and reads the list again every five seconds until it can. Narrow it with:

| Filter           | Choices                                                          |
| ---------------- | ---------------------------------------------------------------- |
| **Source**       | **All**, or one source.                                          |
| **Verification** | **Any**, **Verified**, **Failed**, or **Not checked**.           |
| **Deliveries**   | **Any**, **Failed**, **Pending**, or **Not routed** (none made). |
| **Received**     | **Last hour**, **Last 24 hours**, **Last 7 days**, **Any time**. |

The filters are part of the page's address, so a link to it shows the same
list.

A webhook whose source [verifies](/docs/verifying-signatures) is marked
**Verified**, **Held** (it failed, and was not delivered: its deliveries
say **Not delivered**), or **Failed, delivered** (it failed under report
mode). A test event sent from Durablehooks is marked **Test**.

## A request's page

Select a request to open it. At the top are when it was received, its size
and its source; below them, what happened to it, from the moment it
arrived to the last attempt of each delivery; and at the bottom **Body**
and **Headers**, exactly as it arrived (JSON laid out, text as text, and
other bytes noted by their size).

**Replay** at the top sends the request's deliveries again, to wherever
its source is connected now: see [Deliveries](/docs/deliveries#replay).
**Copy as cURL** copies a `curl` command that sends the same request to
your ingest address again, as a new request: a way to send it once more
while you work on your app.

### The pipeline

A line of four stages says where the webhook got to, and where it stopped:

| Stage        | What it says                                                                                                                                                                         |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Received** | Its method, size and content type. A test event says **Sent by Durablehooks as a test**.                                                                                             |
| **Verify**   | **Verified as Stripe**, or why it failed and whether it was held or delivered anyway, such as **Signature did not match · held**. A source that does not verify is **Not verified**. |
| **Route**    | **Sent to 2 destinations**; **Not routed until it passes a check** for a held webhook; **No connection for stripe** when its source goes nowhere.                                    |
| **Deliver**  | How its deliveries stand: **Delivered to 2 of 2**, **1 failed after 3 attempts**, **1 delivered, 1 retrying in 12 s**, or **Nothing to deliver**.                                    |

A stage that did nothing for this webhook is drawn grey, and says why.

### The timeline

The **Timeline** card draws the same stages as rows, then a lane for each
delivery, under its destination's name, with how it stands (**Delivered**,
**Retrying · attempt 3 next**, **Failed after 3 attempts**) and where it is
sent. Every row shares one line of time, so what happened at the same
moment lines up. It stays up to date while it is open (**Live**), and a
delivery waiting for a retry counts down to it: **next attempt in 12 s**.

Each attempt is a bar, green where your app answered with a `2xx` and red
where it did not, labelled with its status and how long it took
(`503 · 312 ms`, **Timed out**, **Could not connect**). Between them:

- **A wait.** Anything up to a second is drawn to scale. Anything longer
  is drawn as a gap of the same width, whatever its length, with the
  length written over it (`30 s`, `2 h 4 m`), so a webhook delivered in
  80 ms and one retried over a day both fit. The wait after a failed
  attempt is its retry's, labelled with how the attempt ended and, where
  there is room, how long it waited: **503 · retry after 30 s**. A
  delivery for your machine shows how long it waited for it (**waiting
  for your machine · 4 m**); one in an environment that is paused,
  **paused** and for how long.
- **A mark.** A replay, with who asked: **Replayed by Sam** for a member,
  **Replayed with an API key** for a program, or **Replayed** with sign-in
  off. **Now sent to** a new URL, when the destination's URL changed in
  routing. Attempts after a mark are still the same delivery.
- **A folded run.** When a lane has too many attempts to fit, three or
  more attempts in a row that failed the same way are drawn as one bar, such as
  **Timed out ×5**, with the last of them apart. Choosing the bar shows
  each attempt in it. A very long lane shows its first 10 and last 40
  attempts, and says how many it leaves out between them (**25 more
  attempts**).

The legend under the card says what each colour means. On a narrow
screen there is no line of time: each lane is a list of its attempts,
with the time since the line before in the margin.

### Choosing what to read

Choose a stage or an attempt, on the pipeline or the timeline, and its
detail opens below. The page's address says what is chosen, so a link to
it opens on the same thing. With nothing chosen, the page opens on the
first thing that went wrong (a check that failed, a source routed nowhere,
an attempt that failed), or else on the last attempt.

**An attempt** shows where it was sent, when it started and how long it
took, and then:

- **Response**: the status and the headers your app answered with, and
  the start of its body. An attempt that **Timed out** or **Could not
  connect** says which, in a sentence. A cookie your app set is named, and
  **Its value is not kept**.
- **What we added**: every header Durablehooks added to the request's own,
  with its value (`x-durablehooks-delivery-id`, `x-durablehooks-attempt`
  and the rest), except a signature, which is described instead: **Signed
  with your destination's secret ending a3f9** for ours, and for a
  verified webhook the provider's made again, such as **Stripe signature
  made fresh with the source's secret ending 9c1e**. While a secret is
  being rolled, a second line names the previous one. The headers your
  sender sent are not repeated: **see them under Headers**.

A signature's value is never shown, here or anywhere: a test event's body
is whatever its sender chose, so a signature shown back would sign any
body for whoever can send one. An attempt made
before Durablehooks kept these says **Not recorded for this attempt**.

**Replay** on an attempt sends its delivery again: another attempt of the
same delivery, at the end of its lane.

**Verify** shows the verdict in a sentence and the check step by step,
under **Checked on arrival** and each **Checked again**, with who asked:
the header found and read, when it was signed against when it arrived,
and which secret matched, by its last four. For one that failed, it says
why and **What to do**: see
[Verifying signatures](/docs/verifying-signatures#reading-why-one-failed).
A held webhook has no deliveries and no **Replay**: **Check again** checks
it with the source's secrets now, and delivers it if it passes. The
timeline then draws it as it happened: the first check, how long it was
held, the check made again, and its deliveries from that moment.

**Route** lists where routing sent it, each destination with when: **as it
arrived**, **once it passed a check**, or **added by a replay** (a replay
of the request gives it a delivery to a destination connected since). A
webhook routed nowhere says so, with **See connections**.

## Finding a request by id

The field in the bar at the top of the dashboard, **Find a request by
identifier**, opens a request from its id (`req_…`) or from one of its
deliveries' ids (`dlv_…`), such as one your app logged from
`x-durablehooks-delivery-id`. On a narrow window the field is not shown.

## The Overview

**Overview** counts what the environment received and delivered over the
last hour, 24 hours or 7 days (**1h**, **24h**, **7d**):

- **Requests received**, against the window before.
- **Delivered**: the share of settled deliveries that were delivered.
- **Failed**, and across how many destinations.
- **Median response**: how quickly your app answered, with the 95th
  percentile.

Where a source verifies, **Held** counts the webhooks held in the window,
and how many are held now, waiting to be checked again, however long ago
they arrived. A source that verifies with no secret, or from
which everything failed verification in the last day, has a banner above
the figures that leads to its screen.

Below are a chart of deliveries over the window, **Needs attention** with
the destinations whose deliveries failed (and **View all failed**), and
**Sources** with how each source's deliveries went; a source whose
webhooks were all held says how many, and one no connection names is
**Not routed**.

## From the terminal

```bash
dh requests list --deliveries failed --since 24h
dh requests list --verification failed  # or verified, or none
dh requests get req_01...
dh activity --window 24h
```

See [the CLI reference](/docs/cli#watching-and-reading). `dh` has no
command for the timeline yet; the API serves it, at
`GET /v1/environments/:environmentId/requests/:requestId/timeline`.
