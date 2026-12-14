# Choosing checks by behaviour

See [the root guide](../AGENTS.md) for the workflow and [test conventions](../test/AGENTS.md) for timing and lane rules. Paths and commands start at the repository root.

## Verifying a change

Use `bun run verify:changed --dry-run` to preview the path-based selection
in [the planner](../scripts/verify-changed.ts). Run it without `--dry-run`
for the fast checks and selected files. Add checks below for behaviour
that spans multiple boundaries.

Check what you changed, not everything. The merge queue runs all of
`bun run verify` across runners. Running it locally after each edit spends
minutes on stacks to learn what CI would have said.

**After each change, the fast checks.** Over the whole workspace they take
a few seconds, so run all of them:

```bash
bun run verify:fast   # fmt --check, lint, check, unit tests: CI's Checks job
```

`bun fmt` fixes formatting; `bun lint --fix` fixes what it can. While
working inside one package, `bun test <dir or file>` and `bun check <dir>`
are quicker still.

For Polar and GitHub connections run `bun run connections:e2e`. It runs
the [mock provider and manual journeys](provider-connections.md#local-verification) in Chromium.
Use `bun run connections:poc` for offline SDK, signature and retry checks.

**Then the slow layers, only where you touched them, one file at a time:**

- `contexts/` (`contexts/signatures` included), `adapters/`,
  `packages/kernel`, `packages/testing`, `packages/fixtures`,
  `bootstrap/`, docs: nothing more. The unit tests cover them. Never run
  the bootstrap stack to check it: it changes the real account and
  repository.
- What the environment object decides (a rule, a count, a wire shape, an
  error, a timing): `bun test apps/environment`, on the object built in
  Bun (`apps/environment/test/support/ObjectHarness.ts`), with the clock
  moved. A new test of one goes there; the integration layer is for what
  only workerd or another Worker shows. The harness runs one call at a
  time, so a race between calls (one landing while WebCrypto or a queue
  is awaited) is tested in `adapters/sqlite/test` (`Deliveries.test.ts`,
  `Signing.test.ts`, `Reseal.test.ts`), never on it.
- `apps/environment`, `apps/ingest`, `apps/dispatcher`, `apps/meter`, `apps/alerter`,
  `apps/notifier`, `apps/api`, `apps/admin`, `packages/api`,
  `alchemy.run.ts`: the integration file for that path.
  `receive.test.ts` is in through ingest and read back (every method, a
  body at the limit and over it, a column or a search the API refuses,
  the deployment's retention reaching the object), and what the object
  decides of a list and of retention is `apps/environment/test/
Listing.test.ts` and `Retention.test.ts`; `deliver.test.ts`
  is routing, the queue, the dispatcher and attempts, end to end, and
  what the object decides of them (retries on the schedule, replays,
  signing, issues, the timeline) is `bun test apps/environment`, on the
  object built in Bun (`test/support/ObjectHarness.ts`);
  `destinations.test.ts` is where the cloud may send, on a stack deployed
  with `DURABLEHOOKS_DESTINATIONS=public` (a destination that is not a
  public address refused at apply and at connect, and routing stored
  before the rule, written past the API by `ObjectProbe.ts`, refused again
  at send); `relay.test.ts` is the relay's socket through the real
  runtime (a listener's upgrade and presence, the heartbeat, the close
  codes workerd reports, a 5 MiB frame, the web origin, a webhook's rows
  sent to a watcher through the dispatcher, an object evicted with sockets
  open), and what the object decides on its sockets (one listener, `Take`
  and `Outcome`, watchers' replay and limit, `ListenerChanged`) is
  `apps/environment/test/Listening.test.ts`, `Taking.test.ts` and
  `Watching.test.ts`, on sockets modelled as workerd's
  (`test/support/Sockets.ts`); `socket-access.test.ts` runs the real host
  against a test directory that returns 503 or holds a lookup across
  a purge; `hosted.test.ts` is
  sign-in, workspaces, keys, slugs, local environments, saved views and
  `dh login`;
  `mcp.test.ts` exercises the OAuth browser handoff, scoped tool access,
  one-use write approval and revocation through the web and API Workers.
  The tool catalog runs against the object harness in `apps/api/test/McpTools.test.ts`.
  `accounts-mail.test.ts` is account mail on a stack that sends it (codes
  that confirm an address, resets, one code a minute) and the limits on
  signing in; `invitations.test.ts` is invitations on such a stack (a
  teammate invited, signing up, accepting; who learns nothing from an
  invitation's identifier; the limits; an operator's mail to an address
  let in); `signup-open.test.ts` is sign-up opened to anyone
  (`DURABLEHOOKS_SIGNUP_OPEN`) on such a stack, in a lane of its own (a
  stranger confirmed by code, refused by the control plane, disabled, and
  still limited per client address); `passkeys.test.ts` is passkeys on a stack on `localhost`
  (adding one and signing in with it, through a software authenticator,
  `Authenticator.ts`; what is refused; the limits; an operator's passkey
  on the control plane, and anyone else's); `admin.test.ts` is the
  control plane's door (operators, their sign-in, the log), and
  `admin-tenants.test.ts` its work across tenants (sign-up, people, the
  directory, and what an operator is never shown). `admin.test.ts` also
  covers how the admin Worker serves the control plane's app, and
  `admin-canary.test.ts` how it reads a canary and runs it, against a
  stand-in for one. `admin-environments.test.ts` is an operator
  suspending, resuming and deleting an environment (the object's pause
  and purge, as the tenant meets them) and what an operator is shown of
  its data.
  `secrets-key.test.ts` is a rotation of the secrets key as an operator
  does it, the stack deployed three times with another keyring: the keys
  by fingerprint, the walk that re-encrypts every environment, what it did
  not re-encrypt once the old key retires, who is refused, the log.
  `usage.test.ts` is usage through the whole pipeline (ingest, the
  meter, the ledger, the admin API's usage reads: the Overview, workspaces
  ranked and listed, one workspace, one environment; a deleted
  environment's last usage), and `usage-object.test.ts` the object's
  reports on the real usage queue, sent again and settled back, on a
  stack of its own with a probe Worker in the meter's place; what the
  object counts and reports, and when (a replay's delivery, a pause, a
  purge's final reports, a held webhook on `requests_rejected`, a test
  event on no meter), is `apps/environment/test/Usage.test.ts`, and
  what it does with the terms a settle tells it (a webhook refused, a
  held one kept nowhere, a test event taken, the terms' days of history)
  `Terms.test.ts` beside it.
  `billing.test.ts` is a plan held through the stack, with billing and
  mail on and Free's allowance made small: webhooks counted, the meter's
  terms, and ingest's 429 past 110%, a test event still taken and another
  workspace not refused; a workspace's usage read back by its owner and a
  key; and Free's limits at the API (a third environment, a local one not
  counted, a third Free workspace, retries past 9 at apply, a fourth
  member at inviting and at accepting).
  `notices.test.ts` is notices through the stack (the Slack channels
  chosen in the control plane, nothing posted before, one refused, and
  chosen again; a sign-up and a new
  workspace; an environment's first webhook, first delivery and first
  machine; a deploy's two notices, put on the queue as CI puts them; an operator's sign-ins and actions in the control plane; the
  queue, the notifier, what reaches a stand-in for Slack, and that
  nothing private does; the notifier's cron triggers, run by hand: the
  canary going quiet and coming back, against a stand-in canary, the
  daily digest, and every hourly check reading the stack's databases;
  and an error in another Worker, heard as its Tail Worker, said once,
  counted and rolled up, while a destination's 503 is said as nothing).
  `signatures.test.ts` is what only the stack shows of signatures: a
  secret the API refuses (space around it, kept past seven days, one the
  scheme cannot use), two first reveals at once one secret, `no-store`,
  one environment's secrets not another's, a held webhook answered 401
  by ingest, and a `verify` refused. What the object decides is
  `apps/environment/test/`: `Secrets.test.ts` (set, listed by their last
  four, rolled, revealed), `Verifying.test.ts` (verified, held, report
  mode, the sources' overview and held webhooks in the activity),
  `CheckingAgain.test.ts` (checking held webhooks again, delivered with
  a provider's signature made fresh, and their timelines) and
  `TestEvents.test.ts` (test events with each fault).
  `apps/environment/test/Signing.test.ts` holds a retry's signatures made fresh,
  `apps/environment/test/Taking.test.ts` a machine's `Take` signed, `hosted.test.ts` who may
  manage secrets, and `admin-tenants.test.ts` what an operator sees of a
  source.
  `alerts.test.ts` is alerts through the stack, with sign-in and mail on:
  who is told set by a member, the webhook never answered and `no-store`,
  a failing destination's issue posted to a stand-in webhook in Slack's
  shape and mailed to each member (`Mailbox.ts`), the resolving told, a
  test alert, an address that is not one refused; the object's side (a
  second issue held by the rate rule, what is handed to the alerts
  queue) is `apps/environment/test/Alerts.test.ts`;
  `destinations.test.ts` also holds an alert webhook on this machine
  refused at set and at send with `public`.
- `acme/`: `bun test acme`, which runs the whole loop against a model of
  the service, its `verified` and `forged` scenarios included, and a
  service that is behind (no `sources`, no secret endpoints). To see it against the real thing, run it beside a local
  stack (`acme/README.md`); never deploy it to check it.
- What a person sees (`dh`'s output or flags, an HTTP response, the
  `/device` page): the journey that covers it, in `e2e/journeys/local/` or
  `e2e/journeys/hosted/`. Signatures have three, all local:
  `verification.test.ts` (`dh apply`'s warning, `dh secrets set`, a
  verified and a held `dh send`, `dh requests list --verification`, `dh
tail`, and what the app receives, checked as Stripe's library and a
  Standard Webhooks library would; then the secret put right,
  `dh requests verify --failed`, and `dh trigger` with and without a
  fault) and `dashboard-signatures.e2e.ts` (a held webhook put right
  from its page, a test event from the source's screen, a destination's
  secret revealed) and `secret-roll.test.ts` (a source's secret rolled
  with the old one kept, both verifying, then the overlap ended);
  `listen.test.ts` holds what `dh listen` prints of signing. A journey is a promise a person would notice broken, in named
  steps; what a lower layer can prove is proven there, and the file's
  comment says where (`e2e/README.md`, "The journeys").
- A dashboard screen (`apps/web/src/app`, `src/ui`): its tests in
  `apps/web/test/app`, then the screen itself, running, read through the
  devtools ("Check a dashboard change running", in apps/web/AGENTS.md).
- A control plane screen (`apps/web/src/admin`): its tests in
  `apps/web/test/admin`, then the screen itself, running, on a stack of
  your own with sign-in on and an operator ("Check a control plane screen
  running", in apps/web/AGENTS.md), and `e2e/journeys/hosted/control-plane.e2e.ts`
  if what an operator does changed.
- The end-to-end harness (`e2e/run.ts`, `up.ts`, `down.ts`, `reap.ts`,
  `e2e/support/`, `e2e/harness/`): `bun run test:harness`, and one journey
  to see the harness still runs one.
- The integration layer's own files (`test/integration/run.ts`,
  `Lanes.ts`, `preload.ts`, `Stack.ts`, `Budget.ts`), `test/support/`,
  the `tests` lint (`test/lint/`) or `patches/`: `bun test test/lint` for
  the lint, then a lane or two (`--lane=open --lane=mail`); after a patch
  or a new Alchemy, `local-d1.test.ts` too (`patches/`, in docs/architecture.md).

```bash
bun run test:integration test/integration/deliver.test.ts   # its lane's stack, that file, ~15 s
bun run test:integration --lane=hosted                      # one lane's files
bun run test:e2e e2e/journeys/local/receive.test.ts         # one journey; seconds with e2e:up running
```

A new test is run on its own the same way. Naming a file deploys its
lane's stack, with the lane's settings, and runs that file alone. A new
integration file goes in a lane of `test/integration/Lanes.ts`: `run.ts`
stops before deploying anything when a file is in no lane, or the table
names one that is not there. The runner starts the longest lanes first,
by how long each took (`test/integration/timings.json`): a new lane runs
without a timing, weighed as the average, but after adding one, or making
one much slower, refresh them with `bun run test:integration
--update-timings`. Each lane picks
free ports for itself (`run.ts`, `preload.ts`; a lane run alone takes the
`DURABLEHOOKS_DEV_*_PORT` variables if they are set), so it does not
collide with `bun run dev`, another lane or another checkout.

**What CI runs** ([workflow](../.github/workflows/ci.yml))

- Checks starts immediately with `verify:fast`, zizmor and, for PRs and
  merge groups, dependency review. High and critical findings fail Checks.
  GitHub's dependency graph misses Bun lockfile and catalog changes.
  Renovate checks OSV too. Ordinary updates are limited to three open PRs
  and two new PRs an hour. Security alerts bypass those limits.
- Selection compares the PR merge tree with its first parent, counting
  both paths of a rename. Only changes entirely in `docs/**/*.md`, the
  root `AGENTS.md` or `CONTRIBUTING.md` skip the full stack suites. These
  PRs still run the [local GitHub to Slack journey](../e2e/journeys/local/github-slack.test.ts)
  to exercise the packaged webhook skill. Public documentation
  is under `apps/web` and runs everything. Empty diffs and all other
  events run everything. The required CI job rejects unexpected skips.
- [Integration](../scripts/ci-integration.ts) runs hosted, billing, mail,
  notices and usage-object one at a time on one runner. The other runner
  runs the remaining lanes two at a time. A new lane joins that runner.
  Use the lane summaries to check the balance after changes.
- E2E local, E2E hosted and Harness each have a runner. The two stacks
  started together for hosted use separate Alchemy port ranges.
- Stack jobs report cache sources. [Warm CI caches](../.github/workflows/warm.yml)
  runs on relevant pushes to main outside deployment. It saves Bun,
  dependencies and locally built Worker bundles for other branches.
  Each bundle is checked against its inputs on use. Release dh keeps
  its own cache isolation.
- The CI summary lists job start delays and durations. Compare elapsed
  time with the sum of runner seconds. A long start delay points to
  runner demand. The slowest finishing job determines time to green.
  CodeQL and Scorecard are advisory.

The tests come in three layers, each with its own command and its own
configuration, and none needs a Cloudflare account:

- `bun test`: unit tests, the `test/` folders beside the code. Fast, no stack.
- `bun run test:integration`: `test/integration/`, the stack booted in this
  process with `@alchemy.run/test`, called through the typed API client.
- `bun run test:e2e`: `e2e/`, the stack used from outside, as a person uses
  it: `alchemy dev` as a process, HTTP to ingest, `dh` as a command, the
  dashboard in a browser. It attaches to the instances
  `bun run e2e:up` keeps up, or starts its own. Bun runs `*.test.ts` and
  e2e.com runs `*.e2e.ts`. `bun run test:browser` selects the browser files
  alone. See `e2e/README.md`.
- `bun run test:harness`: `e2e/harness/`, the end-to-end harness's own
  clean-up promises. Slow by design; `verify` runs it.
