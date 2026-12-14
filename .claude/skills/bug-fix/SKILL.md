---
name: bug-fix
description: How to fix a bug, a failing test, a CI failure or a flake in this repo. Reproduce it first, find the first place the system went wrong, fix it there and everywhere it repeats, and show the regression failing before the fix. Use whenever something is broken, including a CI job that failed or a test that passes on retry.
metadata:
  internal: "true"
---

# Fix a bug

Every line that ships traces to evidence. A guard that "might help" is a
guess, and does not ship. When evidence refutes a guess, take back what it
motivated.

## Steps

1. **Reproduce it.** On the layer where it happens: a unit test, the one
   integration file, or the one journey (AGENTS.md, "Verifying a change").
   For CI, start with the failed job's log in the host's CI tools. A
   failed integration job uploads each lane's whole output, and a failed
   end-to-end job every process's log. A test that passes on retry is a
   bug, not bad luck, and is never rerun to green: find what differs
   between the runs (ordering, the clock, another file of the lane, a
   port, a two-core runner's load beside the other lanes). If it will not
   happen on demand, tighten the conditions or add logging until it does.
   A test fixed by waiting longer is not fixed: wait for the event instead
   (`writing-tests`, "Time, and which layer").
2. **Find the root cause.** The first place the system did something it
   should not, or failed to handle a state it should. Guards, retries,
   swallowed errors, clamped values and `orElse` are the usual ways to hide
   one. Ask whether the state that triggered it is legitimate:
   - Legitimate: handle it where the code broke.
   - Never meant to exist: a check where it surfaced hides the bug. Find
     what made the state.
3. **Fix the pattern, not the instance.** Search for every place with the
   same fault and fix those too.
4. **Show the regression first.** Run the smallest faithful reproducer
   before the fix and keep the relevant failure output. Use the existing
   failing test when it already proves the fault. The regression and fix
   can land together.
5. **Verify on the same layer** the bug appeared on. Unit tests passing is
   not the bug gone when it was seen in an integration file or a journey.
6. **Ask whether it can happen again.** If the mistake could be made again
   by the next person, use the `make-it-impossible` skill.

## After two failed fixes

Two fixes that failed the same check shared a premise. Before a third:
write the premise down in one sentence, find an observation that would come
out differently if it were false, and make it. Look at how the failures are
spread (which test, which runner, which order), not only how bad they are.

## If it took a long dig

When the deciding fact took a long time to find, propose the cheap,
always-on signal that would have shown it at once: a span attribute, a log
line at the right level, an error that names the state.

## Reply

What was broken, the root cause, the fix, and how you verified it, with the
failing and then passing output.

Adapted from poteto's pstack (MIT, see `../PSTACK-LICENSE`).
