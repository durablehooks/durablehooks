---
name: writing-tests
description: How to judge a test in this repo: keep tests that check what a caller can see, rewrite those pinned to internals, and never drop one that guards security or privacy. Use when writing, changing, deleting or reviewing tests at any layer (unit, integration, end-to-end, dashboard scenes and stories).
---

# Writing tests

A test is a claim about what users of the code can see through its
interface: what it returns, the error it fails with, state they can read
back, and what reaches the outside (a request sent, a mail written, a
queue message, a row another reader reads). Private helpers, call order and
intermediate data are not.

## Two imagined edits

Judge each test against both:

- **Break the behaviour**: a wrong value, an effect skipped or doubled. If
  the test still passes, it proves nothing. The usual causes are a loose
  assertion, an expected value computed by the code under test, and an
  assertion on data the test built itself.
- **Change the internals** and keep every result the same. If the test
  fails, it is pinned to the implementation.

Keep a test that catches the first and survives the second. Rewrite or
delete the rest.

## How

- Drive the code through its public interface with a concrete input, and
  write the expected value from the requirement, not from the code.
- Pair "this never happens" with a case where it would.
- Assert the error's tag a caller branches on, not its message, unless the
  message is what a person reads (a lint's, an API's 400).
- A new test is seen failing once: break the code it guards, run it, put the
  code back.
- Use cases run against real SQLite (`adapters/sqlite/test`), never fakes;
  this repo's layers and their commands are in AGENTS.md, "Tests".

## Never delete

A test that guards security, privacy or a promise to a tenant stays, even
when it looks pinned: who may reach what (`Access`), what an operator is
never shown, `no-store`, a secret kept `Redacted` and never logged, a
held webhook not delivered, a refused destination, the limits on signing in,
what may reach analytics or a notice. Rewrite it to check behaviour, never
drop it.

Adapted from poteto's pstack (MIT, see `../PSTACK-LICENSE`).
