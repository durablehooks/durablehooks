---
title: Inspecting requests
description: Find a webhook in Activity and see what happened at each destination.
---

Open **Receive → Incoming events** for webhooks from senders or **Send → Outgoing events** for events you publish. [Jump to replay options](#a-request).

## The Activity list

An environment opens on **Activity**. Choose **Events** for one row per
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

Copy the **Capture URL** or run [dh inbox](/docs/cli#capturing-webhooks). Send a sample and look for **Captured**. Choose **Set up forwarding** to connect a destination. Until then, nothing is verified or forwarded.

**Live** shows new events immediately. **Refreshing every 5s** means the live connection dropped. Select a filter to narrow the list or use **×** to reset it.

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

Select a request to see its source, time, path, timeline, **Body** and **Headers**. Use **J** and **K** to move, **Enter** to open and **Esc** to close. **Open on its own page** gives you a shareable link.

| Action                                          | What runs again                                                          |
| ----------------------------------------------- | ------------------------------------------------------------------------ |
| [Replay delivery](/docs/deliveries#replay)      | One destination. Select it on the attempt.                               |
| **Replay request**                              | Every destination connected now, including those that already succeeded. |
| **Copy as cURL**                                | Running the copied command creates a new request.                        |
| [Edit and send](/docs/deliveries#edit-and-send) | A new test event with your changes.                                      |

Check for completed work before replaying. Routing may have changed since the original request. Keep copied headers and bodies private.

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

A green bar means your app returned 2xx. Select a red bar to see what failed. The countdown shows the next [retry](/docs/deliveries#retries) and whether the app requested a longer wait.

- **Folded time** compresses long waits. Read the label for the actual duration.
- **Timed out ×5** groups similar failures. Select the bar to see individual attempts. Very long histories show the first 10 and last 40 attempts.
- Markers show who replayed or cancelled a delivery and when the URL changed.

On a phone, read the list of attempts and the time between them.

### Choosing what to read

A request opens at the first problem or the latest attempt. A delivery opens at its own latest attempt. Select a stage and choose **Open on its own page** to share a link to that detail.

| Select               | What to check                                                                                                                                             |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Verify**           | The check, time, matching key suffix and failure reason. For a held webhook, [fix the secret and check again](/docs/verifying-signatures#checking-again). |
| **Route**            | Which destinations were connected on arrival, after verification or at replay. Use **See connections** if none matched.                                   |
| **Response**         | URL, duration, response status, headers and start of the body. Cookie values are removed.                                                                 |
| **Delivery headers** | Headers Durablehooks added. Signatures show only which key was used. **Forwarded** links to the original headers.                                         |

A pending delivery can be [cancelled](/docs/deliveries#cancel). Before [replaying](/docs/deliveries#replay), check the current destination and any completed work.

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

**Overview** highlights destinations that are retrying or have exhausted their retries. Open the pending or failed deliveries to see the last response and next attempt. A successful replay clears the failure.

Use **Set up alerts** to notify your team. For a missing source secret or a day of failed signature checks, follow the warning to the source.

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
