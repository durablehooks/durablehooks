# End-to-end tests

Read [the harness guide](README.md) and [process isolation rules](../docs/pitfalls.md#deployment-and-local-processes). Run a single journey with `bun run test:e2e e2e/journeys/local/receive.test.ts`, substituting the file that covers the change. For harness changes run `bun run test:harness` and one journey. Wait for events as described in [the test guide](../test/AGENTS.md).

- `e2e/` tests what a person sees, and nothing else. A journey uses
  `journey(...)` in a Bun `*.test.ts` file or e2e.com’s runner in a `*.e2e.ts`
  file. Both live in `e2e/journeys/local/` (sign-in off) or
  `e2e/journeys/hosted/` (sign-in on); journeys run concurrently and against
  long-lived instances, so each uses its own environment, receivers and
  `dh` config directory; it gets Acme and both stacks from the
  run's world, and writes its expectations from the documentation, with its
  own small schemas. Journeys are few and deliberate: each is a promise a
  person would notice broken, followed as they would meet it, and what a
  lower layer can prove (a screen's every state, a refusal's words, a
  flag's mistakes) is proven there; the file's comment says where. A
  journey goes only once its promise is proven below at the same
  strength, a security or privacy assertion mirrored assertion for
  assertion (`writing-tests`).
- The hosted end-to-end stack sends account mail, as the hosted service
  does: signing up there takes the code from the mail
  (`e2e/support/Mailbox.ts` reads what the local simulator writes under
  `.alchemy/local/email/`). A journey that is not about signing up makes
  its owner with `Browser.signUpConfirmed` (`Owner.ts` does), one in Chromium
  enters the code with `confirmOnPage`. Every address a hosted stage lets
  sign up carries the stage's name (`LocalStack.addressFor`), which is how
  its mail is told apart and removed with it: make a new address that
  way.

- `bun run test:e2e` selects the runner from the file name. Use
  `bun run test:browser` for every browser file. See `journeys/local/docs.e2e.ts` for
  a standalone page and `support/BrowserJourney.ts` for pages that need the
  Effect harness. Browser traces can contain test credentials.
