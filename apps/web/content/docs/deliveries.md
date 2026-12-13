---
title: Deliveries
description: What happens to a webhook after it is received, what each delivery status means, cancelling one, and what your app receives.
---

Each received webhook is a request. Durablehooks makes one delivery of it
for each destination its source is connected to, and sends each one to your
app. Each try is an attempt.

## Where to see them

**Deliveries** lists every delivery, newest first, with its status,
destination, request, your app's last response, and how many attempts it
took.
Narrow it with the filters above the list: **State** (**All**, **Failed**,
**Pending**, **Delivered**, **Cancelled**; the choices say how many are failed and pending
now), **Destination** and **Created**. Each is a chip: click it to pick,
and its **×** sets it back to all. It stays up to date while it is open
(**Live**).

Click a delivery to open its request beside the list, on that delivery's
own latest attempt, as on [Webhooks](/docs/inspecting#a-request) (**J**,
**K**, **Enter** and **Esc** work the same). A request draws its deliveries on its timeline, a lane
each, with every attempt: the status your app answered with, or that it
could not be reached, or that it did not answer in time, and how long it
waited before each retry. A delivery that is being retried counts down to
its next attempt. Choose an attempt to read your app's response and what
Durablehooks added: see [The timeline](/docs/inspecting#the-timeline).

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

A replay sends a delivery again when you ask. It is another attempt of the
same delivery, whatever became of it: one that failed, one that was
delivered, or one waiting for a retry, which is sent now. If the attempt
fails, the retries start again.

- **One delivery:** on a request, beside the list or on its own page,
  choose one of its attempts on the timeline, and **Replay delivery** on
  the attempt. A failed delivery goes out immediately if its
  address is unchanged. If the address changed or the delivery already
  succeeded, review the destination name and its current origin or
  `dh listen` before confirming. Choose **Cancel** to send nothing.
  The latest attempt stays visible until you choose another.
- **A whole request:** **Replay request** at the top of a request. Each of
  its current destinations gets the request, including any destination
  its source has been connected to since it arrived. So a webhook that came
  before its connection existed can still be delivered. Durablehooks asks
  first, listing each destination it would go to now, how it is reached
  (an address's origin, or `dh listen`), and what happens there: a
  handler that already succeeded runs again, a failed delivery is tried
  again, or a destination gets it for the first time. The button names
  whom it replays to. If routing sends the request nowhere, there is
  nothing to confirm. If `invoice.paid` reached **api-prod** and failed at
  **billing**, use **Replay delivery** on billing's attempt to send it to
  billing alone.
- **Every failed delivery:** **Replay N failed** on **Deliveries** replays
  the failed deliveries the **Destination** and **Created** filters name,
  after it asks how many and where. The result counts deliveries skipped
  because verification now blocks them or their destination changed
  transport or was removed.

A replay is signed afresh, as every attempt is. A webhook held because it
failed its source's signature check has no deliveries and cannot be
replayed, since a replay would deliver it round the check: once the
source's secret is right, it is
[checked again](/docs/verifying-signatures#checking-again) instead.

Use `dh deliveries replay dlv_01... --dry-run` to preview a delivery.
The preview sends nothing. A later CLI replay uses routing as it stands
when you run it. If the destination was removed or switched between
direct delivery and `dh listen`, Durablehooks refuses to replay the
delivery to its old address. Restore the destination or send a new test
event. A scheduled retry moves forward only if it is still due later.

### When something changed since you looked

What you confirm is what is sent. If routing changes after the question
opens (a destination added, removed or given a new URL, even under the
same name), or a delivery it lists changes (another tab or `dh` replays
it, or a retry runs), the replay is refused and nothing is sent. The
page says so. Press **Replay request** again to see where it goes now.
**Replay delivery** works the same way: a delivery you see as failed
that was replayed elsewhere meanwhile is not sent twice.

This covers the moment you confirm. The replay goes to the destination's
address when it is sent, so routing changed after that applies to it, as
it does to any delivery.

### After a source starts verifying

Once a source [enforces](/docs/verifying-signatures) signature checks, a
request it stored without a check, or one that failed a check in report
mode, is not replayed: by request, by delivery or among **Replay N
failed**, which leaves those failed and says how many. Nothing about the
request changes: it stays unchecked, with its deliveries as they were.
Send a [test event](#edit-and-send) instead. A request that passed its
check is replayed as before, even after the secret is rolled. Sources
that do not verify are replayed as before.

A cancelled delivery is replayed the same way, and is pending again.

A request's **Copy as cURL** does something else: its command sends the
same request to your ingest address, which makes a new request and new
deliveries.

### Edit and send

A replay always sends the body as it arrived. To send it changed (a
field set otherwise, an event your app has not seen yet), use **Edit and
send** at the top of a request. It opens the request's body and the
headers your app reads, to edit as text, and **Send test event** sends
them from the same source as a new test event:

- It is a new request, not a replay, marked **Test**, and each of its
  deliveries carries `x-durablehooks-test: true`.
- If the source verifies, Durablehooks signs it with the source's own
  secret, as the provider signs, so the dialog leaves the signature
  headers out. Our own headers, and those that only described the
  connection it arrived on, are left out too.
- It goes where the source is connected now, as `POST` to the source,
  with no query.

Once sent, the new request opens. A body that is not text, or is larger
than 256 KB, cannot be edited there: replay it instead.

## Cancel

Cancel a delivery you no longer want sent, such as one retrying against
an app you know is down for the day. A cancelled delivery is never
attempted again, counts as neither delivered nor failed, and opens no
[issue](/docs/issues). Replay it to send it after all.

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
