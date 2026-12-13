---
title: Deliveries
description: Find a failed attempt, check the response and replay a delivery.
---

Open **Receive → Incoming events** or **Send → Outgoing events**. Choose **Deliveries** and filter by **State**, **Destination** or **Created**. Each row represents one webhook going to one destination.

## Where to see them

Select a row to see the latest attempt. The [timeline](/docs/inspecting#the-timeline) shows responses, timeouts and the next retry. Open an attempt for the response details.

For a failed delivery, [check the URL and replay](/docs/deliveries#replay) only after confirming it’s safe to repeat the action.

## Statuses

| Status        | Meaning                                                    |
| ------------- | ---------------------------------------------------------- |
| **Pending**   | Not sent yet, being sent, or waiting for its next attempt. |
| **Delivered** | Your app answered an attempt with a `2xx` status.          |
| **Failed**    | Every attempt failed, and no more will be made.            |
| **Cancelled** | You cancelled it before it was delivered.                  |

A pending delivery with attempts behind it is shown as **Retrying**.

An attempt is shown as the status your app answered with (with the start
of the body it sent), **Timed out** (no answer within the destination's
time), **Could not connect** (no answer could be had), or **Not sent** (the
URL is one Durablehooks does not send to, such as a private address; it
says why).

A redirect is not followed. A `3xx` is your app's answer like any other, so
the attempt fails, and is retried as any failed attempt is: give the
destination the URL that answers itself.

## What your app receives

Each delivery is sent to the destination's URL with the webhook's method,
its headers, and its body exactly as it arrived, so your app can check the
provider's signature. Three headers are added:

| Header                       | Value                                            |
| ---------------------------- | ------------------------------------------------ |
| `x-durablehooks-request-id`  | The request's id, the same for each destination. |
| `x-durablehooks-delivery-id` | The delivery's id, the same for each attempt.    |
| `x-durablehooks-attempt`     | Which attempt this is: `1` for the first.        |

Every delivery is also signed by Durablehooks, with a secret of its
destination's own (`webhook-id`, `webhook-timestamp`, `webhook-signature`),
unless its sender sent `webhook-*` headers of its own that are not a whole
Standard Webhooks set, which go as sent; and it says whether its webhook was verified (`x-durablehooks-verified`), so
your app can tell it came from here: see
[Signed deliveries](/docs/signed-deliveries). A sender's own
`x-durablehooks-*` headers are not passed on, nor are those that describe
the connection the webhook arrived on: `host`, `content-length`,
`accept-encoding`, the hop-by-hop headers (`connection`,
`transfer-encoding` and the like), `cf-*`, `x-forwarded-*` and
`x-real-ip`.

## Retries

An attempt fails when your app answers with anything but a `2xx` status,
does not answer in time, or cannot be reached. A failed attempt is tried
again, with a longer wait each time:

| Retry | Waits about |
| ----- | ----------- |
| 1     | 30 seconds  |
| 2     | 2 minutes   |
| 3     | 10 minutes  |
| 4     | 30 minutes  |
| 5     | 1 hour      |
| 6     | 2 hours     |
| 7     | 4 hours     |
| 8     | 8 hours     |
| 9     | 8 hours     |

That is ten attempts in just under a day. If the last one fails, the
delivery is **Failed**. Each wait is a little longer than the table says,
by up to a tenth, so deliveries that failed together do not all return at
once.

A destination can have its own number of retries, from 0 to 20
(up to 9 on [Free](/docs/plans-and-usage)), with
`retries` in [the config file](/docs/config-file#destinations): fewer
stops the table early, more adds a retry 8 hours after the last, and 0
never retries. A delivery follows the number its destination has when an
attempt fails, so a change reaches the deliveries still being retried.

When your app answers with anything but a `2xx` and a `Retry-After`
header, in seconds or as a date, the next retry waits that long if it is
longer than the table's wait, up to 24 hours. It never makes a wait
shorter, and it is still one of the retries: a delivery with none left is
**Failed**. On the request's timeline the wait says
**as Retry-After asked**. Only the first 50 headers of an answer, and
8 KB of them, are read: a `Retry-After` past that is not.

Each attempt is sent to the destination's URL as it is at that moment. If
the URL was wrong, correct it in your routing: the deliveries still waiting
go to the new one.

:::Callout{tone="note" title="Deliveries sent by dh listen are not retried"}
A delivery to a destination with `via: "listen"` is attempted once. Replay
it when your app is ready.
:::

:::Callout{tone="warning" title="A provider's signature can be too old for a late retry"}
Some libraries refuse a provider's signature older than a few minutes:
Stripe's allow five by default. For a webhook that was
[verified](/docs/verifying-signatures) as Stripe, Standard Webhooks, Svix,
or an HMAC of your own with a `timestamp`, while its source still verifies
that way, the provider's signature is made again at every attempt, so a
retry or a replay passes. Any other webhook, one that failed in report
mode or arrived before its source verified included, carries the
signature as the provider sent it at every attempt: if your app checks
its age, allow for the retries you want it to accept, or check
[ours](/docs/signed-deliveries#checking-it-in-your-app) instead, which is
made at every attempt.
:::

Your app may now and then receive the same attempt twice, when the sending
was cut off before its answer was recorded. Use
`x-durablehooks-delivery-id` to recognise a delivery it has already
handled: it is always ours, one for each request and destination.
`webhook-id` is the same id when Durablehooks signs alone, but where the
sender signs with Standard Webhooks itself it is the sender's own id, kept
as sent (and so the same at every destination), and where the sender's
`webhook-*` are not a whole set it is whatever the sender put there.

## Replay

If an invoice reached your API but failed at billing, open the billing attempt and choose **Replay delivery**. Check whether the handler already acted. A replay runs it again.

| Action              | What gets sent                                                                                                  |
| ------------------- | --------------------------------------------------------------------------------------------------------------- |
| **Replay delivery** | One more attempt, even for a delivered or cancelled item. A pending retry runs now.                             |
| **Replay request**  | The original body to all current destinations, including new ones and those that succeeded.                     |
| **Replay N failed** | Failed deliveries matching **Destination** and **Created**. Review the count and environment before confirming. |

The delivery uses the current URL, or its last URL if the destination was removed or switched to or from `dh listen`. Re-adding a subscriber with the same name creates a separate endpoint. An older delivery still goes to its last recorded URL with its original signing key. Signatures are refreshed. A failure restarts the retry schedule where retries apply.

For **Held** webhooks, [fix verification and check again](/docs/verifying-signatures#checking-again). Running **Copy as cURL** creates a new request.

### Edit and send

Choose **Edit and send** to change text up to 256 KB. **Send test event** creates a new POST to the same source without a query string. It reaches the current destinations and can trigger real actions.

The new request shows **Test** and carries `x-durablehooks-test: true`. Durablehooks omits connection and signature headers from the editor and signs again for verified sources. Replay the original for binary or larger bodies.

## Cancel

Cancel a delivery you no longer want sent, such as one retrying against
an app you know is down for the day. Cancellation stops automatic attempts. The delivery
counts as neither delivered nor failed and opens no [issue](/docs/issues).
You can still replay it manually.

On a request, choose an attempt of a pending delivery on the timeline, and
**Cancel delivery** on the attempt; for one not attempted yet, it is on the
**Route** stage beside its destination. Durablehooks asks first.

Only a pending delivery can be cancelled. One being sent at that moment is
refused: try again once its attempt ends. One already delivered, failed or
cancelled is refused too. Its lane on the timeline says **Cancelled**, and
who cancelled it.

## From the terminal

```bash
dh deliveries list --status failed      # failed deliveries, newest first
dh deliveries get dlv_01...             # one delivery and its attempts
dh tail                                 # each failed attempt, and each delivery as it settles
dh deliveries replay dlv_01...          # send one again
dh deliveries replay --failed           # send every failed one again
dh deliveries cancel dlv_01...          # stop a pending one
dh requests replay req_01...            # send a request to where its source goes now
dh requests verify req_01...            # check a held webhook again, and deliver it if it passes
```

See [the CLI reference](/docs/cli#watching-and-reading).
