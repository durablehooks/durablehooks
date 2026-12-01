---
title: Issues
description: How Durablehooks groups a destination's failed attempts into issues, and how an issue is acknowledged and resolved.
---

When attempts to one of your destinations fail, Durablehooks groups them
into an issue, so a destination that answers every attempt with a `503`
is one thing to look at, not a thousand failed attempts.

## What an issue is

An issue is a destination's failures of one kind, for as long as they
last. Its kind is how the attempts failed:

| Kind                                  | Meaning                                                                                             |
| ------------------------------------- | --------------------------------------------------------------------------------------------------- |
| A status, **503 Service Unavailable** | Your app answered with that status (anything but a `2xx`).                                          |
| **Timed out**                         | Your app did not answer within the destination's time.                                              |
| **Could not connect**                 | No answer could be had: the connection failed, or nothing took a delivery sent through `dh listen`. |

A destination has at most one open issue of each kind. The first failed
attempt opens it, and each failed attempt of its kind after that counts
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
**Esc** work as on [Requests](/docs/inspecting#a-request)). It says how
the issue stands and what resolves it, your app's last answer, how many
attempts failed and deliveries were affected, and when it was first and
last seen. **View deliveries** opens the destination's deliveries, and
**Open the last failing request** opens the request whose attempt failed
last, with its timeline.

On the **Overview**, a destination that is failing leads the page; its
banner has **Open issue** when the destination has an open issue.

## Acknowledging and resolving

- **Acknowledge** says someone is looking at it. The issue stays in the
  list, keeps counting, and resolves on its own once the destination
  answers again.
- **Resolve** closes it now, for good, whether or not the destination
  answers again. If it fails again, a new issue opens.

Neither changes a delivery: to send failed deliveries again, replay them
from [Deliveries](/docs/deliveries#replay).

## From the terminal

```bash
dh issues list                    # every issue, newest first
dh issues list --state live       # open and acknowledged; or open, acknowledged, resolved
dh issues get iss_01...           # one issue: its last failure, and how it stands
dh issues ack iss_01...           # acknowledge it
dh issues resolve iss_01...       # resolve it by hand
dh tail                           # prints each issue as it opens and is resolved
```

See [the CLI reference](/docs/cli#issues).
