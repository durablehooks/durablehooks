---
name: verify-handout
description: The TLA+ model of a delivery's hand-out (formal/handout), and how to keep it true. Use when changing or reviewing how a delivery is claimed, signed, sent, recorded, swept, requeued, retried, replayed, taken by a machine, paused or resumed, or how the sweep's wake-up is asked for; and before the delivery controls in docs/definition.md ("Decided, not yet built") change any of it.
---

# Verify the hand-out

`formal/handout/Handout.tla` models how a pending delivery reaches the one
sender that sends it, and how the environment object keeps a wake-up for
it. TLC checks it under four sets of bounds. Read
`.claude/skills/formal-verification/SKILL.md` first: this skill is that
one's "has a model" case.

Last confirmed at: `d919cf3cc0093dd76f9aa603cbd59d645be9def4`

## What it promises, and the harm when it breaks

| Invariant               | Promise                                                                                                                                                                                                                                        | Harm                                                            |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `NeverTwoSenders`       | No two senders hold a hand-out of one delivery at once: from being handed the job until reporting, within the lease.                                                                                                                           | The tenant's app receives the same webhook twice, concurrently. |
| `NeverBeforeReady`      | No sender sends before the `readyAt` of the delivery as it was handed out.                                                                                                                                                                     | A retry goes out before its wait is over.                       |
| `NeverUnsigned`         | Every job sent was signed for that hand-out.                                                                                                                                                                                                   | An app that verifies our signature refuses the delivery.        |
| `AttemptOnlyFromHolder` | An attempt is recorded only from the sender of the stored claim (or by the sweep giving up).                                                                                                                                                   | A stray or forged `Outcome` settles a delivery nobody sent.     |
| `NeverSentAfterCancel`  | Once a person cancels a delivery, nobody sends it until it is replayed: not the sender whose claim the cancel overtook, nor one handed it after.                                                                                               | The app receives a webhook its owner stopped.                   |
| `LateAttemptIgnored`    | An attempt reported by a sender whose hand-out a cancel overtook (a claim that lapsed while it sent, as a machine's may) neither settles the delivery nor schedules a retry, before or after a replay, until the delivery is handed out again. | A cancelled delivery is sent again, or said delivered, unasked. |
| `EveryPendingHasWakeup` | Unless paused, every pending delivery has a wake-up by its `dueAt` (or within `requeueAfter` of now, if due sooner), counting the alarm and every call in flight that will still ask for one, or a sweep or resume is running.                 | A delivery whose message is lost is never sent.                 |

`TypeOK` also holds `Delivery`'s own `lifecycle` check: a pending
delivery is due, and not before it is ready, and a cancelled one has no
`dueAt` and no claim.

## Run it

```bash
bun run formal                  # every model under formal/
bun run formal formal/handout   # this one
```

Four configurations, each its own TLC run, about 80 seconds in all on a
laptop (`MCHandout.tla` holds what they share):

- `MCHandout.race.cfg`: a dispatcher's delivery, two dispatchers, up to two
  copies of its message, two retries, a replay, the machine's stray
  `Outcome`s; no pause; 3 ticks.
- `MCHandout.paused.cfg`: a dispatcher's delivery, one dispatcher, one
  pause and resume; 3 ticks.
- `MCHandout.machine.cfg`: a machine's delivery, taken, lapsed, offered,
  given up, paused and resumed; 4 ticks.
- `MCHandout.shared.cfg`: one of each kind in one sweep and one alarm, no
  senders; 2 ticks.

In `race`, `paused` and `shared`, each failed attempt's retry is decided
with its destination's `retries` as any of 0, 1 or 3 (routing may change
between attempts; 3 is past the two-wait schedule, so its last wait is
repeated) and a `Retry-After` of none or 2 ticks, longer than the first
wait (`RetryLimits`, `RetryAfterAsks`). `machine` keeps the schedule's
count and no `Retry-After`: a machine's delivery is never retried.

A tick is `requeueAfter` (30 s); `claimLease` is 2 ticks and
`maxWaitForMachine` 3, so the code's order holds (requeueAfter <
claimLease < maxWaitForMachine) though not its ratios. Each behaviour has
at most two attempts a delivery, one replay, one cancel and one pause. Dispatchers are
interchangeable (`SYMMETRY`).

## What each action is in the code

One action is one transaction or one stretch of a call with nothing
awaited; a call that awaits is split where it awaits.

