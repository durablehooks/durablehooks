---
title: Deliveries
description: What happens to a webhook after it is received, what each delivery status means, and what your app receives.
---

Each received webhook is a request. Durablehooks makes one delivery of it
for each destination its source is connected to, and sends each one to your
app. Each try is an attempt.

## Where to see them

**Deliveries** lists every delivery, newest first, with its request,
destination, status, attempts, your app's response, and how long it took.
Narrow it by **State** (**All**, **Pending**, **Delivered**, **Failed**),
**Destination** and **Created**. It stays up to date while it is open
(**Live**).

A request's own page shows its deliveries, each with its attempts: the
status your app answered with, or that it could not be reached, or that it
did not answer in time.

## Statuses

| Status        | Meaning                                                     |
| ------------- | ----------------------------------------------------------- |
| **Pending**   | Not sent yet, or sent and not yet answered.                 |
| **Delivered** | Your app answered with a `2xx` status.                      |
| **Failed**    | Your app answered with any other status, or did not answer. |

An attempt is recorded as **Responded** (with the status and the start of
the body your app answered with), **Unreachable** (no answer could be had),
or **Timed out** (no answer within the destination's time).

A redirect is not followed. A `3xx` is your app's answer like any other, so
the delivery fails: give the destination the URL that answers itself.

## What your app receives

Each delivery is sent to the destination's URL with the webhook's method,
its headers, and its body exactly as it arrived, so your app can check the
provider's signature. Two headers are added:

| Header                       | Value                                            |
| ---------------------------- | ------------------------------------------------ |
| `x-durablehooks-request-id`  | The request's id, the same for each destination. |
| `x-durablehooks-delivery-id` | The delivery's id.                               |

## Retries

:::Callout{tone="warning" title="Failed deliveries are not retried yet"}
A delivery is attempted once. If that attempt fails, the delivery stays
**Failed**. Retrying, and replaying a request, are not available yet.
:::

A request's **Copy as cURL** gives a command that sends the same request to
your ingest address again, which makes a new request and new deliveries.

A delivery whose attempt was never recorded, because the sending was cut
off, stays **Pending** and is sent again. So your app may now and then
receive one delivery twice: use `x-durablehooks-delivery-id` to recognise a
repeat.

## From the terminal

```bash
dh deliveries list --status failed      # failed deliveries, newest first
dh deliveries get dlv_01...             # one delivery and its attempts
dh tail                                 # each delivery as it settles
```

See [the CLI reference](/docs/cli#watching-and-reading).
