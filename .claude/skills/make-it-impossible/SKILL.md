---
name: make-it-impossible
description: Turn a rule written in prose into a check that fails the build. Use before adding an entry to AGENTS.md (including area guides), a "never"/"must"/"do not" comment, or a second review comment that says the same thing; after fixing a bug a past commit already fixed once; and when reviewing comments in a diff.
metadata:
  internal: "true"
---

# Make it impossible

A rule that lives only in AGENTS.md or a comment holds while someone reads it.
A check holds every time. When a mistake can happen twice here, the fix is a
change that stops it happening, and the prose it replaces goes.

## The ladder

Try each rung in order and stop at the first that holds. Say which rung you
took and why the ones above it did not fit.

1. **Architecture.** Move the code so the mistake has nowhere to go: one
   module owns the dangerous call (as `Alarm.ts` owns `setAlarm`, and
   `EnvironmentClient.make` the jurisdiction lookup), a port that cannot be
   misused, a boundary the dependency rules already guard.
2. **Types.** Make the wrong thing fail `bun check`: a brand, a
   `Schema.Redacted`, a union with no illegal member, a function that takes
   the proof it needs (as the operator use cases take an `Operator`).
3. **A lint whose message names the fix.** `bunfig.toml`'s `[lint]` takes a
   rule (`import/no-restricted-paths` zones, each with its `message`), and
   `apps/web/lint/plugin.js` holds the repo's own rules. The message says
   what to write instead, not only what is wrong: a reader who has never
   seen AGENTS.md must be able to fix it from the error alone.
4. **A test.** Last, because a test guards the cases someone thought of.
   Prefer one that walks the whole codebase or a whole registry (as
   `Presets.test.ts` walks every preset and `Migrations.test.ts` every
   query plan) over one that checks a single instance.

When the lesson needs judgment and nothing above can hold it, keep it in
AGENTS.md, make it shorter, and add the failure it prevents.

## Prove the check catches the real mistake

A check you have never seen fail proves nothing. Before you trust it:

1. Find the commit that fixed the mistake (`git log -S`, `git log --grep`,
   the PR's review threads with `gh`).
2. Put the mistake back on a scratch branch or in the working tree: revert
   the fix, or write the bad line again.
3. Run the check and see it fail, with a message that names the fix.
   Paste that output in the PR.
4. Drop the scratch change and see the check pass.

## Then delete the prose

Check existing lint, types and tests first. If one already covers the past
mistake, prove it and remove duplicate instructions from the area guide or
[runtime notes](../../../docs/pitfalls.md). Once the check holds, remove or shorten the
AGENTS.md entry or comment it replaces, in the same PR. Keep a one-line
pointer only where a reader needs to know why the check exists.

## Comments in a diff

Every module starts with a comment saying what it is for and why (AGENTS.md,
"Files and names"): those stay. Inside a module:

- A comment that restates the code goes.
- A comment that says why, where the code cannot (a decision a reader could
  not guess), stays.
- A comment that states a rule of our own code (`never call X before Y`) is
  a candidate for the ladder above: encode it, then delete it. If it
  cannot be encoded, it stays.
- A comment about a rule outside our code (workerd, D1, Better Auth, a
  provider's protocol) stays when it is true today. If you cannot check
  whether it is, leave it and say so.
- A lint or type suppression that hides a correctness or safety rule is a
  bug: fix the code, not the suppression.

Adapted from poteto's pstack (MIT, see `../PSTACK-LICENSE`).