| Action                           | Code                                                                                                                                                                                                      |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Receive`                        | `Requests.receive`'s write, then `Announce`                                                                                                                                                               |
| `Cancel`                         | `Cancels.cancelAll` (`Cancels.ts`), `Delivery.cancel`, `cancelled`; `saveIfUnchanged` with `DeliveryCancelled`                                                                                            |
| `Replay`                         | `Replays.reopen` (`Replays.ts`), `Delivery.replay`, `replayed`, `untold`; `DeliveryRepository.replay`                                                                                                     |
| `AnnounceQueued`, `AnnounceWake` | `Announce.ts`: the queue (or the nudge) awaited, then `wakeup.noLaterThan`                                                                                                                                |
| `ClaimRead`                      | `Dispatch.ts` `dispatch` taking a message; `Deliveries.claim` up to `handOut`'s `signing.headers`                                                                                                         |
| `Take`                           | `RelaySockets.take`; `Deliveries.take` up to `signing.headers` (one try of `takeTries`)                                                                                                                   |
| `ClaimSigned`                    | `handOut` after `signing.headers`: `paused`, `isClaimable`/`isTakeable` at `claimedAt`, `saveIfUnchanged` with `claimed`; `SigningUnavailable` (nothing written, the message retried)                     |
| `Send`                           | `HttpSender` in the dispatcher or `dh listen`                                                                                                                                                             |
| `DispatcherReport`               | `recordAttempt` through `EnvironmentCore`'s `recordAttempt` (`by: "dispatch"`); its answer lost means `message.retry()`                                                                                   |
| `MachineReport`, `StrayOutcome`  | `RelaySockets.outcome` → `Deliveries.recordAttempt` (`by: "listen"`)                                                                                                                                      |
| `RecordAttempt`, `Settle`        | `Deliveries.recordAttempt`'s guards, `settle`'s `repository.recordAttempt` (`afterAttempt`), with the destination's `retries` (`retriesOf`) and the answer's `Retry-After` chosen there; paused, `asleep` |
| `SettleWake`                     | `settle`'s `wakeup.noLaterThan(settled.readyAt)` after `listener.heard`                                                                                                                                   |
| `Abandon`                        | a sender that stops with a job, or a call that fails after its write                                                                                                                                      |
| `SweepFire`                      | `Alarm.fired` clearing the sweep's time (`AlarmTimes.fire`), `Sweep.run` up to the nudge or the queue                                                                                                     |
| `SweepNudged`                    | `Sweep.run` after `listeners.nudge`: `whenDue`, the stores over what was read, `giveUp`                                                                                                                   |
| `SweepEnqueued`, `SweepStored`   | `queueDeliveries` answering; the `requeued` stores over what was read, `wakeForNextDue` or the `requeueAfter` retry                                                                                       |
| `Pause`                          | `Pauses.pause`: the pause, `wakeup.cancel`                                                                                                                                                                |
| `Resume`, `ResumeScheduled`      | `Pauses.resume`: `resumed` for a machine's, the pause ended, the nudge awaited, `sweep.schedule`                                                                                                          |
| `Connect`                        | the listener's socket let in or closed                                                                                                                                                                    |
| `Tick`                           | time passing                                                                                                                                                                                              |

`WaitOf` is `RetrySchedule.forDestination`; `Ask` is `AlarmTimes.ask`
(only ever earlier); `Schedule` is
`wakeForNextDue`; `IsClaimable`, `IsTakeable`, `IsDue`, `Claimed`,
`Requeued`, `Replayed`, `Untold`, `Resumed`, `WaitingForMachine` and
`AfterAttempt` are `Delivery.ts`'s methods of the same names.

## What is left out

The URL and timeout (`retarget` never decides who sends), more than one
delivery a request, the retry jitter, `take`'s three tries, a second
machine and the relay's takeover, usage's and alerts' wake-ups (the alarm
here is the sweep's time alone), and the object evicted or reset mid-call
(`Sweep.schedule` on start puts a lost wake-up back only once something
next calls the object). Two assumptions the code makes too: a sender
sends and reports within its lease, except that a machine may report
late; and senders are told apart by kind (`via`), as `recordAttempt`
tells them, so a late report from one dispatcher while another holds the
claim is outside the model, which the lease rules out. Nor is a report
bound to its hand-out: once a cancelled delivery is replayed and handed
out again, a late report from the hand-out the cancel overtook is taken
as the new one's, and `LateAttemptIgnored` does not see it, since the
model's one machine is then the holder (docs/definition.md, Known gaps,
"A report is not bound to its hand-out").

Retention's pruning is left out, on purpose (decided 2026-12-11). It
deletes only a request none of whose deliveries is pending
(`Pruning.run`, `RequestRepository.prune`), and a claim, a retry's wait,
a machine's hour and a pause all keep a delivery pending, so nothing it
deletes is held, queued for a hand-out or owed a wake-up: every invariant
above reads pending deliveries alone. Its wake-up is a fourth asker of
its own in `AlarmTimes` (`retention`), which never moves the sweep's
time, and the sweep runs on every firing, so it adds nothing to the
alarm here. What a deleted delivery does to a call that arrives late is
`DeliveryNotFound` or nothing: `claimDelivery` finds nothing and the
dispatcher acks; `recordAttempt` is `DeliveryNotFound`, the dispatcher's
message is retried and its claim then finds nothing; a machine's
`Outcome` is answered `Forgotten`; `take` reads pending deliveries only.
Model it if pruning ever deletes a delivery that may be pending (a
cancelled one counts as settled, so `cancelled` does not).

## Seen failing

Each break below was put into a copy of the model and TLC reported the
violation named (2026-12-10, at the commit above):

| Break                                                                                                                                                | Violation                                                                                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claim at read, before signing, and hand out after (`race`)                                                                                           | `NeverTwoSenders`: a second dispatcher claims once the lease lapses while the first still signs                                                                                  |
| The sweep's requeue stored without comparing to what it read (`race`)                                                                                | `NeverTwoSenders`: a claim made while the queue was awaited is overwritten, and the requeued message is claimed again                                                            |
| `isClaimable` without `readyAt <= now` (`race`)                                                                                                      | `NeverBeforeReady`: a duplicate message claims a retry during its wait                                                                                                           |
| `recordAttempt` without the `claimedUntil === null` guard (`machine`)                                                                                | `AttemptOnlyFromHolder`                                                                                                                                                          |
| `recordAttempt` without the `via` guard (`race`)                                                                                                     | `AttemptOnlyFromHolder`: a machine's `Outcome` settles a dispatcher's delivery                                                                                                   |
| A failed signing hands the job out anyway (`race`)                                                                                                   | `NeverUnsigned`                                                                                                                                                                  |
| `Announce` returns with no wake-up asked when the pause is not read                                                                                  | `EveryPendingHasWakeup`, in every configuration, two steps in. The code did this until 2026-12-10; found by review                                                               |
| `settle` asks for no wake-up (`race`, `paused`)                                                                                                      | `EveryPendingHasWakeup`                                                                                                                                                          |
| `Pauses.resume` without `sweep.schedule` (`paused`, `machine`)                                                                                       | `EveryPendingHasWakeup`                                                                                                                                                          |
| `afterAttempt`'s `dueAt` from the schedule while `readyAt` follows `Retry-After` (`race`)                                                            | `TypeOK`: a pending delivery due before it is ready                                                                                                                              |
| `cancel` of a delivery whose claim is live (`race`, `machine`), 2026-12-11                                                                           | `NeverSentAfterCancel`: the holder sends what was cancelled                                                                                                                      |
| The hand-out's `saveIfUnchanged` without comparing `status` and `dueAt` (`race`, `machine`)                                                          | `NeverSentAfterCancel`: a claim read before the cancel is written over it, and sent                                                                                              |
| `cancelled` keeps a lapsed claim (`race`, `machine`)                                                                                                 | `TypeOK`: a cancelled delivery claimed                                                                                                                                           |
| `cancelled` keeps a lapsed claim, and `recordAttempt` hears a cancelled delivery (`machine`; `TypeOK`'s clause and `AttemptOnlyFromHolder` left out) | `LateAttemptIgnored`: a machine's late `Outcome` settles a cancelled delivery. Either guard alone refuses it: the claim cleared by the cancel, and `recordAttempt`'s `isPending` |

## Keeping it true

Follow "Keeping a model true" in the formal-verification skill. Here:

1. `git log 8fa9dd73..HEAD -- contexts/delivery adapters/sqlite/src/DeliveryRepositorySqlite.ts apps/environment/src/EnvironmentLive.ts apps/environment/src/EnvironmentCore.ts apps/environment/src/Alarm.ts apps/environment/src/AlarmTimes.ts apps/environment/src/RelaySockets.ts apps/dispatcher`
   and read each change against the table above.
2. A new await inside a call is a new action boundary; a new write to a
   delivery is an action or part of one; a new guard is a condition.
3. A violation: tell it as numbered steps in the code's words, then replay
   each step against the code. A step the code cannot take is a modelling
   error (fix the model, say what was wrong); otherwise it is a bug, for
   the `bug-fix` skill.
4. Move `Last confirmed at` only after a run that describes the code.

The delivery controls decided on 2026-12-10 (docs/definition.md,
"Decided, not yet built") extend this model as they are built. A
`cancelled` status by hand is built: `Cancel`, a value of `dl[d].status`,
and the ghosts `overtaken` and `stopped` its invariants read; cancelling
when a destination is removed from routing is `Cancel` again, for each of
its deliveries. A destination's pause is a variable beside `paused`,
read where `paused` is read. `Retry-After` and a destination's own
`retries` are built: `AfterAttempt`'s `asked` and `limit`, chosen in
`Settle`.
