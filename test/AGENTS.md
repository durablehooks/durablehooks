# Test layers

Read [the verification map](../docs/verification.md) for file selection and [integration settings](../docs/pitfalls.md#integration-settings) before changing a stack. See [journey conventions](../e2e/AGENTS.md) for end-to-end behaviour.

### Tests

- Use `it.effect` from `@durablehooks/testing/it` for anything effectful. It
  provides a `TestClock`; move time with `TestClock.adjust`.
- Use cases are tested in `adapters/sqlite/test` against real SQLite in
  memory, not against fakes: it is the same repository code the environment
  object runs.
- Pure domain rules are tested beside the context.
- No integration or end-to-end test waits on the clock, not even for a
  second. A timing rule (a retry's wait, a lease, a window, an expiry) is
  a unit test that moves a `TestClock`; a test against a stack proves only
  the wiring, and waits for the event that shows a thing happened:
  `Stack.eventually` on a read, a watcher's next row, a mail written,
  Acme's long poll, a process's next line. A wait meant to show that
  something did not happen passes whether or not it would have: wait for
  a marker that must come after it instead. Two checks hold this, each
  with its exceptions named and the reason beside each, and each reporting
  an exception that no longer matches, so the lists only shrink: the
  `tests/no-waiting` lint (`test/lint/plugin.js`, its scope and allow list
  in `bunfig.toml`) refuses `Effect.sleep`, `Effect.delay`, `Bun.sleep`,
  `setTimeout`, `setInterval` and `timers/promises` in `test/integration`,
  `test/support`, `e2e/journeys` and `e2e/support`; and every integration
  test has three seconds, deploys left out (`test/integration/Budget.ts`,
  checked by `preload.ts`), which catches the wait the lint cannot see: a
  setting left at its real value, a slow poll.
- `test/integration/*.test.ts` runs the stack with `@alchemy.run/test/Bun`
  in local mode, in lanes. Every file is in one lane of
  `test/integration/Lanes.ts` (`run.ts` refuses one that is not), and a
  lane's files share one stack, deployed with the lane's settings over
  `Lanes.defaults`. A file writes nothing to `process.env` (the
  `tests/no-env-writes` lint refuses it): what its stack needs is its lane's settings, and a file whose
  stack must differ gets a lane of its own. The files of a lane share the
  stack's data, so give each test its own `EnvironmentId` and each file
  its own people (`Lanes.person(file, who)`), and name the addresses a
  file counts on to `Stack.make` (`operators`, `signUp`), which fails if
  its lane does not have them.
