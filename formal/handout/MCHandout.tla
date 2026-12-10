------------------------------ MODULE MCHandout ------------------------------
(* The bounds `Handout` is checked under, one `MCHandout.<bounds>.cfg` each: *)
(* a dispatcher's delivery raced by two dispatchers, a machine's delivery,  *)
(* and one of each sharing the alarm, the sweep and a pause. Time is in      *)
(* ticks of `requeueAfter` (30 s), keeping the code's order: requeueAfter   *)
(* (1) < claimLease (2) < maxWaitForMachine (3; an hour in the code).        *)
(* Dispatchers are model values, interchangeable (`SYMMETRY`).               *)
EXTENDS Handout, TLC

OneDispatched == {"d1"}
OneForMachine == {"d2"}
Both == {"d1", "d2"}
OneRetry == <<1>>
TwoRetries == <<1, 2>>
\* A destination's `retries`: none, fewer than the schedule, the schedule's,
\* and more (its last wait added). Routing may say any of them at any
\* attempt.
SomeRetryLimits == {0, 1, 3}
DefaultRetryLimit == {2}
\* A `Retry-After` absent (0), and one asking for longer than the first
\* wait (2 ticks).
SomeRetryAfterAsks == {0, 2}
NoRetryAfter == {0}
DispatcherSymmetry == Permutations(Dispatchers)
==============================================================================
