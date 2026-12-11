---
title: Issues
description: How Durablehooks groups a destination's failed attempts into issues, how an issue is acknowledged and resolved, and who is alerted when one opens.
---

When attempts to one of your destinations fail, Durablehooks groups them
into an issue, so a destination that answers every attempt with a `503`
is one thing to look at, not a thousand failed attempts.

## What an issue is

An issue is a destination's failures of one kind, for as long as they
last. Its kind is how the attempts failed:

| Kind                                  | Meaning                                                                                                                                               |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| A status, **503 Service Unavailable** | Your app answered with that status (anything but a `2xx`).                                                                                            |
| **Timed out**                         | Your app did not answer within the destination's time.                                                                                                |
| **Could not connect**                 | No answer could be had: the connection failed, the address is one Durablehooks does not send to, or nothing took a delivery sent through `dh listen`. |

A destination has at most one issue of each kind that is not resolved
(open or acknowledged). The first failed attempt opens it, and each failed attempt of its kind after that counts
in it: how many attempts failed, and how many deliveries they were of
(each delivery once, however often it is retried).

An issue is:

- **Open** from its first failed attempt.
- **Acknowledged** once someone says they have seen it. It still counts
  the failures, and still resolves on its own.
- **Resolved** when an attempt to its destination succeeds (every open
  and acknowledged issue of that destination resolves at once), or when
  someone resolves it by hand.

A resolved issue is never opened again: the next failure of its kind
opens a new issue. While an environment is suspended nothing is sent, and
no issue is opened.

## Where to see them

**Issues** in the sidebar says how many are open or acknowledged now. It
lists them newest first: each issue's state, destination, kind, how many
attempts and deliveries it counted, and when it was first and last seen.
**State** above the list narrows it: **Open and acknowledged** (what it
shows at first), **Open**, **Acknowledged**, **Resolved** or **All**. It
stays up to date while it is open (**Live**).

Click an issue to open it beside the list (**J**, **K**, **Enter** and
**Esc** work as on [Requests](/docs/inspecting#a-request)). Its state is
a badge (**Open**, **Acknowledged**, **Resolved**); beside one not yet resolved, ⓘ
says what resolves it. Below are your app's last answer and when it came
(click it to open the request whose attempt failed last, with its
timeline), how many attempts failed and deliveries were affected, when
it was first seen, and who acknowledged it or what resolved it. **View
deliveries** opens the destination's deliveries.

On the **Overview**, a destination that is failing leads the page; its
banner has **Open issue** when the destination has an open or
acknowledged issue.

## Acknowledging and resolving

- **Acknowledge** says someone is looking at it. The issue stays in the
  list, keeps counting, and resolves on its own once the destination
  answers again.
- **Resolve** closes it now, for good, whether or not the destination
  answers again. If it fails again, a new issue opens.

Neither changes a delivery: to send failed deliveries again, replay them
from [Deliveries](/docs/deliveries#replay).

## Alerts

Durablehooks can tell you when an issue opens and when it is resolved, so
you hear of a failing destination without watching the dashboard. Set it
up in the environment's **Settings**, under **Alerts**:

- **Email members**: every member of the workspace is mailed (only at an address
  they have confirmed). Offered where your service sends mail.
- **Webhook**: an address alerts are posted to as JSON, in the shape a
  Slack incoming webhook takes
  (`{"text": ..., "blocks": [...]}`), so a Slack webhook's address works as
  it is; any endpoint that takes a JSON `POST` can read it too. The
  address is a secret (whoever has a Slack webhook's address can post to
  its channel): once set it is never shown again, only its host and last
  four characters. **Replace** sets another, **Remove** stops posting.

An alert says which environment and destination, how the attempts failed
(**503 Service Unavailable**, **Timed out**, **Could not connect**), how
many attempts failed and deliveries were affected, when it started, and
links to the issue. It never carries a webhook's body or headers, or your
destination's address.

When you are alerted:

- **When an issue opens.** At most one such alert per destination every
  15 minutes: an issue that opens sooner is held, and once the 15 minutes
  are up, if it is not yet resolved, one alert tells every issue of that
  destination that was held. One resolved while it was held is never
  alerted.
- **When an issue you were alerted of is resolved**, on its own or by
  hand. Acknowledging one sends nothing.

**Send a test alert** sends one to everyone who is told now, the way an
alert is sent. The Issues screen and the Overview's banner say whether
alerts are on for the environment: **Set up alerts** when they are not,
**Alerts on** when they are, each leading to the settings, with who is
told on hover.

## From the terminal

```bash
dh issues list                    # every issue, newest first
dh issues list --state live       # open and acknowledged; or open, acknowledged, resolved
dh issues get iss_01...           # one issue: its last failure, and how it stands
dh issues ack iss_01...           # acknowledge it
dh issues resolve iss_01...       # resolve it by hand
dh tail                           # prints each issue as it opens and is resolved
dh alerts get                     # who is alerted
dh alerts set --mail on           # mail the workspace's members
printf %s "$SLACK_WEBHOOK_URL" | dh alerts set --webhook-url   # post alerts to a webhook
dh alerts test                    # send a test alert
```

See [the CLI reference](/docs/cli#issues), and [its alerts](/docs/cli#alerts).
