---
name: formal-verification
description: Model-check the parts of Durablehooks where steps interleave, with TLA+ and TLC. Covers deliveries being claimed, signed, swept, retried, replayed, taken by a machine and paused; the object's one alarm and its three askers; a held request checked twice at once; issues and the alert rate rule; usage reports and settling; Acme's verdicts. Use when changing or reviewing that code, after a bug in it, or when asked to model-check, prove an invariant or find a race.
---

# Formal verification

A test checks the orders someone thought to write. A model checker tries
every order of steps in a small model, so it finds the interleaving nobody
wrote a test for. In this repo the costly bugs are of that kind: calls to an
environment object interleave while WebCrypto or the queue is waited on,
claims expire, the sweep and a dispatcher race for one delivery, a retry
lands after a replay.

## Has this code a model?

Models live in `formal/<area>/`, and each has a skill of its own,
`.claude/skills/verify-<area>/SKILL.md`, that names the code it covers and
the commit where it was last confirmed to describe it.

- **A model covers the code you are changing:** follow its verify skill.
  Run the check before your change and after it, and bring the model in
  line ("Keeping a model true", below).
- **No model covers it, and the change touches one of the areas below:**
  say so in your reply, and offer to make one. Do not make one unasked in
  the middle of other work: it is its own PR.
- **Asked to make one:** "Making a model", below.

## Where a model pays

Each is a promise the code makes, where a break harms a tenant and tests
rarely reach the order that breaks it:

- **A delivery's hand-out.** Sign, then claim only over the delivery as
  read (`saveIfUnchanged`); a 90-second claim; the sweep's requeue only
  over what it read; `readyAt` and `dueAt`; a machine's `Take`; replays;
  pause and resume. Promises: a delivery is never handed to two senders at
  once, never sent before `readyAt`, never sent unsigned, every pending
  delivery has a wake-up, an attempt is recorded only by the sender that
  holds the claim. Code: `contexts/delivery`, `DeliveryRepositorySqlite.ts`,
  `EnvironmentLive.ts`, `apps/dispatcher`.
- **The one alarm.** The sweep, usage and alerts each ask for a time
  (`Alarm.ts`, `AlarmTimes.ts`); the alarm is always the earliest; a pause
  takes back only the sweep's, a purge all. Promise: no asker's wake-up is
  ever lost.
- **A held request checked again twice at once** gives one set of
  deliveries (`Rechecks`).
- **Issues and alerts.** A resolved issue is never opened again; one
  opening per destination per 15 minutes, the rest told when the window
  ends if still live (`IssueStep.ts`, `RateRule.ts`).
- **Usage.** Reports sent again until settled, recorded in any order, the
  newest version of an hour wins (`Metering`, `Ledger`). Promise: the
  ledger converges to the object's counts.
- **Acme.** A verdict saved only over the revision it read; `wrong` is for
  good.

## Making a model

1. **Choose the promise from the code.** One sentence for the property and
   one for the harm when it breaks. Start from a past bug in the area if
   there is one (`git log` on the covered files).
2. **Model only what the promise needs.** Every action points to code a
   reviewer can open, and what is one transaction or one statement in the
   code is one action in the model, no more and no less. A call to the
   object that awaits (WebCrypto, the queue, the alarm) is two actions,
   with anything able to run between them. Use the repo's names.
3. **Write it** in `formal/<area>/<Name>.tla` with `<Name>.cfg`, small
   bounds (two deliveries, two senders, a few ticks), and the properties as
   invariants.
4. **One command runs it.** The first model adds `bun run formal`, which
   runs TLC from a pinned `tla2tools.jar` kept in `~/.cache/durablehooks/`
   (as `repos/` is), on every model under `formal/`, and fails on any
   violation. The first model also adds it to `.github/workflows/ci.yml`
   beside the Checks job. A run takes seconds, or the bounds are too big.
5. **See it fail.** Put a past bug back in the model, or break it the way
   the property guards against (claim before sign, requeue without
   comparing, drop a `readyAt` check). TLC must report a violation. Then
   take the break out. A model never seen failing is a draft.
6. **A violation on the current code is a finding,** not a reason to
   weaken the model. Replay the trace against the real code step by step.
   If a step cannot happen in the code, the model is wrong: fix it and say
   what was wrong. If every step can, it is a bug: report it, and fix it
   only if asked, through the `bug-fix` skill.
7. **Write the verify skill**, `.claude/skills/verify-<area>/SKILL.md`, for
   an agent who reads it cold mid-change: the property and the harm in
   plain words, the files and functions covered, the command, the bounds
   and what is left out, how to tell a real bug from a modelling error, and
   `Last confirmed at: <commit>`. Follow it once yourself, on a scratch
   change that breaks the property in the real code, before you hand off.

## Keeping a model true

A model that passes while describing code that no longer exists looks like
a proof and is not. When the covered code has changed since the verify
skill's commit:

1. Run the check as it is.
2. Read every change to the covered code since that commit, moved and
   renamed code included, and any new code that writes the same state. Each
   change either does not touch what the model describes, changes the
   code's shape (the model must change), changes the promise on purpose
   (cite the evidence: tests, the commit, docs), or may break it.
3. Update the model from the code, before rerunning: never shape it by what
   makes it pass. Keep the bounds unless the change makes them wrong.
4. Rerun. A pass: break the new code's guard and see it caught. A failure:
   replay it as in step 6 above.
5. Move `Last confirmed at` forward only for a check that now describes the
   code. Put the model's update in its own commit, apart from any product
   fix.

## Saying a result

Tell a counterexample as numbered steps in the code's words (the
dispatcher claims d1; WebCrypto is awaited; the sweep requeues d1...),
never as TLA+ state dumps. Say what was checked, under which bounds and
assumptions, and what is not covered: a pass covers the model, not the
system.

Adapted from poteto's pstack (MIT, see `../PSTACK-LICENSE`).
