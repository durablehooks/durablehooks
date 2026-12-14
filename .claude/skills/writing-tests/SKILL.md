---
name: writing-tests
description: >-
  How to judge a test in this repo: keep tests that check what a caller can see, rewrite those pinned to internals, and never drop one that guards security or privacy. Use when writing, changing, deleting or reviewing tests at any layer (unit, integration, end-to-end, dashboard scenes and stories).
metadata:
  internal: "true"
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
  this repo's layers and their commands are in [the test guide](../../../test/AGENTS.md).
- Use [the environment harness](../../../apps/environment/AGENTS.md) for object decisions. Its calls are serial. Put races across awaits in the SQLite adapter tests. Use [the verification map](../../../docs/verification.md) for real Worker boundaries and register new integration files in their lane.

## Time, and which layer

The owner's rule: no integration or end-to-end test waits on wall-clock
time, not even a second.

- A timing rule (a retry's wait, a lease, a window, an expiry, a limit
  per minute) is a unit test that moves a `TestClock`, where an hour costs
  nothing.
- A test against a stack proves wiring, and waits for the event that
  shows a thing happened: a read that comes true (`Stack.eventually`), a
  watcher's row, a mail written, Acme's long poll, a process's next line.
  To show that something did not happen, wait for a marker that must come
  after it; a sleep would pass whether or not it happened.
- Two checks hold it: the `tests/no-waiting` lint, and three seconds per
  integration test (`test/integration/Budget.ts`). An exception to either
  is named with the reason nothing else can replace it; one no longer
  needed is reported. Never add one to get a test through: find the wait.
- Journeys are few and deliberate. Each is a promise a person would
  notice broken, followed as they would meet it; what a lower layer can
  prove (a screen's states, a refusal's words, a flag's mistakes) is
  proven there. A journey goes only once its promise is proven below at
  the same strength, each security or privacy assertion mirrored
  assertion for assertion, and the file's comment says where.

## Never delete

A test that guards security, privacy or a promise to a tenant stays, even
when it looks pinned: who may reach what (`Access`), what an operator is
never shown, `no-store`, a secret kept `Redacted` and never logged, a
held webhook not delivered, a refused destination, the limits on signing in,
what may reach analytics or a notice. Rewrite it to check behaviour, never
drop it.

Adapted from poteto's pstack (MIT, see `../PSTACK-LICENSE`).
