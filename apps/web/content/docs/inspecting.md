---
title: Inspecting requests
description: The Requests list and its filters, a request beside the list and on its own page, finding a request by id, and the Overview's numbers.
---

Every webhook an environment receives is kept as a request, exactly as it
arrived.

## The Requests list

**Requests** lists every webhook the environment received, newest first,
with its source, path, size and when it arrived, and how its deliveries
went. It stays up to date while it is open: **Live** means a new webhook
shows the moment it arrives, without a reload. If the dashboard cannot keep
its connection to the environment, it says **Refreshing every 5s** instead,
and reads the list again every five seconds until it can. Narrow it with
the filters above the list, one chip each: click a chip to pick from its
choices. A chip that narrows the list is filled in and has a **×**, which
sets it back to the first choice in the table below (**Any time**, for
**Received**).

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

## A request

Click a request to open it beside the list, so you can read it and stay
where you were. It shows when it was received, its source and size, its
headers, and its body (JSON laid out, text as text, and other bytes noted
by their size). Under **Deliveries** is each delivery with its attempts.

The open request is part of the list's address too, so a link opens the
list with it beside it, and the browser's back button closes it. With the
keyboard, **J** and **K** move to the next and previous request (and the
one beside the list with them), **Enter** opens it, and **Esc** closes it.
In a narrow window the request takes the whole width, with a close button
at its top.

**Open on its own page** (the arrow at the top of the panel) opens the
request on a page of its own, with the same parts laid out wider, at an
address you can share.

For a webhook whose source verifies, a **Verification** card says whether
it passed, step by step, and for one that failed, why and what to do: see
[Verifying signatures](/docs/verifying-signatures#reading-why-one-failed).

**Replay** at the top sends the request's deliveries again, and **Replay**
beside a delivery sends that one: see [Deliveries](/docs/deliveries#replay).
A held webhook has no **Replay**: **Check again** on its **Verification**
card checks it again, and delivers it if it passes.

**Copy as cURL** copies a `curl` command that sends the same request to your
ingest address again, as a new request: a way to send it once more while you
work on your app.

## Finding a request by id

The field across the top of every screen, **Find a request by
identifier**, opens a request from its id (`req_…`) or from one of its
deliveries' ids (`dlv_…`), such as one your app logged from
`x-durablehooks-delivery-id`.

## The Overview

**Overview** leads with what needs you. A destination that is failing (its
deliveries are being retried and its last attempt did not succeed) has a
banner, **billing is failing**, that says what it last answered (such as
`503 Service Unavailable`, a timeout, or that it could not connect), how
many deliveries are waiting to be tried again and when the next attempt
is, with **View 12 deliveries**. Deliveries that ran out of retries have a
banner of their own, with **View 3 failed**. A source that verifies with
no secret, or from which everything failed verification in the last day,
has one too, which leads to its screen.

Then it counts what the environment received and delivered over the last
hour, 24 hours or 7 days (**1h**, **24h**, **7d**):

- **Requests received**, against the window before.
- **Delivered**: the share delivered of every delivery in the window and
  every one still pending, such as `18 of 30 · 12 retrying`, so it never
  says everything was delivered while some wait.
- **Failed**, across how many destinations, and how many are retrying.
- **Median response**: how quickly your app answered, with the 95th
  percentile.

Where a source verifies, **Held** counts the webhooks held in the window,
and how many are held now, waiting to be checked again, however long ago
they arrived.

Below are a chart of deliveries over the window and two tables.
**Destinations** says how each stands: **Failing**, **Failed** (deliveries
ran out of retries in the window), **Retrying** (deliveries wait, and it
answers again), **Healthy**, or **No deliveries**; what it last answered
and when it is next tried; and how many were delivered, such as `0 of 12`.
**Sources** says what each sent, how it stands with verification (**Not
verified** with **Set up**, **Verified**, **Held** and how many, **No
secret**, or **Not in routing** for a source routing does not name), and
how many of its deliveries were delivered.

## From the terminal

```bash
dh requests list --deliveries failed --since 24h
dh requests list --verification failed  # or verified, or none
dh requests get req_01...
dh activity --window 24h
```

See [the CLI reference](/docs/cli#watching-and-reading).
