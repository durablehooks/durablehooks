------------------------------- MODULE Handout -------------------------------
(***************************************************************************)
(* A delivery's hand-out: how a pending delivery reaches the one sender   *)
(* that sends it, and how the environment object keeps a wake-up for it.  *)
(*                                                                         *)
(* What it checks, and the harm when each breaks:                          *)
(*                                                                         *)
(*   NeverTwoSenders        two senders send one delivery at once: the     *)
(*                          tenant's app gets it twice, concurrently.      *)
(*   NeverBeforeReady       a retry is sent before its wait is over: the   *)
(*                          schedule a tenant's app is promised is broken. *)
(*   NeverUnsigned          a delivery goes out without our signature, and *)
(*                          an app that verifies refuses it.               *)
(*   AttemptOnlyFromHolder  an attempt is recorded from a sender that does *)
(*                          not hold the claim: a stray or forged report   *)
(*                          settles a delivery nobody sent.                *)
(*   EveryPendingHasWakeup  a pending delivery has no wake-up: if its      *)
(*                          message is lost it is never sent.              *)
(*   NeverSentAfterCancel   a delivery is sent after a person cancelled    *)
(*                          it, and before anyone replayed it: the app    *)
(*                          receives what they stopped.                    *)
(*   LateAttemptIgnored     an attempt reported by a sender whose hand-out *)
(*                          a cancel overtook settles the delivery or     *)
(*                          schedules a retry: a cancelled delivery is    *)
(*                          sent again, or said delivered, unasked.        *)
(*                                                                         *)
(* Each action is one call, transaction or statement of the code, named   *)
(* after it; a call that awaits (WebCrypto, the queue, a nudge, the       *)
(* alerts queue) is split where it awaits, and anything may run between.  *)
(* `.claude/skills/verify-handout/SKILL.md` maps each action to its code. *)
(*                                                                         *)
(* Time is whole ticks of `requeueAfter` (30 seconds), and the constants  *)
(* keep the code's order: requeueAfter < claimLease < maxWaitForMachine.  *)
(* Two assumptions the code makes too: a sender sends and reports within  *)
(* its lease (`claimLease` outlasts `maxTimeoutSeconds`), except that a   *)
(* machine may report late, after reconnecting; and a sender is told      *)
(* apart only by its kind, `via`, as `recordAttempt` tells them.          *)
(*                                                                         *)
(* Left out: the URL a delivery goes to (`retarget` never decides who     *)
(* sends), a request's creation beyond one delivery each, the retry       *)
(* jitter, `take`'s three tries (a lost one is another `Take`), a second  *)
(* machine and the relay's takeover, usage's and alerts' wake-ups (only   *)
(* the sweep's time is the alarm here), and the object being evicted or   *)
(* reset mid-call (`Sweep.schedule` on start puts a lost wake-up back     *)
(* only when something next calls it).                                    *)
(*                                                                         *)
(* To extend: a delivery status is a value of `dl[d].status` and a case   *)
(* in `AfterAttempt` and `IsPending`, as `cancelled` is; a                *)
(* per-destination pause is a variable beside `paused`, read where        *)
(* `paused` is read.                                                       *)
(*                                                                         *)
(* A failed attempt's retry is decided in `settle`, with nothing awaited:  *)
(* how many retries its destination has (`retries`, read from routing     *)
(* then, which may have changed since the last attempt: any of            *)
(* `RetryLimits`) and what the answer's `Retry-After` asked (any of       *)
(* `RetryAfterAsks`, 0 for none), which only lengthens the wait.          *)
(***************************************************************************)
EXTENDS Integers, Sequences, FiniteSets

CONSTANTS
    Deliveries,         \* the deliveries the model may create
    Dispatched,         \* those whose destination is `via: "dispatch"`;
                        \* the rest are `via: "listen"`, a machine's
    Dispatchers,        \* dispatcher Workers, each taking one message
    Machine,            \* the machine running `dh listen`
    RequeueAfter,       \* `requeueAfter`
    ClaimLease,         \* `claimLease`
    MaxRequeueDelay,    \* `maxRequeueDelay`
    MaxWaitForMachine,  \* `maxWaitForMachine`
    RetryWaits,         \* `RetryPolicy.waits`, jitter left out
    RetryLimits,        \* a destination's `retries`, as routing may say
    RetryAfterAsks,     \* what a `Retry-After` may ask, capped; 0: none
    MaxTime,            \* the last tick explored
    MaxMessages,        \* copies of one message the queue holds at most
    MaxAttempts,        \* attempts a delivery may reach
    MaxReplays,         \* replays by hand in one behaviour
    MaxPauses,          \* pauses in one behaviour
    MaxCancels          \* cancels by hand in one behaviour

None == -1          \* a time that is not set (`null`)
Nobody == "nobody"
Nothing == "nothing"
Senders == Dispatchers \cup {Machine}

Via(d) == IF d \in Dispatched THEN "dispatch" ELSE "listen"

Min(a, b) == IF a <= b THEN a ELSE b
Max(a, b) == IF a >= b THEN a ELSE b

VARIABLES
    now,          \* the clock
    paused,       \* `PauseRepository`: the environment is paused
    alarm,        \* the sweep's wake-up (`Alarm.ts`, asker "sweep"), or None
    dl,           \* each delivery's row, as `saveIfUnchanged` compares it
    queue,        \* the dispatch queue: messages per delivery
    listening,    \* a machine's socket is the listener
    pc,           \* where each sender is
    job,          \* the delivery a sender is handing out or holds
    read,         \* the delivery as the sender's hand-out read it
    deadline,     \* when a sender's hand-out lapses (`claimLease`)
    jobReady,     \* the `readyAt` of the delivery as it was handed out
    jobSigned,    \* the job a sender holds was signed
    holder,       \* ghost: the sender of the stored claim, or Nobody
    settleWakes,  \* `settle`'s wake-ups asked for after `listener.heard`
    ann,          \* `Announce`, per delivery: "idle", "queueing", "waiting"
    annDue,       \* the wake-up the announce in flight will ask for
    sw,           \* `Sweep.run`: "idle", "nudging", "queueing", "queued"
    swAt,         \* the sweep's `now`
    swDue,        \* what the sweep found due
    swRead,       \* the deliveries as the sweep read them
    swQueued,     \* whether the queue took the sweep's messages
    rs,           \* `Pauses.resume`: "idle", or "nudging"
    replays,      \* bound: replays asked for so far
    pauses,       \* bound: pauses so far
    sentEarly,    \* ghost: a sender sent before `readyAt`
    sentUnsigned, \* ghost: a sender sent a job that was not signed
    strayAttempt, \* ghost: an attempt was recorded from a non-holder
    overtaken,    \* ghost: per sender, its hand-out may not be sent: a
                  \* cancel overtook its claim, or came before it
    stopped,      \* ghost: per delivery, cancelled and not replayed since
    sentCancelled,\* ghost: a sender sent a delivery a cancel had stopped
    lateSettled,  \* ghost: an overtaken sender's attempt changed a delivery
    cancels       \* bound: cancels asked for so far

senderVars == <<pc, job, read, deadline, jobReady, jobSigned, overtaken>>
annVars == <<ann, annDue>>
sweepVars == <<sw, swAt, swDue, swRead, swQueued>>
ghostVars == <<sentEarly, sentUnsigned, strayAttempt, sentCancelled,
               lateSettled, stopped>>
boundVars == <<replays, pauses, cancels>>
vars == <<now, paused, alarm, dl, queue, listening, senderVars, holder,
          settleWakes, annVars, sweepVars, rs, ghostVars, boundVars>>

(***************************************************************************)
(* A delivery's row: `Delivery.ts`. Only the fields `saveIfUnchanged`     *)
(* compares are kept: status, readyAt, dueAt, claimedUntil, attemptCount, *)
(* retries. Where it goes (url, timeout) never decides who sends it.      *)
(***************************************************************************)
NotCreated == [status |-> "none", readyAt |-> 0, dueAt |-> None,
               claimedUntil |-> None, attempts |-> 0, retries |-> 0]

\* `Delivery.create`
Created(t) == [status |-> "pending", readyAt |-> t, dueAt |-> t + RequeueAfter,
               claimedUntil |-> None, attempts |-> 0, retries |-> 0]

IsPending(r) == r.status = "pending"

\* `isClaimable`
IsClaimable(r, t) ==
    /\ IsPending(r)
    /\ r.readyAt <= t
    /\ (r.claimedUntil = None \/ r.claimedUntil <= t)

\* `isTakeable`
IsTakeable(d, r, t) ==
    /\ Via(d) = "listen"
    /\ IsClaimable(r, t)
    /\ t < r.readyAt + MaxWaitForMachine

\* `isDue`
IsDue(r, t) == IsPending(r) /\ r.dueAt # None /\ r.dueAt <= t

\* `claimed`
Claimed(r, t) ==
    [r EXCEPT !.claimedUntil = t + ClaimLease,
              !.dueAt = IF r.dueAt # None /\ r.dueAt > t + ClaimLease
                        THEN r.dueAt ELSE t + ClaimLease]

\* `nextLookAfter`
NextLookAfter(r, t) ==
    Min(Max(t - r.readyAt, RequeueAfter), MaxRequeueDelay)

\* `requeued`
Requeued(r, t) == [r EXCEPT !.dueAt = t + NextLookAfter(r, t)]

\* `waitingForMachine`
WaitingForMachine(r, u) == [r EXCEPT !.dueAt = u]

\* `replayed`
Replayed(r, t) ==
    [r EXCEPT !.status = "pending", !.readyAt = t, !.retries = 0,
              !.dueAt = t + RequeueAfter, !.claimedUntil = None]

\* `untold`
Untold(r, t) == [r EXCEPT !.dueAt = t]

\* `cancelled`: settled, with nothing left scheduled or claimed. A lapsed
\* claim goes with it (`Delivery`'s `lifecycle`: a settled delivery is not
\* claimed).
Cancelled(r) == [r EXCEPT !.status = "cancelled", !.dueAt = None,
                          !.claimedUntil = None]

\* `Delivery.cancel`: a pending delivery nobody holds now (its claim, if
\* any, has lapsed). One held is `Sending`, one settled is `Settled`.
IsCancellable(r, t) ==
    /\ IsPending(r)
    /\ (r.claimedUntil = None \/ r.claimedUntil <= t)

\* `resumed`
Resumed(r, t) == [r EXCEPT !.readyAt = t, !.dueAt = t + RequeueAfter]

\* `RetrySchedule.forDestination`: the `n`th wait of a destination with
\* `limit` retries, the schedule's last repeated past its end.
WaitOf(n) == IF n <= Len(RetryWaits) THEN RetryWaits[n]
             ELSE RetryWaits[Len(RetryWaits)]

\* `afterAttempt`: a machine's delivery is never retried. `limit` is its
\* destination's retries as routing has them now, `asked` what the answer's
\* `Retry-After` asked (`RetryAfter.lengthened`: never shorter).
AfterAttempt(d, r, ok, t, limit, asked) ==
    LET tried == [r EXCEPT !.attempts = r.attempts + 1, !.claimedUntil = None]
        wait == Max(WaitOf(r.retries + 1), asked)
    IN  IF ~ok /\ Via(d) = "dispatch" /\ r.retries < limit
        THEN [tried EXCEPT !.status = "pending",
                           !.retries = r.retries + 1,
                           !.readyAt = t + wait,
                           !.dueAt = t + wait]
        ELSE [tried EXCEPT !.status = IF ok THEN "delivered" ELSE "failed",
                           !.dueAt = None]

\* `DeliveryRepository.nextDue`
NextDue(f) ==
    LET ts == {f[d].dueAt : d \in {e \in Deliveries : IsPending(f[e])}}
    IN  IF ts = {} THEN None ELSE CHOOSE x \in ts : \A y \in ts : x <= y

\* `Wakeup.noLaterThan` (`AlarmTimes.ask`): only ever moves the alarm earlier.
Ask(t) == IF alarm = None \/ t < alarm THEN t ELSE alarm

\* `Sweep.schedule` (`wakeForNextDue`) over the rows `f`, no earlier than
\* `from`.
Schedule(f, from) ==
    LET nd == NextDue(f) IN IF nd = None THEN alarm ELSE Ask(Max(nd, from))

AddMessage(q, d) == [q EXCEPT ![d] = Min(q[d] + 1, MaxMessages)]

\* A sender done with its job forgets it, as the call that held it ends.
Forget(s) ==
    /\ pc' = [pc EXCEPT ![s] = "idle"]
    /\ job' = [job EXCEPT ![s] = Nothing]
    /\ read' = [read EXCEPT ![s] = NotCreated]
    /\ deadline' = [deadline EXCEPT ![s] = 0]
    /\ jobReady' = [jobReady EXCEPT ![s] = 0]
    /\ jobSigned' = [jobSigned EXCEPT ![s] = FALSE]
    /\ overtaken' = [overtaken EXCEPT ![s] = FALSE]

(***************************************************************************)
(* `settle`: the attempt's transaction. Its wake-up is asked for after    *)
(* `listener.heard`, which awaits the alerts queue, so it is kept in      *)
(* `settleWakes` until `SettleWake`. Paused, it asks for none (`asleep`). *)
(***************************************************************************)
Settle(d, r, ok) ==
    \E limit \in RetryLimits, asked \in RetryAfterAsks :
    LET next == AfterAttempt(d, r, ok, now, limit, asked)
    IN  /\ dl' = [dl EXCEPT ![d] = next]
        /\ holder' = [holder EXCEPT ![d] = Nobody]
        /\ settleWakes' = IF IsPending(next) /\ ~paused
                          THEN settleWakes \cup {next.readyAt}
                          ELSE settleWakes

(***************************************************************************)
(* `Deliveries.recordAttempt`, by `by` ("dispatch" or "listen") from      *)
(* sender `s`. Ignored unless pending, the sender's kind, and claimed     *)
(* since its last attempt (a lapsed claim still counts).                  *)
(***************************************************************************)
RecordAttempt(d, by, s, ok) ==
    LET r == dl[d]
    IN  IF ~IsPending(r) \/ Via(d) # by \/ r.claimedUntil = None
        THEN UNCHANGED <<dl, holder, settleWakes, strayAttempt, lateSettled>>
        ELSE /\ Settle(d, r, ok)
             /\ strayAttempt' = (strayAttempt \/ holder[d] # s)
             /\ lateSettled' = (lateSettled \/ (job[s] = d /\ overtaken[s]))

(***************************************************************************)
(* `Announce`, after a webhook's or a replay's write: paused, it tells    *)
(* nobody; otherwise the queue (a dispatcher's) or the nudge (a           *)
(* machine's) is awaited, then the wake-up asked for. Its read of the     *)
(* pause may fail, paused or not: then it tells no sender, and goes       *)
(* straight to asking for the wake-up, since only a sweep that comes      *)
(* reads the pause again.                                                  *)
(***************************************************************************)
Announce(d, r) ==
    \/ /\ ann' = [ann EXCEPT ![d] = "waiting"]         \* pause not read
       /\ annDue' = [annDue EXCEPT ![d] = r.dueAt]
    \/ IF paused
       THEN UNCHANGED annVars
       ELSE /\ ann' = [ann EXCEPT ![d] = IF Via(d) = "dispatch"
                                         THEN "queueing" ELSE "waiting"]
            /\ annDue' = [annDue EXCEPT ![d] = r.dueAt]

-----------------------------------------------------------------------------

Init ==
    /\ now = 0
    /\ paused = FALSE
    /\ alarm = None
    /\ dl = [d \in Deliveries |-> NotCreated]
    /\ queue = [d \in Deliveries |-> 0]
    /\ listening = FALSE
    /\ pc = [s \in Senders |-> "idle"]
    /\ job = [s \in Senders |-> Nothing]
    /\ read = [s \in Senders |-> NotCreated]
    /\ deadline = [s \in Senders |-> 0]
    /\ jobReady = [s \in Senders |-> 0]
    /\ jobSigned = [s \in Senders |-> FALSE]
    /\ holder = [d \in Deliveries |-> Nobody]
    /\ settleWakes = {}
    /\ ann = [d \in Deliveries |-> "idle"]
    /\ annDue = [d \in Deliveries |-> 0]
    /\ sw = "idle"
    /\ swAt = 0
    /\ swDue = {}
    /\ swRead = [d \in Deliveries |-> NotCreated]
    /\ swQueued = FALSE
    /\ rs = "idle"
    /\ replays = 0
    /\ pauses = 0
    /\ sentEarly = FALSE
    /\ sentUnsigned = FALSE
    /\ strayAttempt = FALSE
    /\ overtaken = [s \in Senders |-> FALSE]
    /\ stopped = [d \in Deliveries |-> FALSE]
    /\ sentCancelled = FALSE
    /\ lateSettled = FALSE
    /\ cancels = 0

Tick ==
    /\ now < MaxTime
    /\ now' = now + 1
    /\ UNCHANGED <<paused, alarm, dl, queue, listening, senderVars, holder,
                   settleWakes, annVars, sweepVars, rs, ghostVars, boundVars>>

(* `Requests.receive`: a webhook stores the delivery, then announces it. *)
Receive(d) ==
    /\ dl[d].status = "none"
    /\ ~paused
    /\ ann[d] = "idle"
    /\ dl' = [dl EXCEPT ![d] = Created(now)]
    /\ Announce(d, Created(now))
    /\ UNCHANGED <<now, paused, alarm, queue, listening, senderVars, holder,
                   settleWakes, sweepVars, rs, ghostVars, boundVars>>

(* `Replays.replay`: read and write with nothing awaited between, then     *)
(* `Announce`. `Sending` (a live claim) is left alone and does nothing.    *)
Replay(d) ==
    LET r == dl[d]
        sending == /\ IsPending(r)
                   /\ r.claimedUntil # None
                   /\ r.claimedUntil > now
        reopened == LET n == Replayed(r, now)
                    IN  IF paused THEN Untold(n, now) ELSE n
    IN  /\ r.status # "none"
        /\ ann[d] = "idle"
        /\ ~sending
        /\ replays < MaxReplays
        /\ replays' = replays + 1
        /\ IF IsClaimable(r, now)
           THEN /\ Announce(d, r)                                \* `Owed`
                /\ UNCHANGED <<dl, holder>>
           ELSE /\ dl' = [dl EXCEPT ![d] = reopened]             \* `Reopened`
                /\ holder' = [holder EXCEPT ![d] = Nobody]
                /\ Announce(d, reopened)
        /\ stopped' = [stopped EXCEPT ![d] = FALSE]
        /\ UNCHANGED <<now, paused, alarm, queue, listening, senderVars,
                       settleWakes, sweepVars, rs, sentEarly, sentUnsigned,
                       strayAttempt, sentCancelled, lateSettled, pauses,
                       cancels>>

(* `Deliveries.cancel`, by hand: read and write with nothing awaited      *)
(* between. A pending delivery nobody holds now is cancelled, a lapsed     *)
(* claim with it; one held (`DeliverySending`) or settled                  *)
(* (`DeliverySettled`) is refused, and nothing changes. Paused or not.     *)
(* It asks for no wake-up: a cancelled delivery is due nothing. A sender   *)
(* whose hand-out of it is still out (its claim lapsed while it sent) is   *)
(* overtaken: whatever it reports now must change nothing.                 *)
Cancel(d) ==
    /\ IsCancellable(dl[d], now)
    /\ cancels < MaxCancels
    /\ cancels' = cancels + 1
    /\ dl' = [dl EXCEPT ![d] = Cancelled(dl[d])]
    /\ holder' = [holder EXCEPT ![d] = Nobody]
    /\ overtaken' = [s \in Senders |->
                       overtaken[s] \/ (job[s] = d /\ holder[d] = s
                                        /\ pc[s] \in {"handed", "sent"})]
    /\ stopped' = [stopped EXCEPT ![d] = TRUE]
    /\ UNCHANGED <<now, paused, alarm, queue, listening, pc, job, read,
                   deadline, jobReady, jobSigned, settleWakes, annVars,
                   sweepVars, rs, sentEarly, sentUnsigned, strayAttempt,
                   sentCancelled, lateSettled, replays, pauses>>

(* `Announce`: the queue's answer comes back (or refuses). *)
AnnounceQueued(d) ==
    /\ ann[d] = "queueing"
    /\ \E ok \in BOOLEAN :
          queue' = IF ok THEN AddMessage(queue, d) ELSE queue
    /\ ann' = [ann EXCEPT ![d] = "waiting"]
    /\ UNCHANGED <<now, paused, alarm, dl, listening, senderVars, holder,
                   settleWakes, annDue, sweepVars, rs, ghostVars, boundVars>>

(* `Announce`: `wakeup.noLaterThan` the earliest `dueAt` it was given. *)
AnnounceWake(d) ==
    /\ ann[d] = "waiting"
    /\ alarm' = Ask(annDue[d])
    /\ ann' = [ann EXCEPT ![d] = "idle"]
    /\ annDue' = [annDue EXCEPT ![d] = 0]
    /\ UNCHANGED <<now, paused, dl, queue, listening, senderVars, holder,
                   settleWakes, sweepVars, rs, ghostVars, boundVars>>

(* `settle`'s `wakeup.noLaterThan(settled.readyAt)`, after `listener.heard`. *)
SettleWake ==
    \E t \in settleWakes :
        /\ settleWakes' = settleWakes \ {t}
        /\ alarm' = Ask(t)
        /\ UNCHANGED <<now, paused, dl, queue, listening, senderVars, holder,
                       annVars, sweepVars, rs, ghostVars, boundVars>>

(***************************************************************************)
(* The dispatcher (`Dispatch.ts`) and `Deliveries.claim`.                 *)
(***************************************************************************)

(* A message off the queue; `claim` reads the delivery, and `handOut`      *)
(* starts signing (`signing.headers`, awaited).                            *)
ClaimRead(p, d) ==
    /\ pc[p] = "idle"
    /\ queue[d] > 0
    /\ queue' = [queue EXCEPT ![d] = queue[d] - 1]
    /\ IF ~paused /\ Via(d) = "dispatch" /\ IsClaimable(dl[d], now)
       THEN /\ pc' = [pc EXCEPT ![p] = "signing"]
            /\ job' = [job EXCEPT ![p] = d]
            /\ read' = [read EXCEPT ![p] = dl[d]]
       ELSE UNCHANGED <<pc, job, read>>                   \* `None`: acked
    /\ UNCHANGED <<now, paused, alarm, dl, listening, deadline, jobReady,
                   jobSigned, overtaken, holder, settleWakes, annVars,
                   sweepVars, rs, ghostVars, boundVars>>

(* `handOut` after signing: the pause read again, the claim checked at     *)
(* `claimedAt`, and written only over the delivery as read                 *)
(* (`saveIfUnchanged`). Signing may fail (`SigningUnavailable`): nothing   *)
(* is written, and a dispatcher's message is tried again.                  *)
ClaimSigned(s) ==
    LET d == job[s]
        r == read[s]
        mayHold == IF Via(d) = "dispatch" THEN IsClaimable(r, now)
                   ELSE IsTakeable(d, r, now)
    IN  /\ pc[s] = "signing"
        /\ \/ /\ ~paused /\ mayHold /\ dl[d] = r            \* claimed
              /\ dl' = [dl EXCEPT ![d] = Claimed(r, now)]
              /\ holder' = [holder EXCEPT ![d] = s]
              /\ pc' = [pc EXCEPT ![s] = "handed"]
              /\ deadline' = [deadline EXCEPT ![s] = now + ClaimLease]
              /\ jobReady' = [jobReady EXCEPT ![s] = r.readyAt]
              /\ jobSigned' = [jobSigned EXCEPT ![s] = TRUE]
              /\ read' = [read EXCEPT ![s] = NotCreated]
              /\ overtaken' = [overtaken EXCEPT ![s] = stopped[d]]
              /\ UNCHANGED <<queue, job>>
           \/ /\ ~(~paused /\ mayHold /\ dl[d] = r)          \* `None`
              /\ Forget(s)
              /\ UNCHANGED <<queue, dl, holder>>
           \/ /\ Forget(s)                                    \* not signed
              /\ queue' = IF s \in Dispatchers THEN AddMessage(queue, d)
                          ELSE queue
              /\ UNCHANGED <<dl, holder>>
        /\ UNCHANGED <<now, paused, alarm, listening, settleWakes, annVars,
                       sweepVars, rs, ghostVars, boundVars>>

(* A sender sends its job: `HttpSender`. A sender sends within its lease   *)
(* (`claimLease` outlasts `maxTimeoutSeconds`); past it, it has stopped.   *)
Send(s) ==
    /\ pc[s] = "handed"
    /\ now < deadline[s]
    /\ pc' = [pc EXCEPT ![s] = "sent"]
    /\ sentEarly' = (sentEarly \/ now < jobReady[s])
    /\ sentUnsigned' = (sentUnsigned \/ ~jobSigned[s])
    /\ sentCancelled' = (sentCancelled \/ overtaken[s])
    /\ UNCHANGED <<now, paused, alarm, dl, queue, listening, job, read,
                   deadline, jobReady, jobSigned, overtaken, holder,
                   settleWakes, annVars, sweepVars, rs, strayAttempt,
                   lateSettled, stopped, boundVars>>

(* The dispatcher's `recordAttempt`, within its lease. Its answer may be   *)
(* lost after the write, and then the message is tried again.              *)
DispatcherReport(p) ==
    /\ pc[p] = "sent"
    /\ now < deadline[p]
    /\ \E ok \in BOOLEAN : RecordAttempt(job[p], "dispatch", p, ok)
    /\ \E lost \in BOOLEAN :
          queue' = IF lost THEN AddMessage(queue, job[p]) ELSE queue
    /\ Forget(p)
    /\ UNCHANGED <<now, paused, alarm, listening, annVars, sweepVars, rs,
                   sentEarly, sentUnsigned, sentCancelled, stopped, boundVars>>

(* A sender stops with a job (a crash, a call that failed): its claim      *)
(* lapses. A dispatcher's message may be tried again.                      *)
Abandon(s) ==
    /\ pc[s] \in {"handed", "sent"}
    /\ \E retried \in BOOLEAN :
          queue' = IF retried /\ s \in Dispatchers
                   THEN AddMessage(queue, job[s]) ELSE queue
    /\ Forget(s)
    /\ UNCHANGED <<now, paused, alarm, dl, listening, holder, settleWakes,
                   annVars, sweepVars, rs, ghostVars, boundVars>>

(***************************************************************************)
(* The machine (`RelaySockets.ts`): `Take`, `Outcome`, its socket.        *)
(***************************************************************************)

\* A machine connects or goes; only where it has deliveries to send.
Connect ==
    /\ Deliveries \ Dispatched # {}
    /\ listening' = ~listening
    /\ UNCHANGED <<now, paused, alarm, dl, queue, senderVars, holder,
                   settleWakes, annVars, sweepVars, rs, ghostVars, boundVars>>

(* `Deliveries.take`: the oldest takeable delivery, then signing. One try  *)
(* of `takeTries`: a lost one is a `Take` again.                           *)
Take(d) ==
    /\ pc[Machine] = "idle"
    /\ listening
    /\ ~paused
    /\ IsTakeable(d, dl[d], now)
    /\ pc' = [pc EXCEPT ![Machine] = "signing"]
    /\ job' = [job EXCEPT ![Machine] = d]
    /\ read' = [read EXCEPT ![Machine] = dl[d]]
    /\ UNCHANGED <<now, paused, alarm, dl, queue, listening, deadline,
                   jobReady, jobSigned, overtaken, holder, settleWakes,
                   annVars, sweepVars, rs, ghostVars, boundVars>>

(* `Outcome` for its job, honoured from any listener socket, late too. *)
MachineReport ==
    /\ pc[Machine] = "sent"
    /\ listening
    /\ \E ok \in BOOLEAN : RecordAttempt(job[Machine], "listen", Machine, ok)
    /\ Forget(Machine)
    /\ UNCHANGED <<now, paused, alarm, queue, listening, annVars, sweepVars,
                   rs, sentEarly, sentUnsigned, sentCancelled, stopped, boundVars>>

(* An `Outcome` for any delivery at any time, over a socket that is or     *)
(* was the listener: what a machine's client sends is its own choice.      *)
StrayOutcome(d) ==
    /\ \E ok \in BOOLEAN : RecordAttempt(d, "listen", Machine, ok)
    /\ UNCHANGED <<now, paused, alarm, queue, listening, senderVars,
                   annVars, sweepVars, rs, sentEarly, sentUnsigned,
                   sentCancelled, stopped, boundVars>>

(***************************************************************************)
(* The alarm and `Sweep.run` (`Alarm.fired`, `Sweep.ts`).                 *)
(***************************************************************************)

(* The sweep ends: what it read goes with it. *)
SweepEnds ==
    /\ sw' = "idle"
    /\ swAt' = 0
    /\ swDue' = {}
    /\ swRead' = [d \in Deliveries |-> NotCreated]
    /\ swQueued' = FALSE

(* The deliveries the sweep reads and finds due: what it does to a         *)
(* dispatcher's, it does only once the queue has taken their messages.     *)
ToRequeue == {d \in swDue : Via(d) = "dispatch"}

(* `wakeForNextDue(now)`, over the rows `f`, with the sweep's own `now`. *)
WakeForNextDue(f, at) == Schedule(f, at)

(* The alarm fires (`Alarm.fired`): the sweep's time is cleared and        *)
(* `Sweep.run` reads what is due. Paused, it cancels its wake-up and ends. *)
(* It awaits the nudge only if a machine's delivery is due, and the queue  *)
(* only if a dispatcher's is: with neither it ends here.                   *)
SweepFire ==
    LET due == {d \in Deliveries : IsDue(dl[d], now)}
        mine == {d \in due : Via(d) = "listen"}
        theirs == {d \in due : Via(d) = "dispatch"}
    IN  /\ sw = "idle"
        /\ alarm # None
        /\ now >= alarm
        /\ IF paused
           THEN /\ alarm' = None
                /\ UNCHANGED sweepVars
           ELSE IF due = {}
           THEN /\ alarm' = LET nd == NextDue(dl)
                            IN  IF nd = None THEN None ELSE Max(nd, now)
                /\ UNCHANGED sweepVars
           ELSE /\ alarm' = None
                /\ sw' = IF mine # {} THEN "nudging" ELSE "queueing"
                /\ swAt' = now
                /\ swDue' = due
                /\ swRead' = [d \in Deliveries |->
                                IF d \in due THEN dl[d] ELSE NotCreated]
                /\ UNCHANGED swQueued
        /\ UNCHANGED <<now, paused, dl, queue, listening, senderVars, holder,
                       settleWakes, annVars, rs, ghostVars, boundVars>>

(* After `listeners.nudge`: a machine's deliveries are left to wait or     *)
(* offered, stored only over what was read, and those past their wait are *)
(* read again and given up (`settle`, failed). Then the queue, if any      *)
(* dispatcher's is due, or the alerts queue a give-up awaits; with neither *)
(* the sweep asks for its wake-up and ends.                                *)
SweepNudged ==
    LET heard == listening
        ends(d) == swRead[d].readyAt + MaxWaitForMachine
        mine == {d \in swDue : Via(d) = "listen"}
        later(d) == IF heard
                    THEN Min(swAt + NextLookAfter(swRead[d], swAt), ends(d))
                    ELSE ends(d)
        givesUp(d) == /\ IsDue(dl[d], swAt)
                      /\ dl[d].readyAt + MaxWaitForMachine <= swAt
        next == [d \in Deliveries |->
                   IF d \notin mine THEN dl[d]
                   ELSE IF ends(d) <= swAt
                   THEN IF givesUp(d) THEN AfterAttempt(d, dl[d], FALSE, now, 0, 0)
                        ELSE dl[d]
                   ELSE IF dl[d] = swRead[d]
                   THEN WaitingForMachine(swRead[d], later(d))
                   ELSE dl[d]]
        gaveUp == {d \in mine : ends(d) <= swAt /\ givesUp(d)}
    IN  /\ sw = "nudging"
        /\ dl' = next
        /\ holder' = [d \in Deliveries |->
                        IF d \in gaveUp THEN Nobody ELSE holder[d]]
        /\ IF ToRequeue = {} /\ gaveUp = {}
           THEN /\ alarm' = WakeForNextDue(next, swAt)
                /\ SweepEnds
           ELSE /\ sw' = "queueing"
                /\ UNCHANGED <<alarm, swAt, swDue, swRead, swQueued>>
        /\ UNCHANGED <<now, paused, queue, listening, senderVars, settleWakes,
                       annVars, rs, ghostVars, boundVars>>

(* The queue takes the sweep's messages, or refuses them. *)
SweepEnqueued ==
    /\ sw = "queueing"
    /\ \E ok \in BOOLEAN :
          /\ ok \/ ToRequeue # {}
          /\ swQueued' = ok
          /\ queue' = IF ok
                       THEN [d \in Deliveries |->
                               IF d \in ToRequeue
                               THEN Min(queue[d] + 1, MaxMessages)
                               ELSE queue[d]]
                       ELSE queue
    /\ sw' = "queued"
    /\ UNCHANGED <<now, paused, alarm, dl, listening, senderVars, holder,
                   settleWakes, annVars, swAt, swDue, swRead, rs, ghostVars,
                   boundVars>>

(* Queued: each stored as requeued only over what was read, then the       *)
(* wake-up for the next due. Refused: woken again after `requeueAfter`.    *)
SweepStored ==
    LET next == [d \in Deliveries |->
                   IF d \in ToRequeue /\ dl[d] = swRead[d]
                   THEN Requeued(swRead[d], swAt)
                   ELSE dl[d]]
    IN  /\ sw = "queued"
        /\ IF swQueued
           THEN /\ dl' = next
                /\ alarm' = WakeForNextDue(next, swAt)
           ELSE /\ alarm' = Ask(swAt + RequeueAfter)
                /\ UNCHANGED dl
        /\ SweepEnds
        /\ UNCHANGED <<now, paused, queue, listening, senderVars, holder,
                       settleWakes, annVars, rs, ghostVars, boundVars>>

(***************************************************************************)
(* `Pauses.pause` and `Pauses.resume`.                                    *)
(***************************************************************************)

Pause ==
    /\ ~paused
    /\ pauses < MaxPauses
    /\ pauses' = pauses + 1
    /\ paused' = TRUE
    /\ alarm' = None
    /\ UNCHANGED <<now, dl, queue, listening, senderVars, holder, settleWakes,
                   annVars, sweepVars, rs, ghostVars, replays, cancels>>

(* A machine's deliveries no one holds are ready again from now, the pause *)
(* ends, and if a machine is owed one it is nudged (awaited) before the    *)
(* sweep is scheduled.                                                     *)
Resume ==
    LET owed == {d \in Deliveries :
                   Via(d) = "listen" /\ IsClaimable(dl[d], now)}
        next == [d \in Deliveries |->
                   IF d \in owed THEN Resumed(dl[d], now) ELSE dl[d]]
        nudges == \E d \in Deliveries : IsTakeable(d, next[d], now)
    IN  /\ paused
        /\ rs = "idle"
        /\ dl' = next
        /\ paused' = FALSE
        /\ IF nudges
           THEN /\ rs' = "nudging"
                /\ UNCHANGED alarm
           ELSE /\ alarm' = Schedule(next, now)
                /\ UNCHANGED rs
        /\ UNCHANGED <<now, queue, listening, senderVars, holder, settleWakes,
                       annVars, sweepVars, ghostVars, boundVars>>

(* After the nudge: `sweep.schedule`, which asks for nothing if paused. *)
ResumeScheduled ==
    /\ rs = "nudging"
    /\ rs' = "idle"
    /\ alarm' = IF paused THEN alarm ELSE Schedule(dl, now)
    /\ UNCHANGED <<now, paused, dl, queue, listening, senderVars, holder,
                   settleWakes, annVars, sweepVars, ghostVars, boundVars>>

-----------------------------------------------------------------------------

Next ==
    \/ Tick
    \/ \E d \in Deliveries : Receive(d) \/ Replay(d) \/ Cancel(d)
                             \/ AnnounceQueued(d) \/ AnnounceWake(d)
    \/ SettleWake
    \/ \E p \in Dispatchers, d \in Deliveries : ClaimRead(p, d)
    \/ \E s \in Senders : ClaimSigned(s) \/ Send(s) \/ Abandon(s)
    \/ \E p \in Dispatchers : DispatcherReport(p)
    \/ Connect
    \/ \E d \in Deliveries : Take(d) \/ StrayOutcome(d)
    \/ MachineReport
    \/ SweepFire \/ SweepNudged \/ SweepEnqueued \/ SweepStored
    \/ Pause \/ Resume \/ ResumeScheduled

Spec == Init /\ [][Next]_vars

\* Bounds the attempts: each replay reopens a delivery for one more.
Bounded == \A d \in Deliveries : dl[d].attempts <= MaxAttempts

-----------------------------------------------------------------------------
(* The promises. *)

\* A sender holds a delivery from its hand-out until it has reported, or
\* its lease has run out: past it, it sends nothing (`Send`).
Holds(s, d) ==
    /\ job[s] = d
    /\ pc[s] \in {"handed", "sent"}
    /\ now < deadline[s]

NeverTwoSenders ==
    \A d \in Deliveries : Cardinality({s \in Senders : Holds(s, d)}) <= 1

NeverBeforeReady == ~sentEarly

NeverUnsigned == ~sentUnsigned

AttemptOnlyFromHolder == ~strayAttempt

\* Once a person cancels a delivery, nobody sends it until it is replayed:
\* not the sender whose claim the cancel overtook, nor one handed it
\* after. (A machine that reported its job and sends it anyway does so on
\* its own: the stored claim was no longer its.)
NeverSentAfterCancel == ~sentCancelled

\* An attempt reported by a sender whose hand-out a cancel overtook (its
\* claim lapsed while it sent, as a machine's may) neither settles the
\* delivery nor schedules a retry, before a replay or after one, for as
\* long as nobody has been handed the delivery again. Once someone has,
\* this says nothing: a report names its delivery and not its hand-out
\* (docs/definition.md, Known gaps), so a machine's late one is taken as
\* the new holder's, and the model, with its one machine, counts it as
\* the holder's own (`StrayOutcome`).
LateAttemptIgnored == ~lateSettled

\* What will set the alarm: the alarm itself, and every call in flight that
\* will still ask for a time.
Asked ==
    (IF alarm = None THEN {} ELSE {alarm})
    \cup settleWakes
    \cup {annDue[d] : d \in {e \in Deliveries : ann[e] # "idle"}}

\* Unless paused, every pending delivery has a wake-up asked for by its
\* `dueAt`, or within `requeueAfter` of now if it is due sooner than that
\* (a sweep the queue refused asks again that long after it ran); or a
\* sweep or a resume is running, which asks for the next due as it ends.
EveryPendingHasWakeup ==
    \/ paused
    \/ sw # "idle"
    \/ rs # "idle"
    \/ \A d \in Deliveries :
          IsPending(dl[d]) =>
             \E t \in Asked : t <= Max(dl[d].dueAt, now + RequeueAfter)

TypeOK ==
    /\ now \in 0..MaxTime
    /\ paused \in BOOLEAN
    /\ pc \in [Senders -> {"idle", "signing", "handed", "sent"}]
    /\ \A d \in Deliveries :
          dl[d].status \in {"none", "pending", "delivered", "failed",
                             "cancelled"}
    \* A cancelled one has nothing left scheduled or claimed.
    /\ \A d \in Deliveries :
          dl[d].status = "cancelled" =>
             dl[d].dueAt = None /\ dl[d].claimedUntil = None
    \* `Delivery`'s own `lifecycle` check: a pending one is due, not before
    \* it is ready.
    /\ \A d \in Deliveries :
          IsPending(dl[d]) =>
             dl[d].dueAt # None /\ dl[d].dueAt >= dl[d].readyAt
=============================================================================
