---
title: dh requests
description: Watching and reading with the Durablehooks CLI.
---

```bash
dh tail                                 # each request, delivery and issue, until Ctrl-C
dh tail --json                          # one event per line, for a script

dh requests list                        # newest first, 50 at a time
dh requests list --source stripe --since 24h
dh requests list --source stripe --origin sender --verification verified --limit 1
dh requests list --origin test          # generated test events only
dh requests list --deliveries failed    # or pending, or none
dh requests list --verification failed  # or verified, or none (not checked)
dh requests list --field data.object.amount  # a field of each JSON body, up to three
dh requests list --search 'type:invoice.paid acme'  # every term must match
dh requests get req_01...               # its check step by step, headers and body
dh requests deliveries req_01...        # its deliveries and their attempts

dh deliveries list --status failed      # or pending, delivered, cancelled
dh deliveries list --destination app
dh deliveries get dlv_01...

dh activity --window 24h                # counts over 1h, 24h or 7d, held webhooks among them
```

`dh tail` follows the environment live, from the moment it starts: what
arrived before is what `dh requests list` is for. It prints a line for each
request as it arrives (ending `verified`, or `held:` and why, for a source
that verifies), for each held webhook checked again, for each attempt that failed and will be retried,
with the time of the next one, and when each delivery settles, whoever sent
it, `dh listen` included, or is cancelled, and as each issue opens and is resolved. If its connection drops, it connects again and
carries on where it left off; if it was away too long to catch up, it says
so. When more happens than it can print as it happens, it says it is
running behind, and skips ahead if it falls too far. It ends on Ctrl-C with exit code 0. An environment can be followed
by up to 32 at once; one more stops at the start, saying so.

`dh tail --json` prints one JSON object per line, named by its `_tag`:
`Received` (the request, as `request`), `CheckedAgain`, `Retrying`,
`Settled`, `IssueOpened`, `IssueResolved` and `DeliveryCancelled`. Skip a
`_tag` you do not know: a newer `dh` may add one. `Retrying` (an attempt
failed and another is scheduled) and `Settled` (an attempt delivered it,
or it failed for good) carry the delivery as that attempt left it, as
`delivery`:

| Field            | What it is                                                      |
| ---------------- | --------------------------------------------------------------- |
| `id`             | The delivery (`dlv_...`)                                        |
| `requestId`      | Its request (`req_...`)                                         |
| `destination`    | The destination's name                                          |
| `url`            | Where this attempt was sent                                     |
| `status`         | `pending` for `Retrying`; `delivered` or `failed` for `Settled` |
| `responseStatus` | The HTTP status the attempt got, or `null` if none came back    |
| `attemptCount`   | This attempt's number: 1 for the first                          |
| `nextAttemptAt`  | When the next attempt is, for `Retrying`; otherwise `null`      |
| `at`             | When the attempt was recorded                                   |

Read anything else about a delivery with `dh deliveries get <id> --json`.

A request that says what it is about has its event type after its content
type (`invoice.paid`, `push`: see
[Inspecting requests](/docs/inspecting#event-type)), in `dh requests list`
and `dh tail` alike. `--field` adds the value at a path
into each JSON body to the end of its line, as `data.object.amount=1200`
or `data.object.currency=usd` (text without its quotes, an object or a
list as JSON, `null` for null), or `data.object.amount=-` where the body
has nothing there; repeat it for up to three. A value is shown up to 200
characters, then cut with `…`. `--json` gives each value as JSON text
(`"usd"`), and `null` where the body has nothing there; a value that was
cut is no longer JSON, so check for the `…` before parsing one.

`--search` lists only the requests whose body and headers match every
term of a search, in the same words as the dashboard's (see
[Searching bodies and headers](/docs/inspecting#searching-bodies-and-headers)):
`path:value` for a field of the JSON body, `header.name:value` for a
header, and words or `"quoted text"` anywhere. Quote the whole search for
your shell. A search it cannot read is refused before anything is asked,
naming the term. A call searches the newest 2,000 requests at most; when
it stops before the oldest, it ends with how many it searched and the
`--before` that goes on from there, even when nothing matched. With
`--json` the page is the API's, with `searched` (`rows`, and `until`,
`null` once the oldest was reached).

Use `--limit` to list up to 100 items. For an unfiltered list, pass the last
ID shown to `--before`. For a search, use the cursor printed after
`More: --before`, even when the page has no matches.
`--since` takes `90m`, `24h`, `7d` and the like.
`dh requests ls` and `dh deliveries ls` are the same as `list`.
