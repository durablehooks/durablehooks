# Agent guide

Durablehooks is a webhook platform on Cloudflare Durable Objects, written in
Effect 4. Read [docs/definition.md](docs/definition.md) before changing how
anything is shaped: it records what was decided and why. Setup and commands
for people are in [CONTRIBUTING.md](CONTRIBUTING.md).

## Verifying a change

Check what you changed, not everything. CI runs the whole of
`bun run verify` on every push to a pull request, split across runners, and
that run is the one that counts. Running it locally after each edit spends
minutes on stacks to learn what CI would have said.

**After each change, the fast checks.** Over the whole workspace they take
a few seconds, so run all of them:

```bash
bun run verify:fast   # fmt --check, lint, check, unit tests: CI's Checks job
```

`bun fmt` fixes formatting; `bun lint --fix` fixes what it can. While
working inside one package, `bun test <dir or file>` and `bun check <dir>`
are quicker still.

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
- `apps/environment`, `apps/ingest`, `apps/dispatcher`, `apps/meter`,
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
  (`test/support/Sockets.ts`); `hosted.test.ts` is
  sign-in, workspaces, keys, slugs, local environments, saved views and
  `dh login`;
  `accounts-mail.test.ts` is account mail on a stack that sends it (codes
  that confirm an address, resets, one code a minute) and the limits on
  signing in; `invitations.test.ts` is invitations on such a stack (a
  teammate invited, signing up, accepting; who learns nothing from an
  invitation's identifier; the limits; an operator's mail to an address
  let in); `passkeys.test.ts` is passkeys on a stack on `localhost`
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
  fault) and `dashboard-signatures.test.ts` (a held webhook put right
  from its page, a test event from the source's screen, a destination's
  secret revealed) and `secret-roll.test.ts` (a source's secret rolled
  with the old one kept, both verifying, then the overlap ended);
  `listen.test.ts` holds what `dh listen` prints of signing. A journey is a promise a person would notice broken, in named
  steps; what a lower layer can prove is proven there, and the file's
  comment says where (`e2e/README.md`, "The journeys").
- A dashboard screen (`apps/web/src/app`, `src/ui`): its tests in
  `apps/web/test/app`, then the screen itself, running, read through the
  devtools ("Check a dashboard change running", under Recipes).
- A control plane screen (`apps/web/src/admin`): its tests in
  `apps/web/test/admin`, then the screen itself, running, on a stack of
  your own with sign-in on and an operator ("Check a control plane screen
  running", under Recipes), and `e2e/journeys/hosted/control-plane.test.ts`
  if what an operator does changed.
- The end-to-end harness (`e2e/run.ts`, `up.ts`, `down.ts`, `reap.ts`,
  `e2e/support/`, `e2e/harness/`): `bun run test:harness`, and one journey
  to see the harness still runs one.
- The integration layer's own files (`test/integration/run.ts`,
  `Lanes.ts`, `preload.ts`, `Stack.ts`, `Budget.ts`), `test/support/`,
  the `tests` lint (`test/lint/`) or `patches/`: `bun test test/lint` for
  the lint, then a lane or two (`--lane=open --lane=mail`); after a patch
  or a new Alchemy, `local-d1.test.ts` too (`patches/`, under "Where
  things go").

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

**What CI runs** (`.github/workflows/ci.yml`, whose header says why it is
split so): every job starts at once and none waits on another, Checks
included, so a run takes as long as its slowest job, about two
minutes. **Checks** is `verify:fast` and zizmor over `.github/` (a
finding fails it; one that is a deliberate choice is ignored on its line,
`# zizmor: ignore[<audit>]`, with the reason), and the one job that writes
the setup's caches (Bun's binary, `node_modules`). **Integration** runs the
lanes on one runner, two at a time (`--concurrency=2`). **E2E local** and
**E2E hosted** run each half of the journeys on a runner of its own; the
local half starts only Acme and the stack with sign-in off. **Harness**
runs the harness's tests. Every job that starts stacks restores the
Workers' bundles from the newest cache (`test/support/BundleCache.ts`),
which Integration writes back. **CI** passes only when every other job
passed: it is the one check branch protection requires. Beside CI, and
required by nothing: CodeQL (`codeql.yml`) and dependency review
(`dependency-review.yml`) on pull requests, OpenSSF Scorecard
(`scorecard.yml`) on `main`, and Renovate's weekly pull requests
(`.github/renovate.json5`, which never moves Alchemy or Effect UI).

**To finish, push and read CI.** Commit, push to the pull request, and wait
for its checks. When a job fails, read its log
(`gh run view <run> --log-failed`; a failed integration job prints each
lane's whole output and uploads it, and a failed end-to-end job uploads
every process's log, as artifacts), run that one file locally, fix it, and
push again. A test that failed and passes when run again is a bug: the
`bug-fix` skill, never a rerun. The work is done when CI passes, not when
the checks you chose pass. Run `bun run verify` locally only when asked,
or when there is no pull request to push to.

**CodeRabbit is not a check to wait for.** It reviews a pull request once,
when it is opened, in about ten minutes, and posts no check
(`.coderabbit.yaml`). A pull request merges when CI passes, whether or not
it has reviewed. Review your own diff while CI runs (Claude Code's
`/code-review`), so what a reviewer would find is found before the merge.
When CodeRabbit's review comes, before the merge or after it, read each
finding against the code as it is now, and put what is real right in the
same pull request if it is still open, or in a follow-up from `main` if it
merged. Never hold a merge for it, and never push only to have it review
again: ask with `@coderabbitai review` when a change is large enough to
want a second look.

**When you brief a subagent,** name the files its slice should be checked
with, tell it to run `bun run verify:fast` and those files and not
`verify`, and ask it to report which it ran. The session that pushes reads
CI. On dashboard work, start the devtools server before the subagent, so
its MCP client finds it, and tell it to check its screens with them.

The tests come in three layers, each with its own command and its own Bun
configuration, and none needs a Cloudflare account:

- `bun test`: unit tests, the `test/` folders beside the code. Fast, no stack.
- `bun run test:integration`: `test/integration/`, the stack booted in this
  process with `@alchemy.run/test`, called through the typed API client.
- `bun run test:e2e`: `e2e/`, the stack used from outside, as a person uses
  it: `alchemy dev` as a process, HTTP to ingest, `dh` as a command, the
  dashboard in a browser. It attaches to the instances
  `bun run e2e:up` keeps up, or starts its own. See `e2e/README.md`.
- `bun run test:harness`: `e2e/harness/`, the end-to-end harness's own
  clean-up promises. Slow by design; `verify` runs it.

## How to work

Four skills in `.claude/skills/` say how work is done here, and Claude
Code loads each when its situation arises; another agent reads the file:

- [`effect-idioms`](.claude/skills/effect-idioms/SKILL.md): writing or
  reviewing Effect TypeScript. Apply it to the code being changed.
- `bug-fix`: anything broken, a CI failure or a flake. Reproduce, root
  cause, the failing test before the fix.
- `make-it-impossible`: before adding a rule to this file or a "never"
  comment, turn it into architecture, a type, a lint or a test, and prove
  it catches the past mistake.
- `writing-tests`: test what a caller sees; never drop a security or
  privacy test.

`/harden` makes one repeated mistake impossible, as one PR. `/search`
audits the public site and docs for search engines and answer engines
(what to add, edit and remove), and does what the person picks, as one
PR; its ledger, `docs/search.md`, keeps each page's questions, the files
its facts come from and when it was last checked.

## Where things go

```
apps/          thin deployables: wiring only, no business rules
  ingest/        Worker: the public endpoint senders post to, which answers
                 a held webhook 401
  api/           Worker: serves the management API contract, sign-in, and the
                 relay's upgrade, with the origins a session cookie may act
                 from (`TrustedOrigins.ts`); `no-store` on every answer
                 under a secret's path (`NoStore.ts`); who set a secret,
                 as a label (`SetBy.ts`); whether passkeys are offered
                 and what they are bound to (`RelyingParty.ts`), and the
                 passkey plugin's options and rules (`Passkeys.ts`); with
                 billing on, Free's limits checked before anything is
                 added, where billing's rule meets tenancy's counts
                 (`PlanLimits.ts`, and the organization plugin's
                 `beforeCreateOrganization` in `Auth.ts`), and what a
                 workspace used in its period, read from the Usage
                 database, which it binds for that alone
                 (`WorkspaceUsage.ts`)
  environment/   the environment Durable Object, the Worker that hosts it,
                 the dispatch queue, the usage queue and its dead letters
                 (`UsageReportQueueResource.ts`), the environment's
                 milestones told as notices once each (`Milestones.ts`),
                 the alerts queue a tenant's alerts leave on
                 (`AlertQueueResource.ts`), the object's one alarm
                 for its four askers (`Alarm.ts`, its rules in
                 `AlarmTimes.ts`), the terms the meter tells it with a
                 settle (`Terms.ts`, mapped to the delivery context's
                 `Limits`), and the object's side of the relay's
                 socket (`RelaySockets.ts`, `ListenerAttachment.ts`,
                 `PrincipalHeader.ts`), and of a watcher's, which is sent
                 the change log as it is written, and told when who is
                 listening changes (`WatcherSockets.ts`, its
                 rules in `Watcher.ts`). The object's code is
                 `EnvironmentCore.ts`, on ports of its own for its
                 storage, alarm and sockets (`ObjectStorage.ts`,
                 `AlarmStore.ts`, `ObjectSockets.ts`), so it runs in Bun
                 too and imports nothing of Alchemy
                 (`test/EnvironmentCore.test.ts`); `EnvironmentLive.ts`
                 is its Cloudflare side, which binds and fills them. The
                 calls and what crosses with them are
                 `EnvironmentRpc.ts`. `EnvironmentCore.ts` joins
                 routing, delivery and signatures: verifying at receive,
                 signing at hand-out, checking a held webhook again, a
                 test event, the sources' overview; and delivery and
                 alerts: an issue opened or resolved told to `Alerts`
                 through `IssueListener` (`changeOf`), a held one read
                 as it stands through `LiveIssues`. Its Worker alone binds
                 the secrets keys; the object re-encrypts its secrets and
                 its alert webhook (`resealSecrets`), says, by
                 fingerprint, which keys it read (`secretsKeys`), and
                 answers the webhook's address decrypted to the alerter
                 alone (`alertWebhook`), none of them on the public API
  dispatcher/    Worker: takes deliveries off the queue and sends them,
                 never to a URL that is not a public address (`refuse` in
                 `Dispatch.ts`, recorded as an `Unreachable` attempt that
                 says why)
  alerter/       Worker: takes a tenant's alerts off their queue and sends
                 each by its channel (docs/definition.md, "Alerts"): by
                 mail to the workspace's confirmed members, read from the
                 control database as it sends, and to the environment's
                 webhook, its address asked of the object as it posts and
                 refused unless public on a deployed stage
                 (`AlerterWorker.ts` wires, `Messages.ts` decides ack,
                 retry or drop, at warning level); where the dashboard
                 is, for links, as the stack binds it (`WebOrigin.ts`)
  meter/         Worker: takes usage reports off their queue and its dead
                 letters, writes them to the ledger and settles each
                 environment (`Batches.ts` decides, `MeterWorker.ts`
                 wires), telling each its terms with the settle
                 (`Terms.ts`: its workspace from the ledger, the month's
                 `billable` and `requests_rejected`, the plan, billing's
                 `Terms.of`; the terms of no plan with billing off or no
                 workspace, and none at all when a read fails),
                 docs/billing.md
  notifier/      Worker: takes notices off their queue, looks up what
                 each needs (`DirectoryFacts.ts`), words it and posts it
                 to Slack, to the channels operators chose (read from
                 `notice_channels`, kept 30 seconds); the only Worker that
                 posts with the Slack app's token (`Messages.ts` decides
                 ack or retry, `NotifierWorker.ts` wires); where the control plane is, for its links, as
                 the stack binds it (`ControlPlane.ts`); and its cron
                 triggers (`Jobs.ts`: every five minutes, hourly, the
                 daily digest; the hourly also forgets threads 30 days
                 old), whose checks read the directory, the
                 ledger, the operator log, the operators' list and the
                 canary with no operator behind them (`Checks.ts`);
                 and the `tail()` handler of every other Worker's
                 traces (`Tail.ts`), which puts the errors in them on
                 the queue, with each Worker's name as the stack binds
                 it (`WorkerNames.ts`), docs/notices.md
  admin/         Worker: the control plane, for whoever runs the hosted
                 service, on its own origin: the admin API, operators'
                 sign-in, the operator log, the narrowing of an
                 environment's data to what an operator may see
                 (`OperatorView.ts`) and of the usage ledger
                 (`UsageView.ts`), a deleted environment's last usage
                 recorded in the ledger, the canary's report, read from
                 where it is deployed, and its runs, asked for there
                 (`packages/api`'s `CanaryClient.ts`; how a run is
                 recorded in the operator log, `CanaryRun.ts`), the
                 secrets key's versions and the walk that re-encrypts
                 every environment (`SecretsKeyView.ts`, on the objects'
                 `secretsKeys` and `resealSecrets`), the Slack settings
                 (`/v1/settings/slack`: the app's workspace and channels,
                 asked of Slack with the app's token, and the channels
                 operators choose, checked and logged,
                 `SlackSettingsView.ts`), the operator log's
                 listener, which tells each ended action and sign-in as a
                 notice (`OperatorNotices.ts`), and the control plane's
                 app: its built files and its one document
                 (`AdminShell.ts`)
  cli/           dh, a client of the API contract, and the config file's
                 types. It runs on Bun and on Node 22.18 or later, and
                 `main.ts` alone chooses the runtime's services and
                 WebSocket (`test/Node.test.ts` runs it on Node, and holds
                 every other module to naming neither). `dh listen` is a
                 dispatcher for one machine.
                 `dh verify` runs the signatures context's check on the
                 machine (`Verify.ts`); `dh secrets` (`Secrets.ts`,
                 `SecretInput.ts`), `dh trigger` (`Trigger.ts`) and
                 `dh requests verify` (`CheckAgain.ts`) are the API's;
                 how a verdict and a source are said is `VerdictFormat.ts`
                 and `SourcesFormat.ts`, and what `dh listen` says of
                 signing `ListenSigning.ts`. `dh issues` (list, get, ack,
                 resolve) is the API's, said by `IssueFormat.ts`, which
                 also words the lines `dh tail` prints as an issue opens
                 and is resolved. It runs on Bun and Node, and only
                 `main.ts` names either. Published as the npm package
                 `durablehooks` (not yet): `scripts/BuildPackage.ts`
                 (`bun run build:dh`) bundles it whole, with no
                 dependencies, into `dist-npm/`, with `durablehooks/config`
                 as JavaScript and its types written out; `npm/README.md`
                 is the package's; `test/Package.test.ts` installs it as
                 npm would. On main, `.github/workflows/release-dh.yml`
                 opens the version pull request or stages the package
                 for approval (CONTRIBUTING.md, "Releases"). A release says once a
                 day on stderr when a newer one is on npm (`UpdateCheck.ts`,
                 `UpdateRules.ts`; its version is `Version.ts`, written in
                 by the build)
  web/           everything a browser opens, on Effect UI: the public site
                 (`/`, `/pricing`), the docs (`/docs`, Markdown in
                 `content/docs/`), the dashboard (`/app`), the control
                 plane's app (served by `admin`, not here), the component
                 library they are all drawn with, and the Worker that
                 serves the site, the docs and the dashboard and passes
                 `/v1` and `/api/auth` on to the API, and the
                 dashboard's product analytics on to PostHog when a
                 project's token is set (`/ember`, `Analytics.ts`)
contexts/      bounded contexts: pure domain and use cases
  delivery/      requests, deliveries and attempts, and the machine a
                 delivery `via: "listen"` goes to (`Listener.ts`: which
                 socket is the listener, and whether it is online). A
                 request's verdict, kept as its caller gave it
                 (`domain/Verification.ts`), held when it failed under
                 `enforce`; checking a held one again (`Rechecks.ts`);
                 cancelling a pending delivery by hand (`Cancels.ts`);
                 the `DeliverySigning` port a hand-out asks for its
                 headers. A request's event type, read once when it is
                 received by one fixed rule (`domain/EventType.ts`: a
                 provider's header, else a JSON body's top-level `type`
                 and the like), and the paths into a JSON body a list
                 may show as columns (`domain/FieldPath.ts`: what a path
                 may be, its SQLite form, a value cut to 200 characters).
                 The search of bodies and headers (`domain/SearchQuery.ts`:
                 the one parser of its language, which the API, `dh` and
                 the dashboard share, and the bounds a call keeps to: 2,000
                 rows, 256 KiB of each body, 32 MiB in all), run by
                 `Requests.list` a chunk at a time (`search`) through the
                 port's `matching`. Issues: a destination's failures of
                 one kind, grouped (`domain/Issue.ts`, the kinds and the
                 states; `domain/IssueStep.ts`, what an attempt does to
                 its destination's live issues, which `settle` stores in
                 the attempt's own transaction; `domain/IssueEvent.ts`),
                 read, acknowledged and resolved by hand through `Issues`
                 on the `IssueRepository` port, and told once stored to
                 `IssueListener`, which alerts hang off.
                 A request's timeline (docs/timeline.md):
                 `domain/RequestTimeline.ts` folds the request, its
                 deliveries, their attempts and the change log's events
                 into stages and lanes, every rule of what is said there;
                 `Timelines` reads it, and one attempt whole
                 (`AttemptDetail.ts`), on the repositories and the
                 `DeliveryHistory` port (the log's events about a request
                 and its deliveries). What a hand-out sent, a signature
                 described and never its value, is `domain/SentHeaders.ts`,
                 kept on the delivery with the claim and taken by its
                 attempt; who asked for a replay or a check made again is
                 `by` on its event, a label as a secret's setter is.
                 Retention (`domain/Retention.ts`: when a request ages
                 out, a held one at 7 days at most, when to run again,
                 and the storage ceiling; `Pruning`, on the
                 `RetentionPolicy` port and `RetentionWakeup`): a
                 request with no pending delivery, deleted whole
                 (`RequestRepository.prune`), and past the storage
                 ceiling the oldest settled whatever the retention
                 (`DatabaseSize`, asked after every webhook). What
                 the environment was last told to hold to
                 (`domain/Limits.ts`: `Intake`, until when a sender's
                 webhooks, or the held ones, are refused, which
                 `Requests.receive` acts on with `AllowanceReached` and
                 `HeldNotKept`; and how many days history is kept,
                 which win over the deployment's setting in
                 `RetentionPolicy.told`), kept by `Limiting` on the
                 `LimitsRepository` port
  routing/       which destinations a source's webhooks go to, and what is
                 said of a source (`sources.<name>.verify`), kept as
                 written and never read; which destination URLs the cloud
                 may send to (`DestinationAddress.ts`: public addresses
                 only, read as `fetch` reads a URL, and the
                 `DURABLEHOOKS_DESTINATIONS` setting), refused as
                 `InvalidDestination`. Routing is applied whole
                 (`Routing.apply`) or one source connected to one
                 destination at a time (`Routing.connect`, its rule in
                 `domain/Connect.ts`: it only adds, and never changes a
                 destination, `DestinationExists`), each written only over
                 the version read (the port's `save`). What was connected
                 since routing was last applied whole is kept as `added`
                 (`domain/Added.ts`), and applying a definition that leaves
                 any of it out is `RoutingAhead` unless forced
  signatures/    proving who sent a webhook, and proving it was us
                 (docs/signatures.md). Its domain is three layers: patterns,
                 code and few (`domain/patterns/`: `Hmac`, `Token`,
                 `Basic`, on `Pattern.ts`); presets, a pattern filled in
                 for one provider, data only (`domain/presets/`); and the
                 registry, the one list (`Presets.ts`), which `resolve`s a
                 source's `verify` to a `Scheme`. Beside them a check's
                 steps and verdict (`Check.ts`, `FailureReason.ts`), our
                 signature (`OurSignature.ts`) and what a delivery carries
                 (`DeliveryHeaders.ts`). Its use cases: `Secrets` (on the
                 `SecretRepository` and `Cipher` ports), `Verification`,
                 `Signing`, `TestEvents`
  tenancy/       workspaces, environments, API keys, who may reach what,
                 who may sign up and sign in, the mail an account is sent
                 (`AccountMail`, worded by `RenderedMail`, sent through the
                 `Mailer` port, one code a minute and five an hour to
                 an address by `AccountMails`, fifteen tries at a code
                 an hour for an address by `CodeTries`), invitations into a
                 workspace (`Invitations`, the roles in `WorkspaceRole`,
                 three invitation mails an hour to an address by
                 `InvitationMails`), and the operators, their use cases
                 across tenants (rotating the secrets key among them,
                 `SecretsKeyRotation.ts`) and their log, which tells its
                 listener each action once it has ended
                 (`OperatorLogListener.ts`); and each person's saved
                 views of an environment's lists (`SavedViews`, the value
                 in `domain/SavedView.ts`: a name and a list's search, at
                 most 50 a person in an environment), whose owner
                 `Access.toOwnViews` says; and how large a workspace is,
                 for whoever holds it to a plan (`WorkspaceSizes`, a port
                 of counts asked after `Access`), and who may read what a
                 workspace used (`Access.toWorkspaceUsage`: a member, or a
                 key of one of its environments)
  usage/         what an environment counts by the hour (its meters, and
                 `billable`, the unit plans are priced in, `Billable.ts`)
                 and how it reports them to the ledger (`Metering`: report,
                 settle, when to wake); the ledger's side: `Ledger`
                 (record a batch of reports, attribute an environment,
                 keep a dead letter) and `UsageReads` (totals, series,
                 workspaces, environments over a `UsageRange` and a
                 `UsageScope`, and which workspace each environment is
                 attributed to, `ownersOf`), docs/usage.md
  billing/       what a workspace's plan allows (docs/billing.md): Free,
                 Pro and Scale as data, the one place any number of a
                 plan is written (`Plan.ts`, and its `Catalog`, which a
                 local stack's smaller Free allowance changes), the period
                 (`BillingPeriod.ts`: the calendar month in UTC), where
                 usage stands against the allowance (`Allowance.ts`: `ok`,
                 `near`, `reached`, `refused`), the terms an environment
                 is held to (`Terms.ts`), whether adding something takes
                 a workspace past a plan's limit, and the words for it
                 (`Limits.ts`: environments, members, workspaces a person
                 owns, retries), and the two settings
                 (`BillingSettings.ts`: `DURABLEHOOKS_BILLING`, off with
                 sign-in off; `DURABLEHOOKS_FREE_ALLOWANCE`). Its use case:
                 `Plans` (no row is Free), on the
                 `WorkspacePlanRepository` port
  alerts/        what a tenant is told of their own environment's issues
                 (docs/definition.md, "Alerts"): who is told
                 (`AlertSettings`: mail, a webhook shown by its host and
                 last four), the webhook's address checked and kept
                 `Redacted` (`WebhookUrl.ts`), an alert and its message
                 (`Alert.ts`: `Opened`, `Resolved`, `Test`, one message
                 per channel), the rate rule (`RateRule.ts`: one opening
                 per destination per 15 minutes, the rest held and told
                 together when the window ends) and the wording, by mail
                 and as Slack's JSON (`Wording.ts`). Its use cases:
                 `Alerts`, in the object (settings, `heard`, `due` on the
                 alarm, a test, `reseal`), on the `AlertSettingsRepository`,
                 `AlertState`, `Cipher`, `AlertQueue`, `AlertsWakeup` and
                 `LiveIssues` ports; and `AlertDelivery`, in the alerter,
                 on `Audience`, `AlertMailer`, `WebhookUrls` and
                 `WebhookPoster`
  notices/       what the service tells whoever runs it, as data: the
                 `Notice` union (`SignedUp`, `WorkspaceCreated`,
                 `FirstRequest`, `FirstDelivery`, `MachineLinked`,
                 `OperatorActed`, `OperatorSignedIn`, `Digest`,
                 `Finding`, `Recovered`, `DeployStarted`,
                 `DeployEnded`), each kind's channel (`growth`
                 or `alerts`) and its wording (`Wording.ts`); the ports
                 `Notices` (producers send, never failing) and `Slack`
                 (the notifier posts, to a channel by its ID), and the
                 notifier's use case, `Announcer`. The Slack channels
                 operators chose and the rules a choice is checked by
                 (`SlackChannels.ts`), kept behind `ChannelChoices`, and
                 the control plane's view of the app's workspace and
                 channels, behind `SlackWorkspace`. Which notices are threaded in Slack, and
                 how (`Threading.ts`: the thread each replies in, the
                 keys it is kept under, the line it adds to the
                 thread's first message), and the threads kept, behind
                 `Threads`. The scheduled checks: what each finds
                 (`Found.ts`), their rules and thresholds (`Checks.ts`),
                 when a finding is said again or is over (`Cooldown.ts`),
                 and `Alerting`, which says it, behind
                 `CooldownRepository`. The other Workers' errors: what
                 counts as one and what of it is kept (`ErrorTrace.ts`),
                 signatures, grouping and the roll-up (`ErrorGroups.ts`),
                 and `ErrorAlerts`, which says them, behind
                 `ErrorCooldowns` (`ErrorsSeen`, `NewErrors`,
                 `ErrorsRolledUp`), docs/notices.md
adapters/      implementations of the contexts' ports
  sqlite/        Drizzle on SQLite: Durable Object storage, or a file;
                 the delivery, routing, usage and signatures contexts'
                 ports. The usage meter is counted in the delivery
                 repositories' transactions (`MeterRows.ts`, beside
                 `StatsRows.ts`, which counts verdicts too). A request's
                 verdict and its event type are in its row
                 (`RequestRepositorySqlite.ts`, which also reads a
                 page's columns from the stored bodies with SQLite's JSON
                 functions, `fieldsQuery`, and says which of a chunk
                 a search matches, `matchingQuery`), an
                 environment's secrets, encrypted, in `secrets`
                 (`SecretRepositorySqlite.ts`). Whether a request or a
                 delivery is an environment's first, for its milestones
                 (`Firsts.ts`). `DeliveryHistory` is the change log read
                 by subject (`DeliveryHistorySqlite.ts`, on
                 `ChangeLog.forSubjects`, a hundred identifiers a
                 statement). Issues are in `issues`, and the deliveries a
                 live one counted in `issue_deliveries`
                 (`IssueRepositorySqlite.ts`; `IssueRows.ts`, the writes
                 an attempt's transaction and a person's change share).
                 Alerts' settings, the webhook encrypted, in
                 `alert_settings` (`AlertSettingsRepositorySqlite.ts`), and
                 what the rate rule keeps, `alert_destinations` and
                 `alert_issues` (`AlertStateSqlite.ts`). The terms last
                 told, one row of `limits` (`LimitsRepositorySqlite.ts`).
                 What retention deletes, a batch in one transaction, read
                 by a named index (`RequestRepositorySqlite.ts`, `prune`).
                 The rows each path writes are pinned in
                 `test/RowsWritten.test.ts`, which docs/billing.md's
                 prices rest on
  d1/            Drizzle on D1: the control database (directory, keys,
                 the operator log, sign-up and disabled accounts, when
                 each address was last sent a code or an invitation, the
                 tries at each address's codes, the counts per client
                 address, each person's saved views (`saved_views`,
                 `SavedViewRepositoryD1.ts`), and the notifier's
                 `notice_cooldowns`: the
                 checks' rows, `CooldownRepositoryD1.ts`, and the errors'
                 rows, `ErrorCooldownsD1.ts`; its `notice_threads`, the
                 threads it keeps in Slack, `ThreadsD1.ts`; and
                 `notice_channels`, the Slack channels operators chose,
                 `ChannelChoicesD1.ts`, which the notifier reads through
                 `CachedChannelChoices.ts`), each workspace's plan
                 (`workspace_plans`, `WorkspacePlanRepositoryD1.ts`; no
                 row is Free, and nothing writes one yet), how large a
                 workspace is for its plan's limits (`WorkspaceSizesD1.ts`:
                 its environments but local ones, its members and pending
                 invitations, the workspaces a person owns), invitations
                 read from Better Auth's table and written through its
                 server API (`InvitationRepositoryD1.ts`,
                 `InvitedAddressesD1.ts`), and
                 the Usage database, the ledger (`usageSchema.ts`,
                 `usage-migrations/`, `UsageDatabaseResource.ts`,
                 `LedgerRepositoryD1.ts`); usage's `Owners` port on the
                 directory (`OwnersD1.ts`); alerts' `Audience` on it (an
                 environment's name, its workspace's, and the confirmed
                 members' addresses, `AlertAudienceD1.ts`)
  http/          sends a delivery over HTTP and reports the outcome, for the
                 dispatcher and `dh listen` alike, with the response's
                 headers as an attempt keeps them (`set-cookie` by name
                 only); and posts an alert to a tenant's webhook
                 (`AlertWebhookHttp.ts`: no redirect, 10 seconds, nothing
                 of the address in a span or an error)
  secrets-store/ the account's Secrets Store secrets, each made in the
                 simulator locally and looked up when deployed
                 (`AccountSecret.ts`): the operators' list
                 (`OperatorListSecret.ts`), read through a 30-second cache
                 (`CachedOperatorList.ts`); and the secrets key, a secret
                 per version of the keyring (`SecretsKeyring.ts`, the one
                 list of versions: sealing, reading, retiring; named by
                 `SecretsKeySecretName.ts`), bound by `SecretsKeySecret.ts`,
                 each read once per instance (`CachedSecretsKey.ts`) into
                 `SecretsKeys.ts`, a key's fingerprint
                 (`SecretsKeyFingerprint.ts`), an environment's keys
                 derived from them (`DerivedKeys.ts`), and the signatures
                 context's `Cipher` on those (`AeadCipher.ts`: AES-256-GCM,
                 a key per environment and version), and the alerts
                 context's (`AlertsCipher.ts`: the alert webhook, with
                 additional data of its own)
  notices-queue/ the notices queue every producer binds
                 (`NoticeQueueResource.ts`, named `durablehooks-notices`
                 on `prod`, which CI finds it by to tell each deploy:
                 `.github/scripts/deploy-notice.sh`) and the `Notices`
                 port on it
                 (`QueuedNotices.ts`: bounded, logs and drops a notice it
                 cannot send), and the notifier as every other Worker's
                 Tail Worker, which each Worker's props read
                 (`ErrorTail.ts`)
  slack/         the `Slack` port on a Slack app's Web API: the bot
                 token and its check (`SlackSettings.ts`), the post and
                 the edit (`chat.postMessage`, `chat.update`), and which
                 answers are tried again (`SlackApi.ts`); and the
                 `SlackWorkspace` port, for the control plane: the
                 workspace and bot (`auth.test`) and the channels the app
                 can see (`conversations.list`, `SlackWorkspaceApi.ts`);
                 the app's manifest is `docs/slack-app.yaml`
  email/         account mail: tenancy's `Mailer` on a Cloudflare Email
                 Sending binding (`AccountMailer.ts`), made only when
                 `DURABLEHOOKS_MAIL_FROM` names a sender (`MailFrom.ts`),
                 on the API Worker and the admin Worker; and alerts'
                 `AlertMailer` the same way, on the alerter
                 (`AlertMailer.ts`)
packages/      shared primitives and contracts
  kernel/        identifiers, PersistenceError
  api/           the HttpApi contract (and `SignInGroup`, the one group
                 outside `Authentication`), the control plane's own contract
                 (`AdminApi.ts`), the relay's wire protocol
                 (`Relay.ts`) and presence (`Presence.ts`), the
                 canary's report and runs, and the API a canary serves
                 them through (`Canary.ts`, with `mayHaveStopped`, the
                 rule the control plane and the notifier both say it
                 by), and the client the admin and notifier Workers read
                 a canary with, and the admin Worker runs it with
                 (`CanaryClient.ts`: its two settings, bounded calls, its
                 failures in the admin contract's words). Of signatures:
                 the sources' overview (`Sources.ts`), routing whose
                 `verify` the registry refuses (`SourcesVerify.ts`), a
                 request's verdict typed (`Verdicts.ts`), checking again
                 (`CheckAgain.ts`) and a test event (`TestEvents.ts`). A
                 request's timeline (`Timeline.ts`, `TimelineGroup` in
                 `Api.ts`): the delivery context's, its verdicts' checks
                 typed; an attempt whole is that context's `AttemptDetail`
                 as it is. The requests list's `fields`, one query
                 parameter of paths separated by commas, read by the API
                 Worker after access and refused as `InvalidField` (400)
                 with why (`RequestFields.ts`), as `dh` reads `--field`;
                 and its `q`, a search read the same way and refused as
                 `InvalidSearch` (400) naming the term (`RequestSearch.ts`),
                 as `dh` reads `--search`; the page then says how far it
                 searched (`searched`, `Verdicts.ts`). The admin API has
                 neither, and never will: both read bodies
  testing/       it.effect for bun:test, and `CryptoAtOnce`, WebCrypto's
                 answers at once for a test that moves the clock
  fixtures/      test events as data, by provider and event, built with
                 fresh identifiers (`Fixtures.ts`): what `dh trigger` and
                 the dashboard send, and the server signs
  docs-kit/      docs from Markdown on Effect UI: compiled to a manifest at
                 build time, rendered with replaceable views. Knows nothing
                 of Durablehooks, so it can become a package of its own
alchemy.run.ts the one stack that wires every Worker
bootstrap/     the bootstrap stack (`bootstrap.run.ts`, `bun run bootstrap`):
               what `prod` is deployed into and cannot make for itself, run
               by hand: the operators' list, the secrets keys
               (`src/SecretsKey.ts`, one per keyring line, each kept by
               `src/KeptKey.ts`: generated once, or restored from its
               offline copy after `src/Restore.ts` checks it; never
               adopted but in a restore; `bun run bootstrap:key`, `key.ts`,
               prints the offline copy), CI's
               Cloudflare token and its permissions
               (`src/CiDeployToken.ts`), the GitHub environment CI
               deploys from, and the Slack app's token on it
               (`src/SlackInputs.ts`; the channels are chosen in the
               control plane). Beside it, Acme's own
               (`acme.run.ts`, `bun run bootstrap:acme`, run with the
               profile of Acme's account): the token Acme's CI deploys
               with (`src/AcmeCiToken.ts`), the report token, the `acme`
               environment and what is in it, and the canary's two
               settings on `production`, from four things it is told
               (`src/AcmeSettings.ts`). Its own package, which nothing
               imports
acme/          Acme, the canary: a customer of the hosted service, as a
               stack of its own (`acme.run.ts`) deployed into another
               account by `.github/workflows/acme.yml`. When asked to (a
               run, `POST /runs`) it sends webhooks to its environment;
               it receives the deliveries, and each minute checks each
               event against what it expected and what the API says, a
               verified and a forged webhook among them
               (`scenarios/Verified.ts`, `Forged.ts`); the control plane
               shows its report, and it tells a Slack channel what
               changes. Its own
               package, which nothing imports, and which imports nothing of
               ours but `@durablehooks/api/Canary` (`acme/README.md`)
durablehooks.config.ts  the routing this checkout develops against
t3.json        T3 Code's project file: leaves `repos/` out of the project
.mcp.json      the Effect UI devtools' MCP server, for agents (`bun run devtools`)
scripts/       sync-repos.ts, release.ts (stages dh and marks the version
               with a GitHub release and tag dh-v<version>), stage/ (bun
               stage, where a maintainer approves it with npm and 2FA)
patches/       bun patches of Alchemy (`patchedDependencies` in
               `package.json`), each keyed to the exact version the catalog
               pins, so a new Alchemy needs each made again with
               `bun patch`. `@alchemy.run/cloudflare-runtime`'s: the local
               D1 simulator waits up to five seconds for another workerd
               process's lock on its SQLite file, as D1 never reports one
               (`test/integration/local-d1.test.ts` fails without it, and on
               a runtime the patch no longer reaches), and the local Worker
               proxy says why it answered a 502. `@alchemy.run/cloudflare`'s:
               `ALCHEMY_DEV_PORT` moves where Workers with no port of their
               own are served (a block per integration lane, `run.ts`);
               `ALCHEMY_DEV_BUNDLE_CACHE` builds each Worker once, with no
               watcher, and keeps it under a key of everything that decides
               it (`test/support/BundleCache.ts`); and each local Worker is
               named, for that 502. Only the D1 patch has a test: without
               the other two the tests still pass, slower (every Worker
               waits out a held port, every stack bundles anew), so after an
               upgrade see that a lane deploys in about two seconds with
               the bundles warm
test/integration/  integration tests: the stack in-process, the typed
               client, in lanes. `Lanes.ts` says which files share a stack
               and its settings; `run.ts` (`bun run test:integration`)
               starts a `bun test` per lane, side by side; `preload.ts` sets
               up a lane, holds each test to `Budget.ts` and removes what
               the lane left; `Stack.ts` is the lane's stack and the calls
               tests share; `ObjectProbe.ts` and `UsageProbe.ts` are Workers
               for the tests alone, which reach an object past the API;
               `KnownGap.ts` an expected failure; `timings.json` each
               lane's last time, for CI
test/support/  shared by the integration and end-to-end layers: what a
               stage leaves in `.alchemy/` (`StageFiles.ts`), and where
               stacks under test keep their Workers' bundles
               (`BundleCache.ts`)
test/lint/     the `tests` lint plugin, loaded from `bunfig.toml`:
               `tests/no-waiting` (Conventions, "Tests")
e2e/           end-to-end tests from outside: the journeys, each a promise
               a person would notice broken (`e2e/README.md`, "The
               journeys"), the harness that runs them, and Acme
               (`e2e/acme.ts`), the outside world: a provider that sends
               webhooks and an app that receives them. Its own package,
               importing nothing of ours
repos/         vendored reference source (read-only, gitignored)
```

Inside a context: `src/domain/` holds aggregates, value objects, events and
identifiers; `src/application/` holds ports and the use-case services.

Inside `apps/web/src`:

```
ui/        the component library: one file per component, imported as
           `#ui/<name>`. Presentational only: it knows nothing of webhooks
lib/       `cn`, which every class is written through (`#lib/cn`),
           `format`, how numbers and times are written (`#lib/format`),
           and `selection`, which row of a list J and K move to
           (`#lib/selection`)
styles/    `tokens.css` (the colours, radii and shadows) and `main.css`
           (Tailwind, themed from the tokens): the one stylesheet
app/       the dashboard, a single-page app on the API contract
admin/     the control plane, a single-page app on the admin contract,
           served by the admin Worker on its own origin
site/      the public site: pages rendered to HTML on the server, no script
worker/    the Worker: serves the site and the dashboard's document, and
           forwards the API's paths
Head.ts    what the site's, the docs' and the dashboard's documents load:
           the stylesheet, the font, the icon (the control plane's
           document, `apps/admin/src/AdminShell.ts`, keeps in step with it
           by hand)
Build.ts   builds into two directories: the stylesheet, the dashboard's
           script, and the docs' script and search index into `dist/`, for
           the web Worker, and the control plane's script and the
           stylesheet into `dist-admin/`, for the admin Worker; and the
           docs' manifest into `generated/` (gitignored)
DevTools.ts  the switch for Effect UI's devtools, in development only
Analytics.ts the switch for the dashboard's product analytics and errors
           (PostHog): the project's token and host, the path the web
           Worker passes on, the Commands left out. Off unless
           `DURABLEHOOKS_POSTHOG_KEY` is set
```

Inside the dashboard (`src/app`): `pages/` has one component per screen, in
folders that follow the address; `queries/` the reads, one `Query` each;
`services/` the things it talks to (the API client, the sign-in
system's endpoints, `Watcher`, the environment's socket that says what
changed, and `WebAuthn`, the browser's passkey sheet), and `Analytics`,
product analytics (below); `domain/` pure helpers (`WatchRules.ts` is what the socket's
frames and closes lead to, and every timing of how fresh the screens are
kept; `Local.ts` is whose a local environment is, how its machine stands,
and every command Get started prints to connect one;
`Setup.ts` Get started's steps and when each is done; `AgentPrompt.ts`
the prompt it copies;
`DestinationHealth.ts` how a destination stands on the Overview, below);
`components/` what
screens share that knows about webhooks (a delivery's status,
`ConnectMachine.ts`'s panel for a machine gone offline, `ConnectForm.ts`,
which connects a source to a destination, and `EnvironmentShell.ts`, the
frame around an environment's screens);
`routes.ts` every address. A command lives in the file of the screen that
runs it.

Saved views: "Save view", last in the filter bar of Requests and
Deliveries (`components/SaveView.ts`, the `SaveView` Command), saves the
list as narrowed, what `domain/SavedViews.ts` (`searchOf`) keeps of its
address, and is disabled at the list's defaults. The sidebar's "Saved
views" section (`components/SavedViewsNav.ts`, drawn by `EnvironmentPage`
under the screens) lists the person's own (`ListSavedViews`, tagged
`SavedViewsTag`, which `SaveView`, `RenameSavedView`, `UpdateSavedView`
and `RemoveSavedView` invalidate) as links to `routeOf` their view, marked
current by `isCurrent` at any page; each has a menu: Rename, "Update to
the current filters" (on its own list narrowed otherwise, `canUpdate`)
and Remove, asked first. They are not in the change log: nothing pushes
them. Only a Command's name and its ending message's tag reach analytics,
never a view's name.

An environment's screens are drawn in one frame (`EnvironmentPage.ts`, on
`#ui/sidebar`): a bar across the whole top of the window, starting with
the mark and the workspace and environment switchers in a row, slashes
between them (then how a local environment's machine stands), with the
search and the screen's "Live" at its end (on a stack with sign-in off,
`local` alone in the switchers' place, "Sign-in off" on hover,
`data-slot=stack-environment`, and its machine said only once one has
connected), and under it a sidebar down the left with the screens (Get started until a
delivery is first delivered, Overview, Requests, Deliveries with what is
failed now, Issues, Connections), and at its foot Settings, Docs and the
account menu. From `md` up the bar stays at the top as the page scrolls,
and the sidebar and a list's panel (`#ui/split`) stay under it. The
search takes a request's or a delivery's identifier, which opens that
request beside the Requests list (`request`), and anything else as a
search of bodies and headers, which opens Requests with it (`q`, keeping
the list's other filters when Requests is shown, `requests` prop). ⌘K or
Ctrl+K focuses it from anywhere, the one shortcut that works wherever
focus is (`PressedSearch`). `EnvironmentShell.ts` keeps the menus, the find box and the folded
sidebar's state, and takes the links, the "Live" and the screen from the
page in slots, since the page knows the route and reads the counts.
Below `md` the bar wraps: the mark, the switchers, "Live" and a menu
button on its first line, the machine's status and the search each on a
line of their own (`shellBarRow`), and the sidebar opens under it from
the menu button, closing at the next address. Screens beside the sidebar run
the content's width (`Page`'s `width: "full"`); Settings keeps a readable
width (`"readable"`). `Page` with no width is the centred column, for a
screen with the window to itself; no screen uses it today (the way in is
drawn with `#ui/centered`).

Get started (`pages/setup/SetupPage.ts`, `/env/:id/setup`) takes a new
environment to its first delivery, as steps on `#ui/steps`
(`domain/Setup.ts`): **Send a webhook** (a `curl` to `<ingest>/hello`, a
test event to `hello`, or a provider's address and where it goes there,
the preset's `addressAt`; which is the address's `way` and `provider`),
**Send it to your app** (`components/ConnectForm.ts`: a URL, connected
with `api.routing.connect` to a destination it names, `app` or the one
already at that URL; then the newest request, if it is that source's
and has no delivery yet, is replayed, never a held one), on a member's own local
environment **Start listening** (the `dh` commands of `Local.steps`, done
when the machine is online; with sign-in off only once routing sends
through one), **See it delivered**, and **Next** (the source's screen,
alerts, and the team where mail is on). A step is done from the newest
request, routing (whether it connects that request's source) and the
newest delivery delivered (each a list of one),
says what it came to with one quiet action that opens it again (the
Model's `reopened`), and nothing is drawn of a step not yet reached. The
head's **Copy agent prompt** copies `AgentPrompt.build`: the address, the
docs and the verify snippets, never a secret, a key or a token.
`EnvironmentPage` reads one delivered delivery to know whether the
sidebar still shows Get started, and once one is it keeps that for good;
after that the screen is the Get started link at the end of Settings' side
list, and Settings is marked current on it. `HomePage` opens Get started
for an environment with no request, and the Overview otherwise; the
Overview of an environment with no request is a card linking to it.

The Overview (`pages/overview/OverviewPage.ts`) says what is wrong
first: a banner (`#ui/attention`, `AttentionBanner`, which an issue will
be one more action of) for each destination that needs a person, by
`domain/DestinationHealth.ts`'s rule: **Failing** (deliveries retrying,
its last attempt not a success), then **Failed** (deliveries failed in
the window); more than two are one banner. Each says what it last
answered, how many wait and when the next attempt is, and links to the
Deliveries list narrowed to it and `pending` or `failed`. A source with no
secret, or failing every check, has its banner between the two. Where
billing is on, the workspace's usage has one from `near` its allowance
on (`domain/Usage.ts`, `bannerOf`; `GetWorkspaceUsage`, read with the
`workspaceId` prop): billable deliveries used of it this month and **View
usage**, to Settings' Usage, after every other banner, and first of all,
destructive, once webhooks are `refused`; nothing with billing off or a
read that failed. Each
figure is a label, a value and at most one line under it, a comparison or
the one number that qualifies it, and nothing when there is nothing to
say. Delivered is a share of everything settled in the window and
everything pending now, never 100% while something waits; Failed says how
many are retrying. The chart's series are the counts' (delivered, failed
by slot): they cannot say what is retrying per slot, so it draws none.
Destinations and Sources are health tables: a destination's name (where
it goes is Connections'), its state, its last response with the next try
under it, and delivered of its total; a source's count, its verification
(Not verified · Set up, Verified, Held N, No secret, Not in routing) and
its share delivered. What a destination waits on comes from the
activity's `retrying`, `nextAttemptAt` and `lastAttempt`
(docs/definition.md, "Counts"); routing is read only on the person's own
local environment, for whether it sends anything through a machine.

Requests and Deliveries open a row's request in a panel beside the list
(`#ui/split`), so a person reads one and stays where they were. The panel
is `pages/requests/RequestPage.ts` itself, drawn with `layout: "panel"`:
the same queries, Commands, keys, `data-slot`s and rules as the request's
own page (`layout: "page"`, at `Request`, which stays for links, sharing
and "Open on its own page"), laid out narrower: a bar with the
identifier, its own page and a close (which it emits as `Closed`), then
a compact head with the page's facts, and the same timeline (drawn as on
a phone, with no axis), what is chosen on it (the Verify stage's detail
whole, Test a secret included) and the body and headers.
Which request is open is the list's address (`request` in the search of
both routes), so a link opens both, Back closes it, and paging and
filters keep it; the list's own read leaves it out (`listArgs`), and
`EnvironmentPage` keys a screen by its path, so opening, moving and
closing the panel read only that request (`GetRequest`, `GetTimeline`,
under the same tags and `requestOwn` as the page) and never the list
again. What is chosen on the panel's timeline is its Model's (`picked`),
not the address, which is the list's: "Open on its own page" carries it
as `?step=` or `?attempt=`. The panel is keyed by
the request, so another row is a fresh one. A row's link keeps the
list-and-panel address for a new tab, and a plain click opens it with a
quiet `patchSearch` push (`opensHere` in `#ui/table`; a followed link
would scroll to the top). J and K (`HtmlSubscription.shortcuts`, so not
in a field or behind a dialog, and only while focus is in the list or the
panel: the screen's `keys`, set by `focusin` and `focusout` on the
`Split` that are not `within` it, and by a row's click, since Safari does
not focus a clicked link; WCAG 2.1.4, a letter is never a shortcut
elsewhere; the canary's events do the same) move to the next and previous row by
focusing its link (`HtmlCommand.Focus` on a ref per row: focus scrolls it
into view and Enter opens it), and move an open panel with it, replacing
the history entry; Esc closes it, back on its row. A Deliveries row is a
delivery, so two rows may open one request: the row last moved to or
opened is the screen's `cursor`, and `#lib/selection` tells them apart.
From `lg` up the panel sits beside the list and scrolls on its own;
below, it takes the content's width and the list is hidden until it is
closed.

A Requests row is named by its request's event type when it has one
(`data-slot=event-type`, its method and path faint beside it), and by its
method and path otherwise; a request's panel and page are titled with it
too. Beside it a row is marked only for a verdict delivered anyway (failed
in report mode; never verified, which is the usual) and for a test event;
a held one says `Held` once, in its Deliveries column
(`data-slot=held`), and is not marked beside its name. Its identifier and
size are the request's own page's.
**Columns** (`components/Columns.ts`, on `#ui/popover`), in the
filter bar's actions, shows up to three paths into each JSON body as
columns of the list: a small form read on submit adds one, a × removes
one, and it tells the screen only the columns chosen now (`Chose`). They
are the address's `columns` (`domain/Columns.ts`: comma-separated, read
leniently, at most three), so a link shows them; `ListRequests` sends
them as the API's `fields`, and the object reads them for the page's rows
only (docs/definition.md, "Payload columns"). The API answers each
value as JSON text; a cell shows it by the delivery context's
`FieldPath.shown` (`Columns.cell`), which `dh requests list --field`
shares: a string without its quotes, JSON's `null` faint and apart from
the `—` of nothing at the path, an object or array as JSON in monospace.

The filter bar's search field on Requests (`FilterSearch`) is the
address's `q`, the same search the strip opens: `ListRequests` sends it
as the API's `q`. Under the bar the terms are said back as the delivery
context's parser reads them (`data-slot=search-terms`), and a search the
API refused says why there (`data-slot=search-error`, the 400's message,
a `refused` `Failure`), with "Nothing was searched" in the list. A search
reads so many requests a call, so a page may stop short of a page of
matches with more to search (`stoppedShort`: `searched.until` is not the
last row): it says "Searched the newest 2,000 requests" (or "2,000 more")
with **Search older**, which goes on from `next`, in place of the pager's
Older, and an empty one says "No match in the newest 2,000 requests". The
panel's body does not highlight what a search matched.

Product analytics and errors go to PostHog, from the dashboard only
(never the site, the docs or the control plane). `App.ts` alone tells the
`Analytics` service anything: each page shown (`RecordPage`, the route's
name and pattern, never its search) and who is looking (`Identify`, the
user id only; `Forget` on signing out; nothing with sign-in off). No
page is told before who is looking is answered, since a browser keeps
the last person identified: the first page goes with `Identify` or
`Forget`, in the one Command, after it. Command
runs and defects are not told by any screen: `PostHogLayer.ts` reads
them from Effect UI's message log (`services/AnalyticsLog.ts`), beside
the devtools, as a Command's name and the tag of the message it ended
with, and a defect's type, scrubbed message and stack. What may be sent
is in `domain/Analytics.ts`, and `sanitize` there is the SDK's
`before_send`: no address keeps its query, an address of the
dashboard's leaves as its route's pattern (`/app/env/:environmentId`),
since a path holds identifiers and names a person chose (a source's, an
invitation's), and the page's title, which the SDK adds and which may be
either, is left out. `main.ts` loads `PostHogLayer.ts`, and with it
`posthog-js/no-external`, only in a script built with a token; otherwise
it provides `Analytics.none`, as the tests do.

Issues (`pages/issues/IssuesPage.ts`, `/env/:id/issues`): "Issues" in the
sidebar after Deliveries, with how many are open or acknowledged now as a
destructive badge (`EnvironmentPage`'s `issues` query, held with the
screens). The screen lists them newest first, narrowed by State in the
address (`state`, `live` when it says nothing: open and acknowledged;
`all` for none), and opens one in a panel beside the list (`?issue=`,
`#ui/split`, J/K/Esc as on Requests), read with `GetIssue`: how it stands,
Acknowledge and Resolve (`AcknowledgeIssue`, `ResolveIssue`, each with
`pushed`/`unlessPushed`), the last response, which is the link to the
request that failed, in Requests' panel, with when, and a link to the
destination's deliveries.
What an issue is said as is `domain/Issues.ts` (a kind in the timeline's
and the Overview's words: "503 Service Unavailable", "Timed out", "Could
not connect"). The list, the sidebar's count and the Overview's banners
read `ListIssues` (`IssuesTag`); the sidebar and the Overview read one
entry (`liveArgs`: every live issue, a hundred), and a failing
destination's banner on the Overview offers "Open issue" for its live
issue (`Issues.issueFor`, an open one before an acknowledged one).

Of signatures (docs/signatures.md, "The dashboard"): a source has a screen
of its own, `pages/sources/SourcePage.ts` (`/env/:id/sources/:source`,
under Connections in the sidebar), with a section per thing a person does there,
each a component that keeps what was done to itself
(`SecretSection.ts`, `TestEventSection.ts`, `CheckHeldSection.ts`), and
no command under any of them: the commands that do from `dh` what its
buttons do are one folded `CLI` disclosure at its foot
(`components/CliCommands.ts`, at most one a screen). A
request's Verify stage (on its page, and in the panel beside a list) has
what was the Verification card, Test a secret included (`TrySecret.ts`).
Connections (`pages/connections/ConnectionsPage.ts`) leads with routing:
its head has the version (which counts every change, applied or
connected), `dh apply` to copy, and **Add destination**, a dialog
holding Get started's `components/ConnectForm.ts` with a source to type;
which dialog is open, and its fixed source, are the screen's Model, and
the routing it changed comes back by push or by what the form's Command
invalidates. On a member's own local environment on a hosted stack the
destination is added `via: "listen"`, by Get started's rule
(`Setup.viaOf`, which `EnvironmentPage` hands the screen as `via`). Then
**Where webhooks go**, a map drawn with `#ui/route-map` (each source,
each destination, a line per connection; its sides and words in
`domain/RoutingMap.ts`), each source with its day's count, each
destination with its health, how much was delivered and its last answer,
read off the day's activity (`GetActivity`, `domain/DestinationHealth.ts`,
the Overview's rule and words), a route to one that needs a person red
and dashed. The map is the day's numbers and the routes, and offers
nothing to do: the tables under it say only what it does not, beside what
acts on it. The Sources table has each source's address, its standing
(`SourceSetup.standing`, which the Overview's table says too) and its
secret, with what puts it right beside them. A source that sent webhooks
and that routing does not name is on the map, faint, and its row offers
**Connect**: the same dialog, its source fixed. The Destinations table
has no health: a row is its name, its address under it (and `via dh
listen` or a timeout of its own), and its signing secret
(`connections/DestinationSecret.ts`: reveal, roll); a destination added
here, or with a connection to it added here, that a config file does not
have yet is marked **Not in config** (`domain/NotInConfig.ts`: routing's
`added`, and only where routing also holds something not added, so an
environment built only in the dashboard has no file to be behind and
shows nothing; each connection on its destination's row), with **Add to
config** (`connections/AddToConfig.ts`: the lines to add to
`destinations` and `connections` and `dh apply`, from
`domain/RoutingCommands.ts`). Changing and removing a destination or a
connection are the config file's. Under the table,
folded, "Verify in your code"
(`VerifyInCode.ts`, with what a delivery carries and a link to the docs
page that shows the same snippets). What a
verdict is said as is `domain/Verdict.ts` (the mark, the headline, each
step, the reason and what to do), what a source is said as and the steps
that connect its provider `domain/SourceSetup.ts`, what checking again did
`domain/CheckAgain.ts`, the choices of how long to keep a rolled secret
`domain/Rolling.ts`, the snippets `domain/VerifySnippets.ts` (which the
public docs show word for word), every command printed about
signatures `domain/SignatureCommands.ts`, and about routing
`domain/RoutingCommands.ts`. `components/Verification.ts`
draws a verdict's mark and a check's steps; `components/Copyable.ts` a
command to copy. Reads of a source's state, a request's verdict and the
secrets (`GetSources`, `ListSecrets`) carry `VerificationTag`, which a
secret's or a check's row in the change log invalidates.

**Edit and send**, beside Replay on a request's page and in the panel,
is `pages/requests/EditAndSend.ts`: a dialog with the stored body (text,
up to 256 KiB, `domain/EditAndSend.ts`) and the headers the receiver
reads, as `name: value` lines, prefilled, leaving out what the source's
scheme makes (every header its check reads, routing's scheme now and the
one the request was checked as), ours and those of one hop. Its Command,
`SendEdited`, sends what the form held on submit to the test-event
endpoint, so the server signs it and it is received as a test: no new
server capability, and not a replay. The body goes from the submit
message into the Command, never into the Model (whether it is open, and
the last error). Once sent, `RequestPage` opens the new request: its page
(`Router.push`), or, in the panel, `Opened`, which the Requests and
Deliveries lists turn into `?request=`. A body it cannot edit offers
Replay (`ReplayInstead`), never for a held request.

A request's page is led by its timeline (docs/timeline.md):
`pages/requests/RequestPage.ts` draws its head, which says each fact once
(the title, its source and Test as badges, and one line of facts: the
method and path, its size, when it arrived), then the timeline's card
(`components/Timeline.ts`): a row per stage, its name and its state in a
word (`Verified`, `Held`, `Routed`, `Skipped`), and a lane per delivery.
There is no strip of stages above it: a stage is chosen by its row, an
attempt by its bar, and a request with no delivery has a Deliver row that
says `Skipped` in the place of its lanes. Then what is chosen on it, which
says why: a stage's detail (Verify: the verdict, every check step by
step, Check again and Set secret; Route: where routing sent it) or an
attempt's
(`components/AttemptDetail.ts`, with Replay for its delivery, and while
it is pending **Cancel delivery**, asked first, which the Route stage's
detail also offers beside a delivery not yet attempted; a cancelled lane
never attempted has Replay at its mark), then the
body and headers. What is chosen is in the address (`?step=`,
`?attempt=`, set with `Router.patchSearch`, history replaced), or in the
panel beside a list its own Model's (`pickedOf`); nothing chosen is
`Timeline.choiceOf`'s default. `GetTimeline` carries
`RequestTag`, and a change about this request reads its entry
(`requestOwn`); `GetAttempt` is read only for the
attempt chosen, `ListMembers` only to name a member who replayed or
checked again. Where each moment goes is `domain/TimelineAxis.ts` (pure:
the place of a moment as breaks and a share of what stretches, written as
CSS the browser fits to the card, so nothing is measured; runs of
attempts that failed alike folded into one bar when the lanes do not fit
`TimelineAxis.room`), and every sentence and each stage's and lane's
word `domain/Timeline.ts`. The drawing's pieces are `#ui/track`; its
legend, **Folded time**, is drawn only where a wait was folded. The
countdown to a next attempt is `RequestPage`'s `Ticked`, a second at a time only while a lane has a
`Next` step, and the devtools leave it out.

The way in (`pages/signin/`) is what `App.ts` shows anyone signed out, at
any address. `SignInPage.ts` asks how the deployment signs people in
(`GetSignInMethods`, `GET /v1/sign-in`) and shows one step at a time
(`domain/WayIn.ts`): the form (`SignInForm.ts`), and with mail on the code
that confirms an address (`confirm/`), asking for a reset
(`forgot-password/`) and the code with a new password (`reset-password/`).
Each step is a component of its own with its own Commands, and asks the
way in for the next step (`RequestedStep`); the way in decides where that
is. On its own addresses (`/`, `/sign-in`, `/sign-up`, `/sign-in/*`) each
step has an address, the address a code went to in its search; anywhere
else (`/device?user_code=...`, an environment's page) the address is left
alone and the step is the way in's Model, so once signed in the person is
where they were going. `Fields.ts` is what the steps draw alike (the code's
field, the alert and status lines). With mail off it is the form alone,
as it was before mail, and so it is when `GetSignInMethods` could not be
read; a step only mail carries shows Loading until it is answered. The
code's step sends the password the account is to have: the way in
carries the one just typed (signing up, or signing in unconfirmed) in
its Model as `Redacted` (`carried`, for that address only; a Model with
a `Redacted` is never restored), and where it has none (a reload, a link)
the step asks for it, saying the account will have it. A passkey is a part of the form: where
`GET /v1/sign-in` says `passkeys` and the browser can use one
(`GetPasskeySupport`, asked only then), signing in (not sign-up, not a
code's step) offers "Sign in with a passkey" below the password, which
runs `SignInWithPasskey`: the challenge, the browser's sheet
(`services/WebAuthn.ts`, on `@simplewebauthn/browser`) and the answer
sent back, in one Command, so what the browser answers is never a
message, a Model or a prop. Its failures are worded in `WayIn.ts`
(`passkeySheetEnded`, `passkeyRefusal`); a sheet closed, timed out or
with nothing for this site are one gentle line, since a browser tells a
page none of them apart. Two links name an address, and with mail
the form shows it filled in and read-only (`fixedEmail`, from
`fixedEmailOf`), with "Use a different address", which goes to the way
in's own form and leaves the link behind: an invitation's
(`/invitations/<id>?email=`, where the form starts on making an account
and says only that they were invited) and the sign-up an operator mailed
(`/sign-up?email=`).

Invitations (only with mail): Settings' Members (`SettingsPage.ts`) reads
the viewer's role off `ListMembers` (`domain/Invitations.ts`, `roleOf`)
and, for an owner or an admin, draws `InvitationsSection.ts` around the
members' table (its `members` slot): the form that invites with a role
they may give (a native `select`, read on submit), what each answer
means, and the pending list with Send again and Revoke (asked first).
`App.ts` shows anyone signed in at `/invitations/<id>`
`pages/invitations/InvitationPage.ts`: Accept (to the workspace's first
environment) and Decline, each ended state in words, and for any other
account "There is no invitation here for this account" with Sign out,
which leaves the address as it is so the way in shows at the same link.
With mail off it is the page that is not there.

Passkeys in Settings: where the deployment offers them, the side list of
`SettingsPage.ts` has "Your account", apart from the environment's and the
workspace's sections, with Passkeys (`?section=passkeys`,
`PasskeysSection.ts`): the person's own passkeys (`ListPasskeys`, tagged
`PasskeysTag`; name, when added, and "Can sync" or "One device only" from
the plugin's `deviceType`, never `backedUp`, which it does not keep up to
date), "Add a passkey" with an optional name (empty, it is named for the
browser and system, `domain/Passkey.ts`, `deviceName`), Rename, and Remove
after a question that says the password still works. Adding runs the
options, the browser's sheet and the passkey made in one Command
(`AddPasskey`). A session over a day old is refused one
(`SESSION_NOT_FRESH`): the section says "Sign in again to add a passkey"
and signs out, which leaves the address, so the way in returns the person
here. A browser that cannot make one is not offered to, and not told why.
Only an answer of `GetSignInMethods` that says off hides Passkeys and the
invitations; a read that failed is one line beside the sections with Try
again (`ReadSettingsAgain`, which invalidates `SignInMethodsTag` and
`UsageTag`).

Usage in Settings: where billing is on (`GetWorkspaceUsage`, the
workspace's `GET /v1/workspaces/:id/usage`, tagged `UsageTag` and read
each minute, since nothing pushes it), the workspace's sections have
Usage (`?section=usage`, `UsageSection.ts`, a view function of the
answer Settings read): the plan's name as the head's badge and the
period's days in UTC as its meta; billable deliveries of the allowance on
`#ui/gauge`, why a delivery is the unit in an `InfoTip`, and a badge from
`near` on (`Near limit`, `Limit reached`, `Refused until 1 Jan`); history
kept and the environments, members and retries allowed; and each
environment's billable deliveries and share. It offers nothing to buy.
`{ billing: false }` lists no Usage, and its address shows General; a
read that failed is the same one line as the sign-in methods', with Try
again. Its words are `domain/Usage.ts`, which the Overview shares.

Inside the control plane (`src/admin`): laid out as the dashboard is.
`App.ts` asks who is looking (`GetViewer`, `GET /v1/operator`) and shows
the way in, the way out for an account that is not an operator's, or
`pages/ControlPlane.ts`: the layout, on the dashboard's `#ui/sidebar`,
and the screen the address names. The bar across the top has the mark
with "Control plane" in the solid badge, so it is never taken for a
tenant's dashboard, and the find at its end; the sidebar under it has the
screens in groups (`sections`: Overview;
Directory, which is Workspaces, People and Sign-up; Service, which is
Canary, Log, Secrets key and Operators), Settings at its foot, and under
it the operator's address and Sign out. Below `md` the bar wraps and the
sidebar folds as the dashboard's do
(`navOpenAt`, closed at the next address). Lists, the Overview and detail
screens run the full width (`Page`'s `"full"`); Sign-up, Secrets key and
Settings keep a readable one. It opens on
`pages/overview/OverviewPage.ts` at `/`: first what needs an operator
(`domain/Attention.ts`: the canary stopped, by `mayHaveStopped`, or with
scenarios wrong; workspaces among the most failing with at least 10
failed and 5% of what settled; a canary that cannot be read; reports not
recorded; environments suspended), each an `AttentionBanner` linking to
the screen that deals with it, or "Nothing needs attention." once both
reads have answered and nothing does. It reads the canary's report
(`GetCanary`) for that alone, apart from usage. Then every tenant's usage
over a
window in the address (figures against the window before, a chart, the
directory's sizes, the busiest and most failing workspaces, each left out
when the window has nothing to rank, storage, reports not recorded), from
the ledger, a few minutes behind. Usage is
always a read of its own beside the directory's
(`queries/GetUsageOverview.ts`, `ListWorkspacesUsage`, `RankWorkspaces`,
`GetWorkspaceUsage`, `GetEnvironmentUsage`, tagged `UsageTag`, read again
each minute), so a screen draws from the directory and gains its numbers,
and says so in one line when they cannot be read. The strip's find reads
what was pasted as `Schema.Redacted`, reads it with `FindQuery.read` (the
server's own reading), refuses an API key's secret where it was typed, and
opens anything else at `/find?q=` with only what it was read as
(`FindQuery.sent`: of an ingest URL its path to the slug, never its
query), on a screen (`pages/find/FindPage.ts`) that reads the address's
text the same way before asking, and goes straight to one thing found,
replacing itself in the history, or lists several by kind. `services/`
holds the admin contract's client,
the sign-in endpoints the admin origin passes on (a passkey's two among
them, whose refusals it reads as `PasskeyRefused`), `WebAuthn` (the
browser's sheet, signing in only), and `Failure`. The way in
(`pages/signin/SignInPage.ts`) offers "Sign in with a passkey" where
`GET /v1/operator-sign-in` says so and the browser can, and says of a
tenant's passkey exactly what it says of one that did not verify;
`components/` holds `Problem` (a list that could not be read, with a
retry where nothing answered), `ReasonDialog` (the question before a
change: what will and will not happen, the reason the log keeps, and for
what cannot be undone a word to type before it can be confirmed),
`Marks`
(Suspended, Disabled), `Delivery` (a delivery's status and last
response, said apart from the dashboard's), `History` (a detail
screen's own rows of the operator log, from `ListLog` narrowed to its
target, which carries `LogTag`, so a change made there shows at once) and
`Usage` (a window's figures, its chart, a database against its limit, a
table of workspaces by usage); `domain/Usage.ts` usage in words: a meter
read out of the ledger's record (missing is zero), the share failed, a
figure against the window before (never a percentage of nothing), a
window's words; `domain/Actions.ts` the
operator log in words, each action named and never claimed as done, and
where its target's screen is; `domain/People.ts` "last active", said no
more precisely than it is known. A list's detail screens are under its
folder (`workspaces/WorkspacePage.ts`, `people/PersonPage.ts`), an
environment is `environments/EnvironmentPage.ts`, and `sidebarItemOf` in
`routes.ts` keeps the list's item current in the sidebar on them. An environment's
deliveries are a query of their own (`ListEnvironmentDeliveries`), a page
at a time and narrowed to a state in the address; the Log's filters
(operator, action, outcome, target) are in its address too, and paging
keeps them. An environment's screen has a **Verification** section, each
source's verification as an operator may see it, read apart
(`GetEnvironmentSources`, said by `domain/Verification.ts`), so the screen
draws without it. Its Usage is the ledger's storage and last report, since
its Activity says what it did; a deleted environment, which has no
Activity, shows its figures and chart over 30 days there too. What the
control plane shares with the dashboard is in the component library: `#ui/chart` (with `chartCeiling`), `#ui/trend` (a
figure's move, an arrow only when it moved), `#ui/gauge` (a share of a
limit), and `Format.storage`.
`pages/secrets-key/SecretsKeyPage.ts` is the secrets key's screen
(**Secrets key** in the sidebar, `/secrets-key`): under **Keys in use**, each version the
environment Worker binds, whether it seals or reads (`Seals`, `Reads`), and its
fingerprint, read through one environment (`GetSecretsKeys`, tagged
`SecretsKeyTag`), with a tooltip on the Fingerprint column naming that
environment and saying to compare it with what `bun run bootstrap:key`
prints, and a version that could not be read said in its row, with what
to do in a tooltip; and **Re-encryption**, empty until a pass is run,
whose **Re-encrypt every environment** asks
with `ReasonDialog` and then walks the directory a page at a time, each
page the `ResealSecrets` Command whose answer starts the next. The pass
(its reason, where the next page starts, the totals) is the Model
(`domain/SecretsKey.ts`, which also says what a finished pass means: an
older version can be retired only after one that found nothing, nothing
unreadable and nobody unasked); a page that fails stops it, and
**Continue** goes on from there. It keeps nothing after Back
(`restore: false`).
`pages/canary/CanaryPage.ts` is the canary's status page
(`GET /v1/canary`), with its list of events below it, narrowed by
`scenario` and `verdict` in the address (wrong by default, `all` for
none), and `pages/canary/CanaryEventPage.ts` one event and its steps. Both
read the report, which is `null` on a deployment with no canary, and then
say so (`NoCanary`) and list nothing. The canary sends only when it is
run, and the status page is where: "Run every scenario" at the top and
"Send one" on each scenario's row (`RunCanary`, `POST /v1/canary/runs`),
one run at a time, disabled with no canary; what a run sent is said under
the title, each event linked to its screen, or why it did not answer. Its
Model holds only the run in flight, what the last came to, and the event
last moved to. An event's row opens it in a panel beside the screen
(`event` in the address), drawn by `CanaryEventPage` with `layout:
"panel"` (each step's accounts under its name), with J, K and Esc as on
the dashboard's Requests; the event keeps its own page. What both screens
share (`NoCanary`, `ReadCanaryAgain`) is in `CanaryShared.ts`, since the
list draws the event's screen. Workspaces and People keep their detail
screens as pages: each is a screen of its own, larger than a panel.
`domain/Canary.ts` is what they say: the verdict line (a scenario nobody
ran in the window is "not run", never wrong), when the canary may have
stopped (five minutes without checking: it checks every minute, while a
long time without sending is only a canary nobody has run), when it was
last run, each hour of a scenario's strip, and what an empty list means.
`components/Verdict.ts` marks a check right, open or wrong. `Failure`
names why the canary could not be read: `unreachable` (a retry) or
`unreadable` (a refused token, or a report from a canary ahead of or
behind this control plane), and `Failure.fromRun` why a run did not
answer, never claiming nothing was sent when that is not known. The texts
of a report, and a run's refusals, are the canary's own sentences and are
shown as they are; only the times beside them are formatted here.

Inside the site (`src/site`): `pages/` has one component per page, and the
home page's sections under `pages/home/`; `components/` what pages share;
`Content.ts` every word and sample the pages show; `Links.ts` where their
links lead; `Render.ts` turns the pages into documents. The docs are pages
of the site too: `Docs.ts` is their navigation and the kit's views drawn
with `#ui/*`, `DocsManifest.ts` the compiled manifest, and
`pages/DocsPage.ts` the kit's layout under the site's header.

### How a webhook moves

1. A sender posts to `/in/<environment>/<source>`. The ingest Worker finds
   the environment from the URL and calls its object.
2. The environment object asks routing where that source goes, and the
   delivery context stores the request with one delivery per destination, in
   one transaction. Then it puts a message per delivery for the dispatcher
   on the queue, nudges the machine listening if any delivery is for a
   machine, and answers the sender. If routing says the source verifies
   (`sources.<name>.verify`), the object first refuses a paused
   environment (`Requests.accepting`, before any secret is decrypted),
   reads the `verify` as a scheme with the signatures context's registry
   (`Verification.schemeOf`), and checks the request against the source's
   secrets in force, its timestamp against the moment it arrived
   (`Verification.check`). The check becomes the delivery context's
   verdict, stored with the request (with its event type, read from its
   headers and body by `EventType.read` in `Requests.receive`, where every
   request is made, a test event's included); one that failed under `enforce` is
   held: given no targets, so no delivery, and ingest answers it 401 with
   a fixed message and no reason. Under `report` it is delivered as any
   other. A secret or the key that cannot be read is no verdict: the call
   fails, and ingest answers 503.
   If it is the environment's first webhook ever taken (a sender's, so
   not a test event, and not held), it also puts `FirstRequest` on the
   notices queue (`Milestones.ts`, docs/notices.md), once for good; a held
   webhook a check again releases is taken then, and may be the first.
3. The dispatcher Worker takes a message, asks the object for the job
   (`claimDelivery`), sends it with `HttpSender`, and reports the outcome
   (`recordAttempt`). A job whose URL is not a public address
   (`DestinationAddress.refusal`, on any deployed stage) is not sent: its
   attempt is recorded `Unreachable` with the reason (`Delivery.notSent`,
   which the meters count as no attempt, `sentNothing`), and retried on
   its schedule like any other. The job goes where the delivery's destination points
   in routing at that moment (the `Destinations` port, which
   `EnvironmentCore.ts` fills from routing), and the attempt records the
   URL. The object settles the delivery if the attempt succeeded. A
   hand-out is signed before it is claimed (`DeliverySigning`, filled from
   the signatures context's `Signing`): ours with the destination's
   secrets, a provider's made fresh for a verified request, and
   `x-durablehooks-verified` (and `x-durablehooks-test` on a test
   event's); never over a header the sender sent but a signature made
   fresh, so a sender's own `webhook-*` that are not a whole Standard
   Webhooks set go as sent and that delivery carries none of ours
   (`DeliveryHeaders.ts`); then the claim is written only over the
   delivery as it was read. A delivery that cannot be signed (the key or a
   secret unreadable) is neither claimed nor sent: `claimDelivery` fails
   with `SigningUnavailable`, the dispatcher hands its message back, and
   the sweep offers it again.
   The first delivery an environment ever delivers, by the dispatcher or
   a machine, is told as `FirstDelivery` on the notices queue, once for
   good.
4. A failed attempt is retried: the delivery stays pending, with `readyAt`
   and `dueAt` at the end of a wait from `RetrySchedule`, and fails only
   when the waits are used up. How many waits there are is its
   destination's `retries` in routing when the wait is decided
   (`RetrySchedule.forDestination`, asked of `Destinations` in `settle`),
   the schedule's when it says nothing; and a wait is the longer of the
   schedule's and what the answer's `Retry-After` asked, up to 24 hours,
   read from the headers the attempt keeps (`RetryAfter.ts`, which marks
   the attempt's `AttemptRecorded` `retryAfter` when it set the wait).
   Nobody may claim it before `readyAt`, so a stray message cannot send a
   retry early.
   Every attempt, the dispatcher's, a machine's and the sweep giving up a
   machine's delivery alike, also counts in its destination's issues, in
   its own transaction (`settle`, `IssueStep.afterAttempt`): a failure
   with no live issue of its kind (the status, `timeout`, `unreachable`)
   opens one, unless the environment is paused; one with a live issue of
   its kind counts in it; a success resolves every live issue of its
   destination. A person acknowledges or resolves one by hand (`Issues`).
   A resolved issue is never opened again (docs/definition.md, "Issues").
   Each issue that opens or is resolved is told, once stored, to alerts
   (`IssueListener`, filled in `EnvironmentCore.ts`): with anyone to tell
   (the members by mail, a webhook), `Alerts.heard` applies the rate rule
   (one opening per destination per 15 minutes; one sooner is held, and
   told on the alarm when the window ends if it is still live; a
   resolving only of an issue whose opening was told), records what it
   told, and hands each alert off on the alerts queue, a message per
   channel, bounded, never failing the attempt. The alerter Worker sends
   it (docs/definition.md, "Alerts").
5. A pending delivery that falls due is queued again, whether its message
   was lost or its retry's wait is over. Every pending delivery has a
   `dueAt`, and the object keeps its one alarm on the earliest of them
   (the `Wakeup` port). When the alarm fires, `Sweep.run` queues what is
   due. A claim holds a delivery for 90 seconds, so a second message for
   it finds nothing to do while the first is being sent. The queue is a
   call outside the object, and claims and attempts land while it is
   waited on, so the sweep stores a requeue only over a delivery still as
   it read it (`saveIfUnchanged`: the same status, claim, `dueAt`,
   `readyAt`, attempts and retries). A claim, an attempt, or a retry
   scheduled meanwhile is kept.
6. A delivery whose destination says `via: "listen"` is never queued: a
   machine running `dh listen` sends it, over the relay's socket
   (docs/relay.md). The nudge is the `Listeners` port, a `Waiting` frame on
   the listener's socket. The machine asks with `Take` and is given the
   oldest one nobody holds and ready less than an hour ago
   (`Deliveries.take`, claimed as `claimDelivery` claims), sends it with
   `HttpSender` and reports `Outcome`, recorded as the machine's attempt.
   When one falls due the sweep nudges again, once per sweep, and fails it
   as `Unreachable` an hour after it was last ready (created, replayed,
   or its environment resumed). It is never retried: its one attempt settles it. An attempt
   is taken only from the sender a delivery belongs to, and only for a
   delivery claimed since its last attempt.
7. A replay (`Replays.replay`, `replayMatching`, `replayRequest`) reopens
   a delivery by hand, whatever its status: pending, ready now, at the
   start of its retry schedule, and told to its sender as a new one is
   (`Announce.ts`). A delivery is one per request and destination, for
   good: a replay is another attempt of it, never a copy. Replaying a
   request also creates a delivery for a destination routing has connected
   since. "Retry" is automatic and "replay" is by hand, in every name.
   A held request has no delivery and is never replayed (`RequestHeld`,
   409): a replay would deliver it round the check. It is checked again
   instead (`verifyRequest`, `verifyRequests`, the delivery context's
   `Rechecks` with the object's judgement): with what routing says of its
   source now and the secrets in force now, its timestamp still read
   against when it arrived. One that passes is verified and given its
   deliveries, where routing sends its source now; one whose source no
   longer verifies, or only reports, is released and delivered; one that
   fails again stays held. The write applies only over a request still
   held, so two checks at once give one set of deliveries, announced as a
   replay's are.
   A pending delivery nobody holds is cancelled by hand
   (`cancelDelivery`, the delivery context's `Cancels`, one at a time
   today and shaped for many, `cancelAll`): written only over the
   delivery as read (`saveIfUnchanged`), it is settled as `cancelled`,
   with no `dueAt` and no claim, a lapsed one taken with it, so a late
   report of that claim is ignored. One
   whose claim is live is refused (`DeliverySending`, 409), one settled
   already too (`DeliverySettled`, 409). It works while paused, opens and
   resolves no issue, counts as neither delivered nor failed, and a
   replay reopens it. Its event is `DeliveryCancelled`, with `by`.
8. A test event (`dh trigger`, **Send test event**, a request's **Edit
   and send**) is a body the caller built (a fixture of
   `packages/fixtures`, a sample, or a stored request's, edited) that the object
   signs with the source's own secrets as its scheme signs, optionally
   with a fault (`TestEvents`), then receives through `receiveIncoming`,
   the path a webhook from ingest takes, marked `test`. A source that does
   not verify gets it unsigned, and refuses a fault. Every delivery of it
   carries `x-durablehooks-test: true` (`ForwardedHeaders.ts`), and no
   other delivery does.
9. An environment an operator suspended is paused, in its own database
   (the delivery context's `PauseRepository`, set and ended by
   `Pauses`). `Requests.receive` refuses
   with `EnvironmentPaused`, which ingest answers 403, and nothing is
   stored. `claim` and `take` hand nothing out, and the sweep queues
   nothing (a retry whose wait is over included), nudges nobody, fails
   nothing and takes back the sweep's wake-up (usage keeps its own, and
   still reports). A replay is stored but told to
   nobody (`Announce.ts`), due at once, so it waits for the pause to end.
   Reads and routing still work, and an attempt already under way is
   recorded. `Pauses.resume` gives a machine's deliveries their hour
   again, sets the wake-up again and nudges the listener, and what waited
   goes out.
10. A deleted environment's object holds only a marker (`goneKey` in
    `EnvironmentCore.ts`), with its last usage as final reports, which
    `purge` put on the usage queue before emptying storage and answers
    every time it is run, and answers every other call with
    `EnvironmentGone`:
    ingest answers it as an unknown address, the API
    as an environment that never existed, the dispatcher drops the message.
11. Each step above that changes something writes its event to the
    environment's change log in the same transaction. When the call that
    wrote it ends, the object sends every watcher's socket (`dh tail`, the
    dashboard) the rows after the sequence that socket was last sent
    (`publish`, docs/relay.md, "Watchers"). And when a listener's socket is
    let in or closes, every watcher is sent `ListenerChanged`, a nudge with
    no sequence, so the dashboard reads presence again at once.
    `RequestReceived` carries a verdict whole and whether it is a test, so
    `dh tail` prints it with no read; `AttemptRecorded` carries the attempt
    as it left the delivery and where it went, so `dh tail` prints each
    attempt from its row, never from the delivery read later, which may
    have moved on; a held request checked again is
    `RequestCheckedAgain`, which `dh tail` prints and which makes the
    dashboard read deliveries and what verification says again;
    `DeliveryCancelled` is printed by `dh tail` from the row; a
    secret set, rolled or removed (`SecretSet`, `SecretRolled`,
    `SecretRemoved`, with the name and last four only) makes the
    dashboard read verification again, and `dh tail` print nothing. An
    issue opened, acknowledged or resolved (`IssueOpened`,
    `IssueAcknowledged`, `IssueResolved`: identifiers, destination, kind,
    counts and who), and every `AttemptRecorded`, make the dashboard read
    its issues again (`IssuesTag`); `dh tail` prints an issue opening and
    being resolved from the row.
    The change log is customer data: a request's timeline reads what only
    the log has (a check made again, a replay and who asked, a retarget, a
    pause ended) from its rows about the request and its deliveries, so
    those rows are kept exactly as long as the request, and any
    retention, export or deletion of requests takes them with it; the log
    is never pruned on a schedule of its own (docs/timeline.md, "Where it
    comes from").
12. Usage is counted in the transactions above (a request stored, a
    delivery created, an attempt recorded, a delivery settled) into the
    hour's row of
    `usage_hours`. After each call that can count, the object asks for
    usage's wake-up within the flush interval (`Metering.counted`, cheap:
    `Alarm.ts` keeps what was asked in memory). When it comes, the alarm
    sends one report on the usage queue (`Metering.report`), and sends
    what is unconfirmed again, further apart, until the meter Worker
    calls `settleUsage` (docs/usage.md). A report names its environment,
    which the object keeps in storage the first time a call carries it.
    The meter Worker takes reports off the queue a hundred at a time,
    records them in the ledger (`Ledger.record`: the environment's
    workspace from the directory the first time, the hours newest version
    wins, the days recomputed) and then settles each environment. A
    report that does not decode, and whatever the queue gives up on, is
    kept in the ledger as a dead letter. When an operator deletes an
    environment, the admin Worker stores its workspace in the ledger
    before the directory's row goes, and records the final reports the
    purge answers before the delete counts as done (the meter records the
    same reports from the queue; the second changes nothing). A held
    webhook is counted on `requests_rejected` alone, not `requests` or
    `request_bytes`, until it is released, when it counts on those and
    its deliveries on `deliveries`, which counts every delivery created
    (received, released, or made by a replay for a destination connected
    since), never one reopened or retried, and on `billable`, the unit
    plans are priced in (docs/billing.md), in the same upsert: a webhook
    counts its deliveries, or one with none, times its body's 64 KiB
    chunks (`Billable.ts` in the usage context); a test event's request and
    deliveries are on no meter, and its attempts are counted as any.
    The meter may tell each environment its terms with the settle
    (`settleUsage(hours, terms)`, docs/billing.md): the object keeps the
    last in one row and acts on them. While `refuseUntil` is ahead,
    `Requests.accepting` refuses a sender's webhook with
    `AllowanceReached` before anything is checked, stored or counted, and
    ingest answers 429 with `Retry-After` until then, at most a day; while
    `refuseHeldUntil` is, a webhook its verdict would hold is refused with
    `HeldNotKept`, answered 401 as a held one is, and kept nowhere. A test
    event is refused by neither. A refusal ends by itself when its moment
    passes.
13. Retention is the alarm's fourth asker (`RetentionWakeup`). How long
    an environment keeps its history is `RetentionPolicy`
    (`RetentionPolicy.told`): the days its terms say (a plan's, with
    billing on), else the deployment's `DURABLEHOOKS_RETENTION_DAYS`
    (read in the environment Worker's outer Effect), else for good. A
    request received that long ago, and none of whose deliveries is
    pending (a cancelled one is settled), is deleted whole (`Pruning.run`,
    the delivery context): its deliveries, their attempts, the change
    log's rows about any of them (the log is kept as long as its request,
    step 11) and the issues' `issue_deliveries`, in one transaction, a
    hundred requests a run. A held one goes at the shorter of the
    retention and 7 days. The check that nothing is pending and the delete
    are one transaction, so nothing is claimed in between, and a claim is
    only ever of a pending delivery: an attempt reported for a delivery
    since deleted (a claim that lapsed) is `DeliveryNotFound`, which the
    dispatcher acks and the relay answers `Forgotten`. It runs on
    retention's own time on the alarm, asked for when a request is stored
    (`Requests.receive`, `Pruning.wakeFor`: when it will age out), as an
    instance starts, when the terms told change (`Limiting.tell`) and
    after each run (`Retention.nextRun`: when the oldest ages out, no
    sooner than an hour after a run, 10 seconds after one that deleted a
    whole batch). A paused environment is still pruned. Deleting counts on
    no meter and writes nothing to the change log, and issues, the
    counts, verdict counts and `usage_hours` are never deleted. Past the
    storage ceiling (8 GB of the 10 an object may hold), a run also
    deletes the oldest settled requests, whatever the retention, and
    every webhook asks for a run while the database is past it
    (`Pruning.checkSize`). With no retention and under the ceiling,
    nothing is asked or run.
14. Each member has a local environment of their own in each workspace
    (`localTo` on the directory's row, `Environments.local`), made the
    first time they open it from the dashboard's menu. It is an ordinary
    environment: none of the steps above changes for it.

Contexts never import each other. `EnvironmentCore.ts` hosts routing,
delivery and signatures and joins them: it is the only place that knows
routing's answer becomes delivery's input, and that a source's `verify`
becomes a scheme whose check becomes a verdict, when a webhook is received,
when a request is replayed or checked again, for a test event, and when a
delivery is handed out and signed.

### Who may do what

Sign-in is on unless `DURABLEHOOKS_AUTH=false`, which `bun run dev` and most
tests set. The API, ingest and admin Workers all read that switch.

- **The API.** Every endpoint but one is behind the `Authentication`
  middleware in `packages/api`, which gives the handler a `Principal`:
  `Anyone` (sign-in
  off), `SignedInUser` (a Better Auth session, as a cookie or a bearer
  token) or `KeyHolder` (an API key, `dh_...`). A handler that touches an
  environment goes through `Access.toEnvironment` first. The rules are in
  `contexts/tenancy/src/application/Access.ts` and nowhere else. The one
  is `GET /v1/sign-in` (`SignInGroup`, added after the middleware), which
  says how this deployment signs people in (`{ mail, passkeys }`) to a
  screen shown before anyone has.
- **Signing in.** Better Auth's own endpoints (`/api/auth/*`) and `/device`
  are outside `Authentication`: they are how a caller gets credentials.
  `dh login` is OAuth device authorization (RFC 8628) through Better Auth's
  `deviceAuthorization` plugin: the CLI asks for a code, the person
  approves it in the dashboard, and the CLI is given an ordinary session
  token, which it sends as a bearer token. The address `dh` prints is the
  API's `/device`, which only sends the browser on to the dashboard's
  screen (`apps/web/src/app/pages/device/DevicePage.ts`). The client id
  and both paths are in `packages/api/src/DeviceAuthorization.ts`.
- **Passkeys.** Beside the password, never instead of it, through
  `@better-auth/passkey` (`apps/api/src/Passkeys.ts`). Whether a
  deployment has them, and what they are bound to, is one rule
  (`RelyingParty.decide`): `DURABLEHOOKS_DOMAIN` set and both origins under
  it over `https`, the domain; both origins on `localhost`, `localhost`;
  anything else (`workers.dev`, `127.0.0.1`), none, and then the plugin is
  not loaded and its paths are not served. A ceremony is checked against
  exactly the web and admin origins the stack bound. A person signed in on
  the dashboard adds one (`GET /api/auth/passkey/generate-register-options`,
  then `POST /api/auth/passkey/verify-registration`), lists, renames and
  removes theirs (`list-user-passkeys`, `update-passkey`, `delete-passkey`,
  each the caller's own only); anyone signs in with one
  (`generate-authenticate-options`, then `verify-authentication`). A
  passkey is discoverable and verifies its person. Adding one needs a
  session made within the day (Better Auth's `freshAge`) and refuses an
  `Authorization` header, so `dh`'s token cannot become a passkey; with
  mail, adding and using one needs a confirmed address. A passkey's session
  goes through `session.create.before` like every other, so a disabled
  account gets none. Each path but listing is limited per client address.
  `GET /v1/sign-in` says `passkeys`.
- **Mail, and the limits on signing in.** A deployment that sets
  `DURABLEHOOKS_MAIL_FROM` sends account mail through Cloudflare Email
  Sending (`adapters/email`); unset, the API Worker has no `send_email`
  binding and accounts work as they did before there was mail (so turning
  mail off lets an account that never confirmed sign in with its password:
  `docs/definition.md`, Known gaps). With mail,
  `apps/api/src/Auth.ts` turns on Better Auth's `emailOTP` plugin and
  `requireEmailVerification`: sign-up sends a six-digit code and gives no
  session; entering it (`/api/auth/email-otp/verify-email`, with
  `password` beside `email` and `otp`) confirms the address and signs in,
  and the account's password becomes the one given with the code: whoever
  proves the mailbox chooses it, since a sign-up over an existing
  unconfirmed account leaves its credential alone. A missing or
  out-of-length password is a 400 (`PASSWORD_REQUIRED`,
  `PASSWORD_TOO_SHORT`, `PASSWORD_TOO_LONG`) before the code is looked
  at or a try taken; the `before` hook keeps it, `Redacted`, in request
  state, and `beforeEmailVerification` sets it (ending the account's
  sessions if it differs) before the address is marked confirmed, so a
  password that cannot be set leaves the address unconfirmed; signing in unconfirmed is a 403
  (`EMAIL_NOT_VERIFIED`) that sends a code; a reset is
  `/email-otp/request-password-reset` then `/email-otp/reset-password`,
  which ends every session. A code lasts 10 minutes, is void after 3
  wrong tries, is stored encrypted and is the same code while it lasts, so
  asking again never voids one already sent. Every code mail goes through
  `AccountMails`, which sends an address at most one a minute and five an
  hour (the `code_mails` table); held, the answer is unchanged and nothing
  is sent. The mail's hour does not bound guessing, since Better Auth
  stores a new code with new tries when the last is used up whether or
  not its mail goes: `CodeTries` does. Every served path that checks a
  code (`verify-email`, `check-verification-otp`, `reset-password`) first
  takes one of the address's 15 tries an hour (`codeTriesAnHour`, the
  `code_tries` table, counted for any address, with an account or not),
  in a `before` hook in `Auth.ts`; past them it is a 429
  `TOO_MANY_CODE_TRIES` with `Retry-After`, before the code is looked at.
  Better Auth's paths for signing in by code alone, changing an address
  and links instead of codes are not served (`notServed`). Whatever the
  setting, a password sign-in and a sign-up, with mail every code path,
  and with passkeys every passkey path but listing, are limited per
  `cf-connecting-ip` in Better Auth's `rateLimit` table (429 with
  `Retry-After`); every other path is never counted, so reading a session
  writes nothing. The dashboard offers the code, its
  sending again and a reset only where `GET /v1/sign-in` says `mail`
  (`pages/signin/`); a code and a password are `Schema.Redacted` from the
  moment the form is read, and the address may be in the address bar.
  It offers passkeys only where `GET /v1/sign-in` says `passkeys` and the
  browser can use one.
- **Invitations.** Only with mail; the dashboard's screens are in
  "Inside the dashboard". A member whose role lets them
  (`WorkspaceRole`: an owner or an admin; this deployment has the
  organization plugin's three default roles and no others) invites an
  address with a role no higher than their own, at
  `POST /v1/workspaces/<id>/invitations`; lists, sends again and revokes
  beside it. The person invited reads, accepts and declines at
  `/v1/invitations/<id>`. These are the API's own endpoints
  (`InvitationsGroup`, `Invitations`), which decide with `Access`
  (`toInvite`, `toManageInvitations`) and then call the organization
  plugin's server API as the person asking: `ApiWorker.ts` passes it the
  request's own headers (`asCaller`), so the plugin's checks run a second
  time, as that person. The plugin's own invitation endpoints are served
  on no deployment (`invitationPaths` in `Auth.ts`). An invitation lasts 7
  days; inviting an address again revokes its pending one and makes
  another; sending again keeps the identifier and gives it 7 days. One rule
  holds for all three: only someone who may give a pending invitation's
  role may replace, send again or revoke it. To anyone else it is not
  listed, and sending it again or revoking it is `InvitationNotFound`;
  inviting its address is `Forbidden` before anything is written
  (`Access.toInvite`, given the roles of what it would replace, from
  `InvitationRepository.pendingFor`), and the dashboard draws no Send
  again or Revoke on such a row. Replacing revokes exactly the invitations
  it checked, by identifier, through the plugin as the caller, and then
  asks for the new one; the plugin replaces nothing itself
  (`cancelPendingInvitationsOnReInvite: false`) and refuses while another
  is pending, so one made between the read and the write stands and the
  invite is `InvitedMeanwhile` (409). An invitation's role never changes
  once made, which is what makes revoking by identifier sound. Sending
  again is the one write to an invitation that does not go through the
  plugin, which resends only by address (and with nothing pending makes a
  new one): `InvitationRepositoryD1.sendAgain` gives the row checked a new
  expiry in one conditional statement, only while its identifier,
  workspace, `pending` status and role still match; no row written is
  `InvitationNotFound`, with nothing changed or mailed. Nothing else about
  an invitation is written directly. An address `EmailAddress` takes and
  the plugin refuses (`INVALID_EMAIL`, such as two dots in a row) is
  `AddressNotInvitable` (400, `field: "email"`), not a store failure;
  `EmailAddress` stays as loose as it is, since the operators' sign-up
  list shares it. Only
  the account with the invited address, confirmed, may read or answer
  one: anyone else is answered `InvitationNotFound` exactly as for an
  identifier that never was, and an unconfirmed account
  `AddressNotConfirmed` whatever it asks, so an identifier is safe to
  guess at. The mail (`WorkspaceInvitation`) has one link,
  `<web origin>/app/invitations/<id>?email=<address>`, from the web origin
  the stack bound (`WebOrigin.ts`). An address is mailed at most three
  invitations an hour, from anyone (`InvitationMails`, the
  `invitation_mails` table, counted apart from codes so an invitation
  never holds back the code that follows); a held one is `InvitedRecently`
  before anything changes. One client address sends at most ten a minute
  (`ClientLimits`, the `client_counts` table), since the sign-in system's
  limits cover only its own paths. With mail off every invitation
  endpoint answers 404 `MailOff`. An address with a pending invitation
  may sign up (`InvitedAddresses`).
- **The dashboard.** A browser never calls the API Worker's address. It
  calls the web Worker's, which passes `/v1` and `/api/auth` on over a
  service binding (`apps/web/src/worker/Forwarded.ts`), so the session cookie
  belongs to the dashboard's own origin. A WebSocket upgrade on those paths
  (the relay's) is passed on too, as the raw request, so the API Worker's
  101 and its socket come back whole. The dashboard asks who is looking
  first (`GetViewer`): `Local` when sign-in is off, and otherwise a person
  or nobody, and someone signed out is shown the way in at whatever address
  they opened. While it shows an environment it holds that environment's
  watcher socket (`services/Watcher.ts`, docs/relay.md, section 1), on its
  own origin with the scheme made `ws`/`wss`: the browser sends the
  session cookie, the API Worker lets it in only from the dashboard's
  `Origin`, and script holds no credential for it. With a PostHog
  project's token set, the web Worker also passes `POST /ember/e/` (and
  `/ember/i/v0/e/`) on to PostHog's ingest host
  (`apps/web/src/worker/AnalyticsProxy.ts`) with the body, its type and
  nothing else: never the session cookie, `Authorization` or the caller's
  address. A body is read no further than a megabyte, whatever length it
  declared, and the answer is a status alone: PostHog's body and its type
  are never served from the dashboard's origin. Without a token the path
  is answered as any unknown path.
- **The relay.** `dh listen` upgrades
  `/v1/environments/<id>/relay` on the API Worker, beside the `HttpApi`
  router, with the credential every command sends, as a bearer token. A
  watcher (`dh tail`, the dashboard) upgrades the same path with `events`
  in the query; the dashboard's goes through the web Worker and carries its
  session cookie, since a browser cannot set a header on a WebSocket. The
  API Worker resolves the principal exactly as `Authentication` does (one
  piece of code, `apps/api/src/Principals.ts`), refuses a credential that
  is not in an `Authorization` header (a cookie) unless the `Origin` is the
  dashboard's (the web origin alone, never the admin origin's:
  `apps/api/src/TrustedOrigins.ts`), checks `Access.toEnvironment`, and passes the upgrade to the object
  with the principal in a header it sets itself
  (`apps/environment/src/PrincipalHeader.ts`, a contract between our own
  Workers, not the client's), replacing any the caller sent. A refusal is
  a 401 or 403 with the API's own error body and never wakes the object. A
  socket lives at most an hour, so access is checked again within one.
  When the object accepts a listener's socket (a 101 for a `Connect`
  query, never a watcher's), the API Worker records the machine's name and
  the time on the environment's row in the directory
  (`Environments.recordMachine`) before passing the 101 on, bounded, and
  logs and passes over a control database that cannot answer: the upgrade
  never fails for it. When the directory had no machine for the
  environment, it is the first ever linked, and the API Worker puts
  `MachineLinked` on the notices queue (which environment, never which
  machine; docs/notices.md). Every answer that carries an environment carries it
  as `machine` ("linked from a machine"). It is never cleared; whether the
  machine is online is the object's `presence`. A watcher is told when
  that changes (`ListenerChanged`, from `fetch` and `webSocketClose` in
  `RelaySockets.ts`), never told what it changed to.
- **Saved views.** `SavedViewsGroup` (`GET` and `POST
/v1/environments/<id>/views`, `PATCH` and `DELETE` on
  `/views/<viewId>`), behind `Authentication`, served from the control
  database by the API Worker, never the admin API. `Access.toOwnViews`
  says whose views a caller manages: a person's own, once they may reach
  the environment, and never another member's (a view of anyone else's is
  `SavedViewNotFound`, as one that never was); with sign-in off the
  stack's developer's, as `local`; a key is `Forbidden`. A name and a
  search are checked after access (`InvalidSavedView`, 400); the 51st is
  `TooManySavedViews` (409), refused by the insert itself.
- **A plan's limits, and what a workspace used.** Only with billing on
  (`DURABLEHOOKS_BILLING`, docs/billing.md); off, none of this refuses
  anything. The API Worker holds a workspace to its plan before the use
  case runs, after `Access` has said the caller may do the thing at all
  (`PlanLimits.ts`, the rule in `contexts/billing`'s `Limits.ts`, the
  counts tenancy's `WorkspaceSizes`), refusing with `PlanLimitReached`
  (403: the limit, the plan, its number, and a message `dh` prints as it
  is): a third environment on Free (a member's local one never counted
  or refused); an invitation where members and pending invitations make
  three (not counting one it replaces), and accepting one where the
  members already do; a third Free workspace a person owns, also in the
  organization plugin's `beforeCreateOrganization` (`Auth.ts`), so its own
  route is held too; routing applied with a destination given more
  retries than the plan's (Free 9; a connection gives none, so connecting
  asks nothing of the plan). A workspace already past a limit keeps what
  it has. `GET /v1/workspaces/<id>/usage` (`UsageGroup`) answers the plan,
  the period, the billable deliveries used in it from the ledger, the
  state and each environment's share, to a member or a key of one of its
  environments (`Access.toWorkspaceUsage`); with billing off,
  `{ billing: false }`.
- **A local environment.** `POST /v1/workspaces/<id>/environments/local`
  answers the caller's own local environment in that workspace, making it
  the first time (`Environments.local`, behind `Access.toWorkspace`): only
  a person, only their own, and asked twice at once it is still one (a
  unique index on `workspace_id` and `local_to`, and an insert that does
  nothing on conflict). `GET /v1/addresses` also says the API's own
  address (`api`), which the dashboard prints in `dh login --api-url`.
- **The CLI's target.** Which API, credential and environment a command
  uses is decided in one pure function, `apps/cli/src/Target.ts`, from flags,
  environment variables and the file `dh` keeps (`Credentials.ts`). Change
  the order there, and in its table of tests, not in a command. Told
  nothing, with nothing remembered, `dh` goes to the hosted API
  (`Dh.hostedApiUrl`, `https://api.durablehooks.com`); `--local` and
  `dh use local` (kept as `current: "local"`) mean the dev stack. Where
  ingest is, `dh` is never told: it asks the API it talks to
  (`GET /v1/addresses`), as the dashboard does (`GetAddresses`).
- **Ingest.** The address in `/in/<address>/<source>` is an environment's
  slug, looked up in the directory on every webhook: nothing is cached
  yet. With sign-in off it is `local` or an environment identifier, and
  nothing is looked up.
- **The control plane.** Whoever runs the hosted service works in the
  admin Worker (`apps/admin`), on an origin of its own, and only there:
  its API (`packages/api/src/AdminApi.ts`) is a separate `HttpApi` that
  the public API Worker never serves, under paths the web Worker's
  forwarder passes on only to the API Worker, which does not have them.
  An operator is an ordinary account whose address is on the operators'
  list (`contexts/tenancy/src/application/Operators.ts`, read through the
  `OperatorList` port), checked on every request; nothing stored makes
  anyone one. The list is a secret, `DURABLEHOOKS_OPERATORS`, in the
  account's Secrets Store, which whoever runs the service sets by running
  the bootstrap stack (`bootstrap/`) with the whole list, checked first
  (`OperatorListValue`). The Durablehooks stack never sets it on a deployed
  stage: it looks it up and binds it, read-only, to the admin and API
  Workers (`adapters/secrets-store/src/OperatorListSecret.ts`), and a
  deploy that cannot find it stops. The two stacks take its name from one
  module (`OperatorListSecretName.ts`). Under `alchemy dev` and the tests
  the stack makes it in the simulator from the `DURABLEHOOKS_OPERATORS`
  variable instead, so the same binding and code run. A Worker keeps what it read for 30
  seconds (`CachedOperatorList.ts`), so a change applies within that with
  no deploy; a list that cannot be read lets nobody in, as a 503.
  Cloudflare never shows a secret back, so the control plane's Operators
  screen (`pages/operators/OperatorsPage.ts`, `GET /v1/operators`,
  `People.operators`) shows the list as the Worker reads it, marked
  `Read-only`, each address beside its account (`No account` until it has one); it is never changed from there. Operators sign in on the admin origin, so its cookie is
  its own: it passes exactly sign-in, sign-out, the session and the two
  calls of a passkey sign-in on to the API Worker (`apps/admin/src/SignIn.ts`),
  answers a sign-in for any other address as a wrong password without
  passing it on, reads a passkey sign-in's answer before passing it on
  (an account that is not an operator's has the session it made ended,
  gets no cookie, and is answered as a passkey that could not be
  verified; an operator's is logged as `operator.passkey-sign-in` before
  the cookie is handed over), says with no credential whether passkeys
  are offered (`GET /v1/operator-sign-in`, `OperatorSignInGroup`, from the
  API Worker's own `GET /v1/sign-in`), and resolves the
  caller by asking the API Worker for the session the `Cookie` header
  carries, never an `Authorization` header, so `dh`'s bearer token does not
  work there. A request that changes something must carry its own origin
  (`SameOrigin.ts`). Everything an operator does goes through
  `OperatorLog.record`, which writes the action before doing it; sign-ins
  are recorded too. Once one has ended, the log tells its listener
  (`OperatorLogListener`), which the admin Worker fills with
  `OperatorNotices.ts`: whoever runs the service is told in Slack what was
  done, to what, why and how it ended (docs/notices.md, "The operator
  audit"), and nothing it does can change the action's result. With
  sign-in off it refuses everything. Its use cases
  are in `contexts/tenancy` (`SignUpAllowlist`, `People`,
  `TenantDirectory`, `Find`), each taking the `Operator`, so none can run without
  one; reads are not logged, changes are, with a dotted action name
  (`person.disable`) and a target. The log is read narrowed, if asked, to
  an operator, an action, an outcome or a target (`GET /v1/log`), which is
  a thing's history. `Find` (`GET /v1/directory/find`) takes whatever an
  operator pasted, read by `FindQuery.read` (`contexts/tenancy/src/domain`),
  which the control plane's app runs too, to refuse an API key's secret
  before sending it; the Worker looks nothing up for one, and puts the
  text in no span. An environment's own data it gets from
  the object, as the API Worker does, and copies into the admin contract's
  own Schemas field by field (`apps/admin/src/OperatorView.ts`): an operator
  is never shown a webhook's body or headers, nor any of a destination's URL
  but its host, nor a destination's name (the object's counts by
  destination are added up by host, from the object's routing), nor which
  machine listens (only whether one does). Of a source
  (`GET /v1/directory/environments/:id/sources`, `OperatorSources`), how it
  verifies and in which mode, whether it has a secret, its day's counts
  and how many are held now: never a secret, its last four or who set it,
  a check's steps, its last failure or the destinations it is sent to.
  Operators set, reveal, roll and check nothing of a tenant's secrets, so
  the log has no action for any of that. What they do to secrets is
  re-encrypt every environment's under the secrets key's sealing version
  (`SecretsKeyRotation`, `GET /v1/secrets-key` and
  `POST /v1/secrets-key/reseal`, through the `EnvironmentStore` port's
  `secretsKeys` and `resealSecrets`): it changes no secret, and each page
  of the walk (25 environments, five at once, in the order of their
  identifiers) is logged as `secrets-key.reseal` with the reason and no
  target. Of it they are shown versions, fingerprints, counts and
  environment identifiers: never a key, a secret, its name or last four.
  Never
  pass a public API type through to `AdminApi`. The directory's record
  reaches an operator as `EnvironmentEntry` (`domain/EnvironmentEntry.ts`), copied
  field by field from tenancy's `Environment` by `entryOf`, so a field added
  to `Environment`, such as its `machine`, reaches the control plane only
  if it is added there too.
  Usage it reads from the ledger (`UsageReads`), under
  `/v1/directory/usage`, apart from the directory's endpoints so the
  directory still answers when the ledger does not: the Overview (every
  tenant's totals and the window before's, a series, who was active, the
  directory's sizes from `TenantDirectory.sizes` and `People.count`, the
  busiest and most failing workspaces, the largest environments against
  the 10 GB an object may hold, and reports that could not be recorded),
  workspaces ranked by any meter or listed by id, one workspace with each
  of its environments, and one environment. `apps/admin/src/UsageView.ts`
  copies each into the admin contract's own Schemas: counts by meter name,
  identifiers, times, and names and slugs from the directory
  (`TenantDirectory.lookUp`), `null` where it no longer has them; of a
  report that could not be recorded, when, which environment and why,
  never the message it carried.
  An operator suspends, resumes and deletes an environment through
  `TenantDirectory`, which reaches the object through the
  `EnvironmentStore` port (the admin Worker implements it on
  `EnvironmentClient`). Suspending and resuming write the object first and
  the directory's copy (`environments.suspended_at`) after; the object is
  the truth, and the operator's view reads it. Deleting goes the other way:
  the keys, every person's saved views of it and the directory row, then
  `purge` on the object. Every step of
  each is harmless to repeat, so a failed action is put right by running it
  again; a delete for a row already gone purges again and succeeds.
  The control plane's app (`apps/web/src/admin`) is served by the admin
  Worker too: its built files are that Worker's static assets
  (`apps/web/dist-admin`, never the web Worker's `dist`), and every other
  `GET` that is not `/v1`, `/api/auth` or `/assets` gets its one document
  (`apps/admin/src/AdminShell.ts`), under a policy as strict as the
  dashboard's that is never loosened for the devtools, sent `no-store` and
  `noindex`. The app asks `GET /v1/operator` first: 401 shows the way in at
  whatever address was opened, 403 the way out.
- **The canary.** A canary is a customer of the service that knows what it
  sent, so it can say whether the service did right by each event
  (`packages/api/src/Canary.ts`). Ours is Acme (`acme/`), in another
  Cloudflare account, so everything it does to the service it does over
  the public internet with an environment's API key, as any customer
  does: it asks the API where ingest is, applies the routing its
  scenarios need, sends, receives at its own public `/hooks/<receiver>`,
  and reads requests, deliveries and attempts back. It has no other way
  in and is given none. It sends nothing on its own: a run
  (`POST /runs` of `CanaryApi`) sends one event of each scenario asked
  for, or of every one, and its cron only checks what was sent, making no
  fetch to the service when nothing is open. Its receivers take an
  arrival only with the event's token beside the event's name
  (`x-acme-token`, an HMAC only Acme can make): a name is no secret, and
  without the token anybody could record arrivals. What Acme itself failed
  to do is never reported as the service's doing: an event whose send it
  did not record is judged on what arrived, or forgotten at its deadline,
  and never sent again (ingest does not deduplicate); an event's name has
  a random suffix, so none is made twice, and only the run whose insert
  made an event sends it. A
  check's verdict is saved only over the event as that check read it (a
  revision every arrival advances, in the arrival's own statement, by a
  trigger); `wrong` is for good, and an arrival for an event already
  `right` opens it again. A replay is asked for only by the check whose
  write claimed it, and never again once it may have reached the service.
  Two scenarios hold the service to signatures (`verified`, `forged`),
  each with a source of its own that verifies as Stripe, with a secret
  Acme derives from its own and sets through the API, and checks Acme
  wrote from the docs: every attempt of a verified webhook carries a fresh
  Stripe signature and a valid one of ours; a forged one is answered 401
  and never arrives; a run lists it among what it sent all the same. A
  service that is behind (it refuses routing with `sources`, drops it, or
  has no secret endpoints) is not sent those two: a run sends the rest of
  what it was asked for and says why it left them out (one asked only for
  them sends nothing, `CanaryCannotSend` with that sentence), their report
  line says why, and every other scenario runs as ever, so a canary ahead
  of the service is never wrong about it.
  Its report
  (`CanaryApi`) is behind a bearer token of its own. The admin Worker
  reads that report server-side (`packages/api/src/CanaryClient.ts`), with a
  client derived from `CanaryApi`, sending the token and nothing of the
  operator's request, each read bounded to 10 seconds, and serves it to
  operators as `CanaryGroup`; the browser never reaches the canary, so the
  control plane's policy is unchanged. Reads are not logged, as no read
  is. An operator runs the canary the same way (`POST /v1/canary/runs`,
  the canary's own `CanaryRunRequest` and `CanaryRun`): the admin Worker
  calls the canary's `POST /runs` inside `OperatorLog.record`, as
  `canary.run` with the scenarios asked for as its target (`*` for every
  one) and no reason, since a run only sends webhooks into the canary's
  own environment; with no canary nothing is attempted or recorded. A run
  is bounded to 60 seconds outside the log's row, so one cut short is
  recorded `interrupted`, and it is never sent again: ingest does not
  deduplicate. The canary's refusals pass through as they are
  (`CanaryUnknownScenario` 400, `CanaryCannotSend` 503), and a canary
  from before runs, which answers 404, is `CanaryUnreadable`
  `unsupported`. Where the canary is and its token are two settings of the admin
  Worker, `DURABLEHOOKS_CANARY_URL` and `DURABLEHOOKS_CANARY_TOKEN`: both
  or neither, and an `https` origin (plain `http` only to `localhost` or
  `127.0.0.1`, since the token goes with every request). Neither is no canary:
  `{ report: null }`, and `CanaryNotConfigured` for its events and runs. A
  canary that cannot be read is `CanaryUnreadable` (502: `unreachable`,
  `refused`, `unreadable` or `unsupported`), which says nothing about the
  service. The notifier reads the same report with the same client and
  settings every five minutes, and says in the alerts channel when the
  canary has stopped checking (by `mayHaveStopped`, the Canary screen's
  own rule: when it last checked, alone, since a canary nobody has run
  has sent nothing and is not stopped) or cannot be read
  (docs/notices.md, "The checks"). What the canary finds wrong with the
  service it says in Slack itself, with code of its own and the
  `ACME_SLACK_WEBHOOK_URL` its bootstrap gives its deploy: the service
  out of reach and back (from the calls its runs and ticks made, never
  from a tick that made none), events wrong, a scenario right again,
  each on a change of state, kept in its ledger so it is told once
  (`acme/src/application/Telling.ts`; docs/notices.md, "Acme's own"). It
  is outside the service, so it can say the service is down when the
  notifier cannot.
- **Slack's channels.** Which Slack channels notices go to is chosen by an
  operator in the control plane (`SettingsGroup` in
  `packages/api/src/AdminApi.ts`, `GET` and `PUT /v1/settings/slack`),
  never a setting of the stack: the bootstrap gives CI only the app's bot
  token, `DURABLEHOOKS_SLACK_BOT_TOKEN`, which the stack binds to the
  notifier (it posts) and the admin Worker (it lists, never posts). The
  read asks Slack each time (`auth.test` for the workspace and bot,
  `conversations.list` for the channels, through the `SlackWorkspace`
  port, `adapters/slack/src/SlackWorkspaceApi.ts`) and is not logged. A
  choice is checked against what Slack lists first, by the notices
  context's rule (`check` in `contexts/notices/src/domain/SlackChannels.ts`:
  a channel Slack does not list, or that the app is not in, is refused,
  400, and nothing is recorded), then written to `notice_channels` inside
  `OperatorLog.record`, as `slack.channels` with the reason the operator
  gave and the target `slack`/`channels`, labelled with the names chosen
  (`apps/admin/src/SlackSettingsView.ts`), so the operator audit posts it.
  With no token, the read says `NotSet` and a choice is `SlackNotSet`
  (409). The notifier reads the choice through a 30-second cache of
  finished answers (`CachedChannelChoices.ts`), and reads it past the
  cache for the notice of a choice, which therefore goes where it says.
  Nothing is posted while nothing is chosen.
- **Secrets.** An environment's secrets are a source's (the provider's,
  which its webhooks are checked with) and a destination's (ours, which
  every delivery to it is signed with). Whoever may reach the environment
  (`Access.toEnvironment`), an API key included, may set, roll and remove
  a source's, and reveal and roll a destination's: `dh secrets set`
  belongs in CI, and the canary needs a destination's. A provider's secret
  is never shown back to anyone, only its last four; a destination's can
  always be revealed, and is made the first time it is needed. Every
  answer under a secret's path is `no-store` (`apps/api/src/NoStore.ts`).
  Each is kept in the environment's own database, encrypted with
  AES-256-GCM under a key derived (HKDF) from the secrets key's sealing
  version and the environment's identifier, bound to where it is stored
  (`adapters/secrets-store/src/AeadCipher.ts`), and opened with the version
  its row names. The secrets key has versions, listed in the keyring
  (`adapters/secrets-store/src/SecretsKeyring.ts`), each a Secrets Store
  secret the bootstrap makes (`DURABLEHOOKS_SECRETS_KEY`,
  `DURABLEHOOKS_SECRETS_KEY_<n>`); only the environment Worker binds them,
  read-only, and secrets are encrypted and decrypted only inside the
  object, which re-encrypts its own under the sealing version
  (`resealSecrets`) for a rotation. No key ever leaves the object: what it
  says of one is a fingerprint (`secretsKeys`). Rotating it is the control
  plane's: its Secrets key screen shows each bound version's fingerprint
  and walks every environment's `resealSecrets` (docs/signatures.md, "The
  secrets key's life"). The config file never holds a secret.
  An environment's alert webhook (docs/definition.md, "Alerts") is a
  secret too, a Slack incoming webhook's address being its credential: set
  by whoever may reach the environment (`PUT /v1/environments/<id>/alerts`,
  `Redacted` from the payload on, and refused unless public on a deployed
  stage, as a destination is), kept in the same database encrypted on the
  same keys (`AlertsCipher.ts`, with additional data of its own, so it
  never opens as a secret nor a secret as it), re-encrypted by
  `resealSecrets` with them, never answered by the API (its host and last
  four only, every answer under `/alerts` `no-store`), and decrypted only
  in the object, for the alerter, on a call nothing logs or spans
  (`alertWebhook`), which posts to it with no span recording it.
- **Who may sign up, and who may sign in.** Better Auth asks
  `SignInPolicy` (`contexts/tenancy`) from two hooks in
  `apps/api/src/Auth.ts`. Sign-up: an address on
  `DURABLEHOOKS_SIGNUP_ALLOWLIST` (optional; the hosted service does not
  set it), one an operator added (`sign_up_allowlist`), one with a pending
  invitation to a workspace (only with mail), or an operator's
  own, which is how the first operator gets in. With mail, an operator
  adding an address also mails it a link to the dashboard's sign-up
  (`SignUpInvitation`, `<web origin>/app/sign-up?email=<address>`; the
  admin Worker is bound the sender and, by the stack, the web origin,
  `DashboardOrigin.ts`), logged as `sign-up.invite` inside the
  `sign-up.allow`; a mail that did not go leaves the address added, says
  so in the answer (`mail`) and fails that row of the log. The operator
  can send it again (`POST /v1/sign-up/addresses/invite`,
  `sign-up.invite-again`), within the same three an hour. The control
  plane's Sign-up asks `GET /v1/sign-up/mail` (`SignUpMailing`) whether
  mail is sent, says whether an address's mail went, and offers "Send the
  mail again" only then. With mail, a sign-up is
  also asked in a `before` hook, so one that may not is a 403 rather than
  Better Auth's answer for an address that has an account (the next note
  of the traps). A new session: any account
  an operator has not disabled (`disabled_accounts`). Disabling writes that
  row, then deletes the account's sessions; with no session cached in a
  cookie, nothing else is checked per request. A database or an operators'
  list that cannot answer is a 503 from the hook, never a yes. A new
  account and a new workspace are announced (docs/notices.md): `Auth.ts`
  sends `SignedUp`, with which of the four let the address in
  (`SignInPolicy.admission`: `listed`, `added`, `invited` or `operator`),
  from `user.create.after`, in the background (with mail, waited for, as
  Better Auth's other background work is there),
  and `WorkspaceCreated` from the organization plugin's
  `afterCreateOrganization`, on the notices queue. Neither can fail or
  hold up what it announces.
- **The control database** is one D1 database. Better Auth owns its tables
  (users, sessions, organizations, members, device codes) and migrates them
  when the stack deploys, among them `verification` (codes, encrypted)
  and `rateLimit` (the limits' counts). Ours (`environments`, `api_keys`,
  `operator_log`, `sign_up_allowlist`, `disabled_accounts`, `code_mails`,
  `code_tries`, `invitation_mails`, `client_counts`, `saved_views`,
  `workspace_plans`) are in `adapters/d1`;
  `environments` also keeps the machine each was last listened to from
  (`machine_name`, `machine_connected_at`) and the member it is local to
  (`local_to`). A
  workspace is a Better Auth organization: it is created through Better
  Auth, and membership is read from its `member` table. The admin Worker
  binds it too, for the operator log and its use cases, and reads Better
  Auth's `user`, `session`, `organization`, `member` and `invitation`
  tables through `authTables.ts`; it deletes `session` rows to sign a person out, and
  never reads a session's token.

### Dependency rules

Dependencies point inward, and nothing points back:

```
apps  ->  adapters  ->  contexts  ->  packages/kernel
```

- A context imports only `effect` and `@durablehooks/kernel`. No database, no
  Cloudflare, no HTTP, and no other context.
- An adapter implements a context's port. It does not know which app hosts
  it.
- `packages/api` is shared with clients, so it never imports server code.
- `apps/cli` and what a browser runs of `apps/web` (`src/app`,
  `src/admin`, `src/site`, `src/ui`, `src/lib`) import an API contract and
  domain types, never a Worker. What a browser runs imports no adapter, and never anything that
  needs Bun or a Worker. The CLI may import one adapter, `adapters/http`,
  because `dh listen` is a dispatcher and must classify an outcome exactly
  as the cloud's does; never the server's storage (`adapters/sqlite`,
  `adapters/d1`).
- The signatures context's domain is pure and runs anywhere, and is meant
  to: the CLI and the dashboard import it (the registry, a scheme, a
  check, a reason's sentence), so `dh verify` runs the service's own
  check, and both say a verdict in the same words as the object stores it.
  What a browser runs imports only its `domain`; the CLI also its errors,
  as types, to say them, as `packages/api` does.
- Routing keeps a source's `verify` as JSON and never reads it, and the
  delivery context keeps a verdict (its status and mode to act on, the
  rest as JSON) without working it out: neither imports the signatures
  context. `packages/api` may import all three, so it is where `verify`
  is checked against the registry for the API and `dh apply`
  (`SourcesVerify.ts`); the object joins them at run time.
- `packages/fixtures` imports only `effect` (`bunfig.toml` holds it to
  that), so a browser and Bun run it alike. The server does not declare
  it: a client builds a test event, and the server signs what it is sent.
- Inside `apps/web`, the component library (`src/ui`, `src/lib`) imports
  none of the dashboard, the control plane and the site, and those three do
  not import each other: a page of the site is rendered without the
  dashboard's code, the dashboard's script carries none of the site, and
  neither carries anything of the control plane, whose code the public
  origin never serves. What two of them need goes in the component
  library: the list's pager is `#ui/listing`, and how times are written
  `#lib/format`. The docs are part of the site (`src/site/Docs.ts`).
- `packages/docs-kit` imports only `effect`, `@effect/ui` and `prismjs`,
  and nothing in it names Durablehooks (its own test checks). The site
  joins it to our look; the kit never reaches back.
- `e2e/` imports nothing from `contexts/`, `adapters/`, `apps/` or
  `packages/`: it runs Durablehooks, the way a person does.
- `bootstrap/` may import a context or an adapter, as `alchemy.run.ts`
  does, and nothing imports it: neither the service, nor its tests, nor
  its deploy run the bootstrap.
- `acme/` imports nothing of ours but `@durablehooks/api/Canary`, which
  itself imports only `effect`, and nothing imports `acme/`. What Acme
  knows of the service's API it writes for itself, from the documentation,
  with small Schemas of its own (`acme/src/adapters/ServiceHttp.ts`), as
  `e2e/` does: a canary that shared the service's types could not notice
  the service changing them. Its own test checks its imports.
- Another app may import `@durablehooks/environment` (the object's contract,
  host class and client) to bind to it. Apps do not otherwise import each
  other, with one exception, for tests only: `apps/environment` declares
  `@durablehooks/dispatcher` as a dev dependency, so the object's tests
  run the real dispatch loop (`Dispatch.make`) and drive the object as
  the dispatcher does (`test/support/ObjectHarness.ts`). Nothing under its
  `src/` may import the dispatcher (`test/EnvironmentCore.test.ts`
  checks).

Two guards enforce this, and both are tested: `linker = "isolated"` in
`bunfig.toml` means a package can only import what its `package.json`
declares, and `import/no-restricted-paths` in `bunfig.toml` rejects relative
imports that cross a boundary. If a rule blocks you, the design is telling
you something: do not add a dependency or disable the rule to get past it.

## Conventions

### Effect

- Before writing Effect code, read `repos/effect/LLMS.md`.
- Model data with `Schema`: `Schema.Class` for aggregates and values,
  `Schema.TaggedClass` for events, `Schema.TaggedError` for errors, and a
  brand for every identifier. Never parse or validate by hand.
- A port is a `Context.Service`. An implementation is a `Layer`, exported as
  `layer` from the adapter's module or as a static `layer` on the service.
- Write reusable effectful functions with `Effect.fn("Service.method")`, so
  each is a span. Tag spans with the `durablehooks.*` attribute names already
  in use.
- Use `DateTime` and the `Clock`, never `Date.now()`, so tests control time.
- Errors a caller can act on are typed and in the error channel. A broken
  invariant (our own wire format failing to decode, a migration that cannot
  apply) is a defect: `Effect.orDie`.
- Import from the package entry points the docs use: `effect`,
  `effect/http`, `effect/http-api`, `effect/cli`, `effect/crypto`,
  `effect/testing`.

### Effect UI

- Before writing dashboard code, read `repos/ui/LLMS.md`, and the example
  nearest to what you are writing under `repos/ui/ai-docs/src/10_ui/`. The
  library changes from week to week: its docs at the pinned commit are
  right, and memory of it is not.
- A screen is a component: Schemas for its props, Model and messages, pure
  `init`, `update` and `view`. It reads through `queries` and writes
  through a `Command.Service`, and provides the Layers of both itself with
  `Component.provide`. The entry module provides only what a browser has.
- The Model holds what the person did. Fetched data stays in the query's
  result, and what narrows a list stays in the address
  (`Router.patchSearch`).
- Never put a secret in a Model or a message as a plain string: read a
  password from the form when it is submitted, as `Schema.Redacted`, and
  give a component that shows a secret `restore: false`. The same goes
  for props, Command arguments and an instance's `key`: the devtools show
  all of them, and only a `Schema.Redacted` value reaches them as a
  placeholder.
- To learn what a running screen holds, or why, ask the devtools (below),
  not the DOM, a screenshot or a `console.log`.
- The site's pages are components too, with no Model to speak of and no
  queries: the Worker renders them to HTML (`site/Render.ts`) and a
  browser is sent no script for them. A page says its title, description
  and language in `head`.

### The devtools

Effect UI's devtools record what every instance of the dashboard does: its
messages, Model, props, query results and Command runs. A person reads
them in the panel in the corner of `/app`, and an agent reads the same log
over MCP. Use them whenever you work on the dashboard. A screenshot shows
what a screen looks like; the devtools show what it holds and why.

- **Running them.** `bun run dev` builds the dashboard with them, and
  `bun run devtools` runs their server on `127.0.0.1:4774`: `effect-ui` in
  `.mcp.json`. An MCP client connects when its session starts, so start
  the server first, or reconnect after. If a person already runs one, use
  theirs: one server takes every stack's pages, each a session of its own,
  and a stack you start on other ports reports to it too.
- **Find the instance.** `list_sessions`, then `find_instances` with a CSS
  selector (`h1`, `main table`, `[data-slot=secret]`). It gives each
  match's instance number and path, never its text. Every tool takes the
  newest connected session unless given one.
- **Read its state.** `get_state` gives an instance's Model, props, and
  each query's arguments and result or failure, now or as it was at an
  entry. `list_instances` gives each one's Command runs and how they
  ended, failures first.
- **Explain it.** `list_entries`, narrowed by instance, kind, message
  `_tag` or field, gives what happened in order; `get_chain` on an entry
  gives what caused it, the Commands it issued and how each ended;
  `diff_state` what it changed. The fields beside each entry
  (`environmentId`, `requestId` and the others in
  `apps/web/src/DevTools.ts`) are the quickest way to narrow to one thing.
- **See it as it was.** `show_entry` paints the page as it was at an
  entry, for a screenshot of a state that has passed. `resume` returns to
  the live page: always resume, since a paused page takes no input.
- **Drive it.** `bun run devtools:dispatch` turns on `dispatch`, which
  sends a screen messages as if the person had acted: decoded with the
  screen's Schema first (`get_message_schema` gives an example of each),
  then run through its real `update` and Commands; `wait` lets those
  finish. Use it to reach a state the browser makes awkward, then read it
  and look at it. The Commands are real: a message that issues a key
  issues one, on whatever stack the page is on.
- **Keep the log readable.** The App's five-second clock is not recorded
  (`exclude` in `DevTools.ts`), nor is `EnvironmentPage`'s `TickedPoll`,
  the five-second poll while nothing is pushed, nor its `FinishedReading`,
  which follows every read. What the watcher says that
  matters is: `ChangedFreshness` (the socket up, lost, given up on) and
  `HeardChanges` (at most one a second), each with its `ReadAgain`. While investigating, `set_recording`
  stops more, by message, component or subtree, until the tab closes.
  Give a new identifier field one of the names in `fields` there, or add
  its name, so its value shows beside its entries.

Never put a secret where the devtools would show it in clear: see the
rule on `Schema.Redacted` above. The devtools are for development only,
and nothing of them is deployed (`DevTools.ts` says how).

### Design

One component library, one stylesheet and one set of tokens draw both the
site and the dashboard, and the linter holds every file to them.

- Build a screen from `#ui/*` first. A component there is a view function,
  `Card(h, { class })`, that returns an element to chain children on, and
  takes a `class` to adjust it. If what you need is presentational and a
  second screen could use it, add it there, in a file named for it; if it
  knows about webhooks, it belongs in `app/components/`.
- The components that have behaviour (Button, Input, Menu, Select, Tabs,
  AlertDialog) are the headless ones of `@effect/ui-kit` with a look, in
  the form [effectcn](https://www.effectcn.com) publishes them: one file
  per component, copied in and owned here. Take another from there the
  same way when a screen needs one, and check it against the pinned kit:
  a file may be ahead of or behind it. The kit's components are
  controlled: the parent's Model holds whether a menu is open. Where a
  screen has several, wrap one in a small component that keeps that to
  itself, as `ui/filter.ts` does (every filter of every list is one).
- Every list, in the dashboard and the control plane, is narrowed by the
  one filter bar, `#ui/filter-bar`: one row that wraps, with its search
  field first (`FilterSearch`, read when it is sent), then a chip per
  filter (`Filter` from `#ui/filter`, quiet at its `defaultValue` and
  filled with a × away from it; `RemovableFilter` for one only a link
  sets, as the Log's target), then what acts on the whole list
  (`FilterActions`). Every filter is a chip, never a segmented control or
  a dropdown of its own: no list has more than four, so there is no
  "+ Filter". What it narrows by stays in the address: a screen turns a
  chip's `Picked` into `Router.patchSearch` with `before: undefined` and
  `history: "push"`, so paging starts again and Back undoes it.
- Style with Tailwind classes, and write every class inside `cn(...)`:
  `h.div.class(cn("flex items-center gap-2"))`. `cn` settles conflicts, so
  a `class` option overrides a component's own classes, and it is where
  the linter reads classes from.
- A class may only name what the design has. Colours are the tokens of
  `styles/tokens.css` (`text-muted-foreground`, `bg-accent`,
  `border-destructive`): Tailwind's own palette is switched off, and a raw
  colour or an arbitrary value (`h-[52px]`) is an error outside `src/ui`.
  A new size, shadow or animation goes in the theme in `styles/main.css`
  (and a new shadow or container width in `lib/cn.ts`, so merges know it).
- Dark follows the system. Never write a colour for one mode: add a token
  with a value for each.
- A layout changes at `md` (860px) and `sm` (560px): `max-md:hidden` for
  what a narrow window can do without, `max-sm:` for one column.
- Give an element a `data-slot` when a test outside the module has to find
  it and it has no role or name to be found by.

### Words on a screen

The dashboard and the control plane read like Vercel's and Stripe's: the
items and the actions explain the screen, not sentences beside them. The
owner asked for this after finding the screens full of descriptive prose,
which made the product look generated. The house prose voice is for code,
docs and `AGENTS.md`; the screens speak in labels, and so does everything
else the service says to a person:

- `dh` speaks in short phrases, as `gh` does: a command's and a flag's
  help is a phrase (`Filter by source`, `Request ID (req_...)`), a result
  is rows of a key and a value (`VerdictFormat.row`), a hint is one line,
  and where a change was made is one line on stderr (`→ <place> at <api>`,
  `Dh.whereLine`). An error is what happened, then what to do.
- Account mail is a subject that says what it is, one line of context
  naming the address, the code or the link, when it expires, and one line
  for whoever did not ask (`RenderedMail.ts`). An alert is a title, a
  line of facts and a link to the issue (`Wording.ts` in
  `contexts/alerts`).
- The API's and ingest's refusals are what happened and what to do, a
  line each (`Invalid API key. Use another, or sign in.`).

On a screen:

- A screen's or a section's head is a title, a badge or two and its
  actions. `PageHeader`'s and `SectionHeader`'s `meta` holds facts about
  the thing (`POST /stripe`, a created date, counts), never a description
  of the screen or the feature.
- A state is a badge, a dot and a word, or a column's value, one or two
  words in the product's own terms (`Held`, `Report mode`, `Retrying`),
  never a sentence. Detail is a key/value list. An empty cell is `—`.
- Each fact is said once on a screen, and each action has one button.
- Why something is so, when worth knowing, goes in a tooltip
  (`InfoTip` or `BadgeTip` from `#ui/tooltip`), never one that repeats its
  label; how a thing works goes behind a link to `/docs`. What a person
  must know to act is never only in a tooltip.
- An empty state is what is missing and the one action that fills it. A
  done setup step is its title and a check; all done, the steps go.
- Buttons are a verb and a noun, in sentence case. A confirmation is a
  question, one line of what follows, and a button that repeats the verb.
  An error is what happened and what to do, one line each at most.
- A command to copy needs no sentence before it; a field needs a label and
  a placeholder that shows its shape, and a hint only for a limit that
  would surprise. A screen's commands from `dh` are one folded `CLI`
  disclosure (`components/CliCommands.ts`), never one under each action.

### Files and names

- One module per file, named for what it exports: `ReceivedRequest.ts`,
  `RequestRepository.ts`. There are no `index.ts` barrels: import
  `@durablehooks/delivery/domain/ReceivedRequest`.
- A module that defines a branded identifier exports the Schema and its type
  under one name (`RequestId`) and the generator as `generate`. Import it as
  a namespace when you need the generator: `RequestId.generate`.
- Relative imports carry the `.ts` extension.
- Every module starts with a comment saying what it is for and why it exists.
  Explain decisions a reader could not guess; do not restate the code.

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
- A dashboard screen is tested in `apps/web/test/app` with Effect UI's
  harness: an `HtmlScene` gives a view the result a query would have had
  (`s.loaded("page", ...)`) and reads what it shows, a `Story` sends
  messages and checks the Model and the commands asked for. Neither needs a
  browser or a stack. Pure helpers are tested as plain functions. Find
  things by role, name and text, never by class.
- The site is tested in `apps/web/test/site` (what the pages show, from
  the rendered documents) and `apps/web/test/worker` (how they are served:
  status, caching, headers).
- `e2e/` tests what a person sees, and nothing else. A journey is one
  `journey(...)` in `e2e/journeys/local/` (sign-in off) or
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
  its owner with `Browser.signUpConfirmed` (`Owner.ts` does), one in Chrome
  enters the code with `confirmOnPage`. Every address a hosted stage lets
  sign up carries the stage's name (`LocalStack.addressFor`), which is how
  its mail is told apart and removed with it: make a new address that
  way.

## Recipes

### Add a use case

1. Model it in `contexts/<context>/src/domain`, with a test beside it.
2. Add the method to the context's service in `src/application`, and to its
   port if it needs new storage.
3. Implement the port method in `adapters/sqlite`, and test the use case
   there.
4. Expose it: add a method to `EnvironmentRpc` in
   `apps/environment/src/EnvironmentRpc.ts`, implement it in
   `EnvironmentCore.ts`, and add it to `EnvironmentClient.ts`.
5. If clients need it, add an endpoint to `packages/api/src/Api.ts`, handle
   it in `apps/api/src/ApiWorker.ts`, and add a command to `apps/cli`.

### Add a dashboard screen

1. Give it an address in `apps/web/src/app/routes.ts`. What narrows it
   goes in the route's `search`.
2. Add a `Query` for each thing it reads, in `app/queries/`, on the typed
   client (`DashboardApi`). Map failures with `Failure.from`.
3. Write the component in `app/pages/`, in the folder its address names,
   with any command it runs, from the components of `#ui/*`. Export it
   twice: `XPageNoDeps` for tests, and `XPage` with its Layers provided.
4. Show it from `EnvironmentPage.ts` (inside an environment, and in its
   `screens` if the sidebar links to it) or `App.ts`.
5. Test what it shows and asks for in `apps/web/test/app`.
6. Check it running, as the next recipe says.

### Check a dashboard change running

The tests in `apps/web/test/app` check a screen with every query result
given by hand. This checks it against a real stack, before you push.

1. Have `bun run dev` up (or a stack of your own on other ports, if a
   person's is running in this checkout) and the devtools server running.
   Open the screen in a browser.
2. `find_instances` on what you changed, then `get_state`: the Model,
   props and query results are what the view should be drawing, and no
   query failed.
3. `list_instances`: no Command run failed or was interrupted that you did
   not mean to fail.
4. Do what a person would: click, type, submit. Then `list_entries` from
   where you started and `get_chain` on what it sent: each message did
   what it should, and nothing else ran.
5. Look at it: a screenshot, in dark as well as light if a colour changed,
   and at a phone's width if the layout did.

### Turn a dashboard bug into a test

1. Make it happen in the browser, or with `dispatch`.
2. `list_entries` for the instance gives the messages that led there, in
   order, and `get_state` at the entry where it went wrong gives the query
   results it had.
3. Write a `Story` (or an `HtmlScene`) in `apps/web/test/app` that gives
   those results and sends those messages, and says what should have
   happened. See it fail, then fix the screen.

### Add a control plane screen

As "Add a dashboard screen", in `apps/web/src/admin`:

1. Its address in `admin/routes.ts`, with what narrows it in `search`, and
   in `ScreenRoute` so the layout draws it.
2. A `Query` per read in `admin/queries/`, on `AdminClient`, failures
   mapped with `Failure.from`; give it the tag of what it reads
   (`queries/tags.ts`). A usage read is a query of its own, apart from
   the directory's, with `UsageTag` and a minute's `refetchInterval`.
3. The component in `admin/pages/`, exported as `XPageNoDeps` and `XPage`.
   A command that changes something names `LogTag` in `invalidates`, as
   every change is in the operator log, and asks first with
   `ReasonDialog`. One exception, decided by the owner: running the
   canary (`RunCanary` on the Canary screen) is logged with no reason and
   no question first, since it only sends webhooks into the canary's own
   environment and changes nothing of a tenant's. Nothing that touches a
   tenant, an account or a key is an exception. A list pages with `Pager` from `#ui/listing`, narrows
   with the filter bar (`#ui/filter-bar`: `FilterSearch` for a fragment,
   `Filter` chips for a choice), and says
   why it could not be read with `Problem`. A detail screen keeps in its
   Model only which question is open, the server's last error for it and
   what was typed to confirm one; the thing itself stays in the query's
   result. A detail screen of something operators act on shows its
   `History`, which links to the Log narrowed to it (`historyHref`).
4. Draw it from `pages/ControlPlane.ts`, in the screen switch and, if the
   sidebar links to it, in a group of `sections` (with its icon in
   `iconOf`); a screen opened from a list goes under that list's item in
   `sidebarItemOf`.
5. Test it in `apps/web/test/admin`, and add its action names to
   `domain/Actions.ts` if it makes new ones.

### Check a control plane screen running

The admin app carries no devtools. Run a stack of your own with sign-in on
and an operator (free ports and a stage of your own, as "Two
`alchemy dev` processes must not share a stage" says), with
`DURABLEHOOKS_AUTH=true` and `DURABLEHOOKS_OPERATORS` naming
`@example.test` addresses (an operator's address needs no sign-up
allowlist), make the operator's account on the API
(`POST /api/auth/sign-up/email`), and open the admin port. After changing the app, `bun run build` and reload: the
running stack does not build it again. Look at each screen in light and
dark and at a phone's width.

### Add a page to the public site

1. Put its words in `apps/web/src/site/Content.ts` and its address in
   `Links.ts`.
2. Write the component in `site/pages/`, inside `Layout`, with a `head`
   that gives its title and description.
3. Render it at its address in `site/Render.ts`.
4. Test what it shows in `apps/web/test/site`.

### Add a docs page

The docs are for people using Durablehooks, not running it: no page tells a
reader to clone the repository or explains the stack's internals. Write
only what the product does today, checked against the code.

Pages are organised by what a person is doing, not by tool, and lead with
the dashboard: where to click, what the screen shows, in its own words
(quote the labels from `apps/web/src/app`). The CLI is one way in: a page
closes with a short "From the terminal" section, and only the CLI's
reference page documents it in full. Where only the CLI can do a thing
(routing, today), say so in one sentence and send the reader to it, without
letting it take over the page.

1. Write `apps/web/content/docs/<name>.md`, starting with frontmatter:
   `title` and `description`. The title is the page's heading, so the body
   starts at `##`. Beyond Markdown, it may use `:::Callout{tone="..."}`,
   `:::Steps` and `:::CodeGroup` (see `packages/docs-kit/README.md`).
2. Add `<name>` to a group of `navigation` in `apps/web/src/site/Docs.ts`.
3. Link other pages by address (`/docs/cli#signing-in`): the build checks
   every docs link and heading, and fails with the file and line.
4. `bun run build` compiles it and its search index, and `bun test` too
   (its preload). Restart a running stack to serve it: the pages are part
   of the Worker.

### Change the database

1. Edit `adapters/sqlite/src/schema.ts`.
2. Run `bun run generate` in `adapters/sqlite` and commit the new migration
   folder with the schema change.
3. Restart `bun run dev`: migrations are read when the stack starts.

Migrations only add. Never edit or delete an applied migration: each
environment's database migrates itself when it is next opened, and an edited
file fails every one of them.

The two D1 databases are migrated when the stack deploys, each from its own
folder in `adapters/d1`: the control database from `src/schema.ts` with
`bun run generate` (into `migrations/`), the Usage database from
`src/usageSchema.ts` with `bun run generate:usage` (into
`usage-migrations/`). The same rule holds for both.

A migration's folder must sort after every migration a database may
already have applied: Alchemy refuses one that sorts before
(`NonLinearMigrationHistoryError`), and stops the deploy. Two branches
that each add one can merge out of order, so after merging, rename the
branch's own folders (never one already deployed) to sort after main's,
and point the first one's snapshot at main's last. Each package's
`MigrationOrder.test.ts` fails when the names stop following the
snapshots' chain; Acme's ledger (`acme/migrations`) is held to it too.

### Add something to the config file

The config file is deliberately small. Add to it only what a milestone
needs.

1. Add it to the Schema the file is checked with:
   `contexts/routing/src/domain/RoutingDefinition.ts`.
2. Mirror it in the types people write against: `apps/cli/src/config.ts`.
3. Cover both in `contexts/routing/test` and `apps/cli/test/ConfigFile.test.ts`.
4. Say it in `apps/web/content/docs/config-file.md`.

What a source's `verify` may say is not routing's to know: routing keeps it
as JSON, and its type in `config.ts` is the registry's own
(`Presets.Verify["Encoded"]`). A new preset, mode or setting of a pattern
changes `contexts/signatures` alone (the next two recipes), and the config
file's types follow. A new key beside `verify` is a routing change, as
above.

### Add a provider

A provider whose scheme fits a pattern (an HMAC, a token, basic
authentication) is data:

1. A preset in `contexts/signatures/src/domain/presets/<Provider>.ts`:
   its name, title, pattern and settings, the secret's label, what it
   looks like and where the provider shows it, a hint for any reason it is
   known to cause, and its `example`, the provider's published signed
   request where there is one (where there is none, one computed apart
   from the code under test, with `node:crypto`, and `from` says so). No
   function anywhere in it.
2. Its line in `Presets.ts`'s `presets`. Nothing else names a provider:
   the config file's type, `dh verify --as`, the dashboard's words and the
   object all read the registry.
3. `contexts/signatures/test/Presets.test.ts` verifies every preset's
   example and fails one that holds a function; add the example's own
   check, apart from the code, beside the others in "the examples,
   checked apart from the code".
4. Test events, if it has any: a file in `packages/fixtures/src/providers/`
   and its line in `Fixtures.ts`; then `dh trigger` and **Send test
   event** offer them.
5. Its row in the table under "Providers" in
   `apps/web/content/docs/verifying-signatures.md`, from what the preset
   says, and in `docs/signatures.md`.

`bun test contexts/signatures packages/fixtures apps/cli apps/web` covers
it.

### Add a pattern

A provider no pattern fits (a key pair, as Discord signs; a signature over
the address, as Twilio's) needs a pattern: code, one module.

1. `contexts/signatures/src/domain/patterns/<Name>.ts`, filling
   `Pattern.ts`'s interface and nothing else: `Settings` (a Schema, with a
   filter for settings that must hold together), `key` (refuse a secret
   that makes no key, with `InvalidSecret`, never quoting it), `verify`
   (every step and the verdict, never a failure for a bad request, the
   time read against `at`, which is the arrival), `sign` (`Option.none()`
   where a signature cannot be made again; otherwise a signature per key
   where the scheme carries several), `signsWith` (which keys `sign`
   signs with, which `sign` itself uses, so a hand-out names only the
   secrets that signed), `goesStale` (whether what `sign`
   makes carries a time a receiver checks: only then is a provider's
   signature made fresh at hand-out), `toleranceSeconds` and `requires`
   (what `sign` reads and does not make, which a test event is given).
2. Its line in `Patterns.ts` (`SettingsOf`, `patterns`, `titles`), and
   its form in `Presets.ts` (`{ as: "<name>", ...fields, mode? }`, in
   `Verify` and `resolve`).
3. Tests beside it in `contexts/signatures/test`, with a provider's
   published example.

Nothing else changes: the object, the API, the CLI and the dashboard run
any scheme the same way, and none branches on a pattern or a provider. If
one seems to need to, the interface is missing something. A new reason
for failing is a change to `FailureReason.ts`, its sentence, and every
`switch` on a reason's tag (the dashboard's `domain/Verdict.ts` has one;
the type checker finds the rest).

### Add a Worker

Declare it in its own package under `apps/`, with `main: import.meta.url`,
then `yield*` it in `alchemy.run.ts`. To call an environment, bind with
`yield* Environment.from(EnvironmentHost)` and use `EnvironmentClient.make`.
Spread `ErrorTail.props` (`adapters/notices-queue`) into its props and
name it in `NotifierWorkerNames.bind`, so the notifier hears its errors.

## Things that will trip you up

- **A request never waits on work another request started.** workerd
  ties I/O to the request that began it, and cancels a request left
  waiting on another's as hung, within milliseconds; its sender sees a 500. Anything a Worker keeps for the isolate (built in its outer
  Effect) must not share work in flight: Effect's `Cache`, `Effect.cached`
  and a `Deferred` all make a second caller wait on the first's. Ingest's
  slug cache did this, and under a burst of webhooks most of them failed.
  Keep only finished answers, and let each request that misses do its own
  work, as `CachedOperatorList.ts` does. `alchemy dev` and the tests do not
  enforce this, so nothing local catches it: look for it in review.
- **Values lose their class across the Worker and object boundary.** Results,
  and any argument that is more than strings and bytes, are sent as the JSON
  form of their Schema (`Schema.toCodecJson`): `EnvironmentCore` and
  `EnvironmentClient` do the encoding and decoding. Errors survive only if
  they are listed in `errors` on the `Environment` class.
- **A failed call to an object fails with Alchemy's `RpcCallError`,** which
  the declared types do not mention. `EnvironmentClient` renames it
  `EnvironmentUnreachable`, so it is visible in the types.
- **An object is reached only through `EnvironmentClient.make`.** It looks
  the object up in the EU jurisdiction (`apps/environment/src/Jurisdiction.ts`),
  where every environment's data is. The unrestricted namespace gives the
  same name a different, empty object, and nothing fails: never call
  `getByName` on it yourself. Local workerd has no jurisdictions, so a
  lookup that skips it still works in `alchemy dev` and every test.
- **`Schema.Record` with a branded or checked key drops entries whose key
  does not match.** It does not fail. Where a bad key must be an error, key
  the record by `Schema.String` and check the keys in a filter, as
  `RoutingDefinition` does.
- **`Cloudflare.SqlMigrations` takes a path from the workspace root.** An
  absolute path differs between deploy time and run time, and the object
  starts without its migrations. Use `migrationsFromWorkspaceRoot`.
- **A file in `apps/` runs in two places:** in Bun while the stack is
  planned, and in workerd when a request arrives. The outer `Effect.gen` of a
  Worker or object runs in both; only the inner one has a request.
- **Do not use `Buffer` in code a Worker runs.** The schema's `bytes` column
  type exists for this reason.
- **The local queue drops a message sent before its consumer has
  registered.** A webhook sent before `alchemy dev` prints `Done` is
  delivered by the sweep 30 seconds later, not at once. Tests are safe:
  `deploy` returns after the consumer is registered.
- **SQLite uses a partial index only when it can see the condition, and
  even then may not.** The sweep's queries and a machine's `take` write
  `status = 'pending'` into the SQL: bound as a parameter, the condition
  cannot match the index. And with no statistics, which nothing gathers in
  an environment's database, the planner may prefer another index, so
  those queries, and the lists and counts narrowed to a delivery's state,
  also name their index with `INDEXED BY`
  (`adapters/sqlite/src/DeliveryRepositorySqlite.ts`), and
  `Migrations.test.ts` checks each one's plan. A new index can change the
  plan of a query that does not name its own.
- **A statement on a Durable Object's SQLite binds at most 100 values.**
  Past that workerd refuses it (`too many SQL variables`), and Bun's SQLite
  would not: a multi-row insert binds a value per column of every row (a
  delivery's is 20), an `IN (...)` list one per item. Write many rows with
  `BoundParameters.insertAll` (`adapters/sqlite/src/BoundParameters.ts`),
  inside the transaction you hold, and split a list with
  `BoundParameters.chunks`. `BunDatabase` refuses past the same limit, so
  a unit test given the most a use case allows catches a statement that
  would fail deployed. D1 has the same limit: a read by a list there sends
  the list as one JSON value (the next note).
- **D1 has no transactions and no `db.batch` in this Drizzle build.** Every
  method of a control-database repository is one statement. Do not call
  `db.transaction` there: it dies at runtime. The ledger
  (`LedgerRepositoryD1.ts`) writes a batch in several statements, each
  harmless to repeat, and passes a list as one JSON value read with
  `json_each`, never as a value per row, so no statement binds more than
  100; its tests' database refuses one that does (`usageSupport.ts`). The
  control database's reads by a list (`findMany`, `listByWorkspaces`) send
  theirs the same way.
- **The control database sends a statement again after a transient
  failure,** below Drizzle and Better Auth alike (`adapters/d1/src/RetryingD1.ts`).
  Which failures count, and which allow a write to be repeated, is decided
  in `TransientFailure.ts` and nowhere else; anything it does not recognise
  fails at once. A 503 from the API or ingest carries `Retry-After`, and
  `dh` asks again on a 503 only when the request is safe to repeat
  (`apps/cli/src/Unavailable.ts`). So the API answers 503 only when asking
  again could help (`apps/api/src/Unavailable.ts`): an object it could not
  reach, or a `PersistenceError` that `TransientFailure.isUnavailable`
  finds the control database behind. Any other store failure is a 500.
- **The cloud sends only to public addresses, except on a local stack.**
  `DURABLEHOOKS_DESTINATIONS` is `public` unless it says `any`, read in the
  outer Effect of the API Worker (which refuses such routing at apply and
  at connect, `InvalidDestination`) and the dispatcher (which refuses it again at
  send, for routing stored before). `bun run dev`, `test/integration/Lanes.ts`
  (`defaults`) and `e2e/support/LocalStack.ts` set `any`, since their receivers are on
  `localhost`, and `alchemy.run.ts` refuses `any` on a deployed stage. A
  new way to start a local stack must set it too, or its deliveries to
  `localhost` are refused. A destination `via: "listen"` is never checked
  by the cloud: `dh listen` decides for itself (`SendTo.ts`), and
  `adapters/http`, which it shares, knows nothing of the rule. Never
  follow a redirect in the sender: its target is not checked.
- **Billing is off unless a stack says so, and Free's allowance moves
  only locally.** `DURABLEHOOKS_BILLING` is off by default, and off with
  sign-in off whatever it says; read in the meter's outer Effect through
  `contexts/billing/src/domain/BillingSettings.ts`, where any other Worker
  that enforces a plan reads it too, never on its own.
  The API Worker and the sign-in system's hook in `Auth.ts` read it the
  same way. Off, the meter tells every environment the terms of no plan,
  the API refuses nothing for a plan and its usage endpoint answers
  `{ billing: false }`, so only `billing.test.ts` sees anything refused. `DURABLEHOOKS_FREE_ALLOWANCE`
  gives Free a smaller allowance so a test passes it with a handful of
  webhooks; `alchemy.run.ts` refuses it on a deployed stage.
- **A custom domain needs its zone in the account being deployed to.**
  `DURABLEHOOKS_DOMAIN` gives each Worker its hostname (the site at the
  domain, `api.`, `in.`). Leave it unset for local work and tests, and for
  any deploy to an account that does not hold the domain's zone: unset,
  Alchemy leaves custom domains alone.
- **A `Config` a Worker needs must be read in its outer Effect,** where the
  Worker is constructed. Alchemy binds what is read there to the deployed
  Worker. One read only inside `fetch` is never bound and comes back as its
  default.
- **Every `Config` a Worker reads in its outer Effect is bound as a
  secret,** whatever its constructor: Alchemy uploads each as
  `secret_text`. So a plain address read that way
  (`DURABLEHOOKS_CANARY_URL`) is not shown back in the Cloudflare
  dashboard either. Read a secret as `Config.Redacted` all the same, so it
  stays redacted while the Worker runs.
- **The canary and the control plane are deployed apart,** by two
  workflows into two accounts, so one can be ahead of the other. The
  contract between them (`packages/api/src/Canary.ts`) only ever grows: a
  field is never removed, renamed or given another meaning, and a new one
  is optional or nullable for its reader. What a report says is in
  sentences the canary writes, so a new scenario or check needs no change
  to the control plane. A report this control plane cannot decode is
  `CanaryUnreadable`, never a broken screen.
- **A test that moves a `TestClock` must not wait on WebCrypto.** A digest
  or an HMAC there is made on real threads, in real time, so the clock can
  step while one is being made, and what the test sees then depends on the
  machine. `CryptoAtOnce` (`packages/testing`, and Acme's own in
  `acme/test/support.ts`) gives the same answers at once; give a new
  clock-driven test that hashes, signs or encrypts the same. Every use case
  of the signatures context hashes.
- **An integration file that wants a canary says so.** `Stack.make` takes
  `canary: { url, token }` and deploys its lane's stack with the two
  settings from it; the lane's other files must ask for the same, or the
  run stops (the `canary` lane is that file's alone). Every other file's
  stack has no canary. Slack
  is the same: `slack: { token, apiUrl }`, a stand-in for its Web API on
  this machine (`notices.test.ts`, which chooses the channels as an
  operator does, through the admin API), and every other file's notifier
  posts nothing.
- **A notice never fails, or holds up, what it announces.** A producer
  sends through `Notices`, which logs and drops what it cannot queue
  within a second. In a Better Auth hook, outside any fiber, hand the send
  to Better Auth's `runInBackground` when the hook is given a context
  (Alchemy keeps the request alive for it with `waitUntil`), as
  `user.create.after` does; a hook given none, as the organization
  plugin's are, waits for the bounded send. A notice carries no tenant's
  data (docs/notices.md, "Privacy"): never a webhook's body or headers, a
  key, a token, a destination's URL or name, or a query string.
- **Only the notifier and the admin Worker hold the Slack app's token.**
  The notifier posts with it; the admin Worker only asks Slack which
  workspace the app is in and which channels it can see, for the
  control plane's Settings, and never posts. CI does not hold it beyond
  passing it to the deploy: a deploy's own line goes through the notices
  queue. It is the app's
  credential: it is read as `Redacted`, sent only in the `Authorization`
  header, the HTTP client's own span (which would record the request) and
  trace propagation are off for those requests (`SlackApi.makeCall`, which
  both use), and no error, log or check's message repeats it. Its API
  address can be changed only to this machine, for the tests' stand-in.
  Acme keeps an incoming webhook of its own and never this token.
- **The notifier's cron triggers run on their own under `alchemy dev`
  and the tests.** The local runtime starts a timer for each expression,
  so its five-minute job may run in the middle of any integration file. A
  test of what a job says runs the job itself, through the runtime's
  route for it (`/cdn-cgi/handler/scheduled?cron=...` on `notifierUrl`),
  and waits for the post: it never counts on its run being the only one.
  No job has an operator behind it: a check reads repositories and
  `UsageReads`, never a control plane use case, and never makes up an
  `Operator` to get past one.
- **A Worker is never its own Tail Worker.** Every Worker but the
  notifier spreads `ErrorTail.props` into its props, so Cloudflare hands
  its traces to the notifier's `tail()`; the notifier must not, or it
  would be invoked by its own invocations without end. A new Worker
  spreads it too, and gets a name in `alchemy.run.ts`'s
  `NotifierWorkerNames.bind`, so its errors are told. Every one of its
  invocations then also invokes the notifier, so `Tail.ts` reads the
  trace and returns, with no I/O, for any invocation that is not an
  error. What our Workers log at error level is told to whoever runs the
  service: log a destination's failure, a 4xx, or anything a tenant did
  wrong at warning or below, never `logError`.
- **`HttpApi.middleware` covers only groups added before it.** Add new
  groups above `.middleware(Authentication)` in `packages/api/src/Api.ts`,
  or they are served without it. The one group below it, `SignInGroup`,
  is there on purpose, and `packages/api/test/Api.test.ts` names it as the
  only endpoint anyone may call.
- **Better Auth swallows whatever a mail callback throws.** It calls
  `sendVerificationOTP` through `runInBackgroundOrAwait`, which logs and
  drops a failure, and Alchemy's `BetterAuth` hands that work to the end of
  the request unless told otherwise. So with mail on, `Auth.ts` gives Better
  Auth no background handler (it then waits for the mail), the callback
  marks the request in Better Auth's request state (`mailFailed`) when the
  mail could not be sent, and the `after` hook turns the mark into a 503
  (`MAIL_NOT_SENT`) on signing up and signing in (`mailPaths`). Asking for
  a code again or for a reset answers the same for an address with no
  account, which is sent nothing, so there a mail that could not be sent
  is only logged: a 503 would say the address has an account. Throwing
  from the callback does nothing.
- **With addresses to confirm, Better Auth turns a refused sign-up into a
  success.** `requireEmailVerification` makes sign-up answer an address
  that has an account as if it were new, and it answers a 403 from the
  `user.create.before` hook the same way, so "Sign-up is closed" would
  become a 200 with no session and no mail. `Auth.ts` asks the policy in a
  `before` hook first.
- **The local simulator gives every request `cf-connecting-ip:
127.0.0.1`.** Its entry Worker sets it when a request has none, so every
  request a local stack or a test makes has one. The limits count no
  loopback address for that reason; a test that means to be limited sends
  the header itself, with an address such as `203.0.113.7`.
- **Local mail is a file, and a test moves the clock in the database.**
  Under `alchemy dev` and the tests, a sent mail's text is written to
  `.alchemy/local/email/text/` (`test/integration/Mailbox.ts` reads it,
  `run.ts` removes what a run wrote). The stack runs on the real
  clock, so `accounts-mail.test.ts` expires a code, or ages an address's
  last code mail, by writing to the stage's control database file with
  `bun:sqlite` (`invitations.test.ts` expires an invitation the same way).
  Every mail names its address in its first line, with a space on either
  side: that is how a test finds a stage's mail, so a new kind must too.
- **Better Auth's `disabledPaths` closes its router, not its server API.**
  The organization plugin's invitation paths are disabled on every
  deployment, and the API Worker still calls `auth.api.createInvitation`
  and the rest. Its rate limits count only requests through the router,
  so an endpoint of ours that calls the server API is limited by us
  (`ClientLimits`). Its other organization paths (a member's role,
  removing a member, leaving, deleting a workspace) are still served by
  its own rules: see `docs/definition.md`, Known gaps.
- **An invitation is written as the person whose request it is.** The
  sign-in system's invitation calls need a session, so `ApiWorker.ts`
  gives `InvitationRepositoryD1` functions that read the request being
  answered from the fiber (`asCaller`) and pass its headers on. Called
  anywhere but in a handler they die: never call `Invitations`' writes
  from a queue, an alarm or a test of the Worker without a request.
- **Better Auth's tables are never in our migrations.** Its migrate step
  creates them when the stack deploys, from the options in
  `apps/api/src/Auth.ts`, and runs again whenever a plugin or field changes
  them: adding `deviceAuthorization` created `deviceCode` that way. Do not
  write a Drizzle migration for one.
- **The dashboard runs under a content security policy**
  (`apps/web/src/worker/AppShell.ts`). Scripts and stylesheets come from
  its own origin only, it may connect only to its own origin, and its one
  font is Geist from Google Fonts. An inline script, a `<style>` element,
  an image or a request to anywhere else is blocked. `style` attributes
  are allowed, for the chart's bars and for where the kit places a menu.
  The site's policy (`worker/Site.ts`) allows no script and no `style`
  attribute at all, with one exception: a docs page loads the docs kit's
  script (`/assets/docs.js`) and may fetch its search index, so its policy
  adds `script-src 'self'` and `connect-src 'self'`. Nothing there is
  inline either. With the devtools on (`apps/web/src/DevTools.ts`),
  the dashboard's policy also allows inline stylesheets, for their panel's
  frame, and connections to their server on `127.0.0.1:4774`. Only
  `alchemy dev` serves that policy: `alchemy.run.ts` refuses
  `DURABLEHOOKS_DEVTOOLS` anywhere else. Product analytics changes nothing
  of it: the PostHog SDK is bundled into the dashboard's own script (the
  `no-external` build, which loads no code from anywhere), and sends to
  `/ember` on the dashboard's own origin, which the web Worker passes on.
  Never add PostHog's hosts to the policy, never take a part of the SDK
  that loads a script (session replay, surveys, its exception
  autocapture, remote configuration, feature flags), and never set an
  option that turns one on.
- **What the dashboard may send to PostHog is decided in one place**
  (`apps/web/src/app/domain/Analytics.ts`). It shows webhook bodies and
  headers, destinations' addresses and newly issued keys, and none of that
  may leave: so nothing a person typed or was shown is sent, only names
  the code chose (a route, a Command, a message's tag), a user id, and an
  error's type, scrubbed message and stack. Never pass a Model, props,
  Command arguments, a message's fields or a query's result to analytics,
  never `capture` from a screen with properties of its own, and never turn
  on autocapture or session replay. A new kind of event goes through
  `AnalyticsLog.ts` or `App.ts`, with a test of what it sends.
- **The linter reads classes only inside `cn(...)`.** A class passed
  straight to `.class("...")`, or handed to a component as text
  (`Card(h, { class: "mt-2" })`), would escape the design rules, so both
  are errors too (`web/classes-through-cn`, in `apps/web/lint/plugin.js`).
  Write `{ class: cn("mt-2") }`.
- **A scene shows a screen's own markup, not a child component's.** A
  `Filter` or a `CopyButton` inside a screen is not drawn in that screen's
  `HtmlScene`: say what the child reported with `s.childEmit(Filter, key,
FilterEvents.Picked({ value }))`, and test the child in a scene of its
  own.
- **An optional slot of a view function needs a default of `never`.**
  `<C extends View.Input<Msg, unknown> = never>`: left out, an omitted
  slot widens the screen's requirements to `unknown`, and the error
  appears far away, where the app is mounted.
- **The web Worker's bundle keeps Effect UI's side effects**
  (`build.pure` in `worker/WebWorker.ts`). Alchemy marks top-level calls
  in `@effect/*` as removable, and Effect UI registers how a document's
  head is put together with one. Without it the site renders with no
  title, description or language, and nothing fails: an integration test
  checks for them.
- **A passkey's relying party ID is for good.** Every passkey is bound to
  the ID it was made for, and voided by any change to it: a different
  `DURABLEHOOKS_DOMAIN`, or the dashboard or control plane served outside
  it. Decide it only in `RelyingParty.ts`, and never give an ID to an
  address that will move (`workers.dev`). The plugin's table is migrated
  even where passkeys are off: Better Auth's migration is planned from the
  options built while the stack is planned, when the origins are unknown
  (`Planning`), so the plugin is loaded then for its table alone.
- **Better Auth rate-limits `GET /api/auth/device`** to five calls per code
  lifetime when it runs in production. The dashboard asks once per code
  (`ReviewCode`, never stale); do not poll it.
- **The docs' manifest is generated, not committed.** `Build.ts` writes
  `apps/web/generated/docs-manifest.json`, and `src/generated.d.ts` types
  it as `unknown`, so a checkout typechecks before its first build. It is
  imported only when the pages are rendered (`DocsManifest.load`), never
  when a module loads: `alchemy.run.ts` imports the web Worker before it
  has run the build, so an import at the top of a file stops a fresh
  checkout's first deploy. `bun test` writes it in its preload
  (`apps/web/test/preload.ts`); a script that renders the site some other
  way must run `buildDocs()` first.
- **The docs kit's stylesheet comes last in `main.css`.** It adds colours
  to the theme, and Tailwind's palette reset above it would remove them if
  it came after. Its classes are linted against `packages/docs-kit/host.css`,
  the theme a host promises it, not against ours.
- **The stylesheet and the dashboard's script are built when the stack
  starts.** `alchemy.run.ts` runs `apps/web/src/Build.ts` before it plans
  the web Worker, whose static assets are `apps/web/dist`, and the admin
  Worker, whose static assets are `apps/web/dist-admin` (the control
  plane's `admin.js` and `admin.css`). Never put a file for the control
  plane in `dist/`: the public origin serves all of it, and
  `apps/web/test/Build.test.ts` checks that nothing of the control plane
  is there. A running
  `bun run dev` does not build again when the source changes: run
  `bun run --filter @durablehooks/web dev` beside it (it builds with the
  devtools, as `bun run dev` does), and reload without
  the cache (the local asset server keeps answering "not modified" for a
  file it has served before). The site's pages are part of the Worker, so
  a change to one needs the stack restarted.
- **Locally, a cookie reaches every port of `localhost`.** Cookies are not
  kept apart by port, so a session made on the local web origin (4402) is
  also sent to the local admin origin (4403): a tenant signed in to the
  dashboard who opens the control plane is shown "This account is not an
  operator", not the way in. Deployed, the origins are different hosts and
  this cannot happen.
- **The control plane's document is written by hand.** The admin Worker
  cannot import `apps/web/src/Head.ts`, so `apps/admin/src/AdminShell.ts`
  has its own copy of the font, the icon and the meta tags, and names the
  built files `Build.ts` writes. Change one, and change the other.
- **A Worker another Worker binds to is declared as a tag, apart from its
  implementation,** as `ApiWorker` and `EnvironmentHost` are. Imported
  whole, a Worker's code is bundled into the importer and run there.
- **The web Worker passes requests on under its own address,** not the API
  Worker's. A service binding ignores the address for routing, and Better
  Auth compares it with the `Origin` header and sets its cookie for the
  host it sees. Change that and sign-in from the dashboard fails with
  "Invalid origin".
- **What a browser's passkey sheet answers stays in one Command.** It is
  not a password, but it signs in for a few minutes, so it goes from the
  browser service (`services/WebAuthn.ts`, in each app) straight into the
  request inside the Command that asked for the challenge
  (`SignInWithPasskey`, `AddPasskey`), and never into a message, a Model or
  a prop, where the devtools would show it. A test gives the service a
  stand-in; only the journeys see a real sheet, in Chrome with a virtual
  authenticator (`Chrome.Page.addAuthenticator`), which belongs to that one
  Chrome: a journey that needs a passkey is one browser throughout, and
  signs out of the dashboard before it opens the control plane, since
  locally its cookie reaches every port.
- **A form in the dashboard is not controlled.** Its fields are read from
  the `submit` event's `entries`, so a scene test cannot type into one:
  test what a submission does with a `Story` and the form's message.
- **A view's array of children nests one level only.** A helper that
  returns an array (several dialogs) put inside another array the view
  returns fails to type-check far from the cause: spread it
  (`...dialogs(environment)`).
- **A count shown beside a label needs a space of its own,** or a screen
  reader hears "Failed40". Give the space as a child, not as CSS.
- **A dashboard query does not poll on its own.** What happens in an
  environment is pushed (`services/Watcher.ts`): `EnvironmentPage` turns
  it into `ReadAgain`, which invalidates `DeliveriesTag`, `RoutingTag` or
  `VerificationTag`, and while the socket is down the watcher asks every
  five seconds the same way. A query of an environment's data carries the
  tag of what it reads and `refetchInterval: WatchRules.safetyRead`, a
  minute, as a safety net. Give it a five-second interval and it polls
  even while the page says **Live**; give it no tag and nothing pushed
  ever reaches it. A request's own timeline (`GetTimeline`) is not
  under `DeliveriesTag`: a change names the request it is about,
  and only that request's entry is read again (`requestOwn`, and
  `RequestTag` for a change that cannot say whose, or a read about more
  than `WatchRules.requestsNamedAtMost`). Nothing of an environment is read
  before its watcher's stream has begun: `EnvironmentPage` holds its
  screens, its count and the sidebar's presence until the watcher says
  `Ready` (at most `WatchRules.holdMillis`), marks everything stale while
  nothing shows it (`OpenScreens`), and then shows them, so each query is
  read once and no row written in between is missed. Their first reads
  count as a read under way for up to a second (`AwaitFirstReads`), so a
  change pushed meanwhile waits rather than restarting them. A new query a
  screen reads before that would need the first stream's gap read again.
  Only presence (`GetPresence`) polls, because it is not in the change log:
  `ListenerChanged` reads the shown environment's at once (`ReadAgain`
  with `presence`, which also reads the list of environments, where the
  directory's record of the machine is), and the half-minute poll stays
  for a machine that vanishes without closing, which nothing announces.
- **`local` names three things; keep them apart.** `dh --local` and
  `dh use local` mean the local stack (`alchemy dev`, sign-in off). A
  member's local environment is a hosted environment whose name is
  `local`: `dh` reaches it by its slug (`dh use <slug>`), never by that
  name, which `dh use` takes for the stack, and which many members share.
  And `EnvironmentId.local` is the stack's default environment. The
  dashboard tells a local environment by `localTo`, never by its name.
- **Every command the dashboard prints to connect a machine is in
  `domain/Local.ts`,** and each
  must be one `dh` runs today, flags where it takes them. Change a flag in
  `apps/cli` and change it there, in its table of tests, and in the
  journey, which runs exactly what the page shows.
- **A new frame to watchers must be one old clients skip.** `dh tail` and
  the dashboard ignore a frame they cannot decode (`Tail.ts`,
  `services/Watcher.ts`); keep it so, and add the case to both
  `TailRules.onFrame` and `WatchRules.onFrame`, or the protocol's version
  has to change.
- **A list that opens a row beside it leaves the open row out of its
  read.** The open row is in the list's search (`request`, `event`), so a
  query whose args spread the search would be a new entry, and the list
  read again, every time a row opens, moves or closes. Give the list's
  query the search without it (`listArgs`), and test it with the scene's
  `queryInfo`.
- **Invalidating a query restarts a read of it in flight.** The cache
  interrupts the fetch and starts another, so a tag invalidated more often
  than its reads take is never read to the end. `EnvironmentPage` asks for
  one `ReadAgain` at a time for that reason: it is issued with
  `Command.afterRefetch`, and what is asked for meanwhile waits for
  `FinishedReading` (`WatchRules.ask`, `landed`). Do not run `ReadAgain`
  past that, and in a story end its wait with `loaded` on a query of the
  page's own that it invalidated. A command on a screen of an environment
  goes round it the other way, by invalidating what it changed after the
  watcher's read of the same change began: so such a command takes
  `pushed` (`WatchRules.pushes` of the page's `freshness`) and
  invalidates nothing while it is true (`unlessPushed` in
  `queries/tags.ts`), since the change is pushed and read in turn. Give
  a new one the same.
- **"Live" is said only while the socket is up.** `EnvironmentPage`
  draws it in the bar over the Overview and over a list's newest page
  (`saysFreshness`), with `Freshness` (`components/Parts.ts`), never with
  `Live` from `#ui/status` directly; an older page of a list says
  nothing, since nothing changes it. Screens still get the `freshness`
  prop, for `pushed`. A journey that waits for "Live" before it sends a webhook
  proves the push: then nothing else would show it within a minute.
- **A Worker that must name another's address is given it by the stack.**
  `alchemy.run.ts` binds the web Worker's `url` into the API Worker
  (`apps/api/src/WebOrigin.ts`: trusted origin, where `/device` sends
  people), the admin Worker's (`apps/api/src/AdminOrigin.ts`: trusted
  origin for operators' sign-in) and the ingest Worker's too
  (`apps/api/src/IngestOrigin.ts`:
  what `GET /v1/addresses` answers, the one source clients have for it),
  and the admin Worker's into the notifier too
  (`apps/notifier/src/ControlPlane.ts`: the control plane's Log, which a
  notice of an operator's action links to), as plain-text bindings of the `url` Alchemy reports: the custom domain,
  else `workers.dev`, else the local server. Its own address a Worker gets
  from `Cloudflare.Worker.URL`, as Better Auth's base URL does in
  `apps/api/src/Auth.ts`.
  Never build an address from the domain or a port, and never read one
  from a request: the web Worker binds the API Worker, and Alchemy resolves
  that cycle by pre-creating both. The value is read from the Worker's
  environment, so it is unknown while the stack is planned; code that
  needs it must cope with its absence there.
- **`dh` finds the local stack by `DURABLEHOOKS_DEV_API_PORT`,** the
  variable the stack is started with; where its ingest is, the local API
  says. The hosted integration test points it at a stand-in server, and
  the end-to-end tests at the run's own stack, so `--local` never reaches a
  stack someone else is running.
- **A `dh` told nothing goes to the real hosted service.** A test that
  runs `dh` sets `DURABLEHOOKS_HOSTED_API_URL`, which moves it: to the
  run's hosted stack for a stranger's `dh` (`hosted` in `e2e/support/Dh.ts`),
  and otherwise to an address where nothing answers, after writing what
  `dh use local` leaves, as a developer here has run it once. In this
  repository, run `bun dh use local` once before `bun dh` against
  `bun run dev`.
- **A `dh` command that changes something says where on stderr.** Stdout is
  only the result, so `--json` output stays exactly the API's encoding. Keep
  it that way in a new command.
- **The admin API's paths must be none of the public API's.** The web
  Worker passes every `/v1` path on to the API Worker, and the tests check
  that the public API and the web origin answer the admin API's paths as
  any unknown one. A control-plane endpoint named like a public one
  (`/v1/workspaces`) would be answered by the public API instead.
- **An operator's action goes through `OperatorLog.record`,** never
  straight to a repository. It writes the action before running it, and a
  failure to write stops the action. D1 cannot make the two one write, so
  a row that stays `started` means the end could not be recorded. Going
  through it is also what tells whoever runs the service (the log's
  listener, docs/notices.md): an action written some other way is in
  neither the Log nor Slack.
- **A Better Auth hook runs outside any fiber.** `databaseHooks` are
  promises, called from inside Better Auth's handler, so an Effect asked
  there is run with `Effect.runPromise`. A statement on the control
  database needs nothing from the request but a scope (Alchemy's D1 client
  is built once per scope), so `Auth.ts` runs each question in
  `Effect.scoped` and turns any failure into a thrown `APIError` 503:
  any other error there becomes a 500, or on sign-up a 422.
- **Better Auth writes its dates as ISO text on SQLite.** Declare them as
  `text` in `authTables.ts` and decode them with `StoredDate`; they sort
  correctly as text. `adapters/d1/test/support.ts` creates Better Auth's
  tables as it does on SQLite, for the tests: never in our migrations.
- **An integration file's settings are its lane's, never `process.env`**
  (Conventions, "Tests"). A file whose stack must differ from the others'
  (sign-in, mail, a canary, `DURABLEHOOKS_DESTINATIONS=public`, a stack
  deployed again with another setting, `Stack.redeploy`) gets a lane of
  its own. The `tests/no-env-writes` lint refuses a file that writes
  `process.env`, since what it writes reaches the files of its lane that
  run after it: a one-second
  `DURABLEHOOKS_USAGE_FLUSH_SECONDS` left set once woke the relay file's
  object every second, and its eviction test failed on CI alone.
- **A stack under test runs every wait near zero; a deployed one never
  does.** The default retry waits add up to 24 hours, usage is flushed
  every five minutes, a queue's batch is gathered for seconds, `dh login`
  asks every two seconds and an address is mailed one code a minute, and
  the stacks under test run in real time. So every integration stack
  (`Lanes.defaults`, which a lane overrides in its settings) and every
  end-to-end stack (`e2e/support/LocalStack.ts`, which exports
  `attemptsUntilFailed`) is started with
  `DURABLEHOOKS_RETRY_SECONDS=0.02,0.02`,
  `DURABLEHOOKS_USAGE_FLUSH_SECONDS=0.05` (both seconds, decimals allowed,
  `SecondsFromString` in `packages/kernel`, read by
  `apps/environment/src/Schedules.ts`), `DURABLEHOOKS_QUEUE_BATCH_WAIT=0
millis` (every queue consumer's, `adapters/notices-queue`'s
  `QueueBatchWait.ts`), `DURABLEHOOKS_DEVICE_POLL_SECONDS=0` and
  `DURABLEHOOKS_CODE_MAIL_INTERVAL=0 millis` (`apps/api/src/SignInWaits.ts`).
  `alchemy.run.ts` refuses the last three on a deployed stage, and the
  first two under a second. A destination that must fail at its first
  failed attempt says `retries: 0` in routing. A `Retry-After` lengthens a
  wait past the setting, up to 24 hours, and asks at least a second: a
  test's receiver that answers one asks for that wait, so keep it to `1`.
  A timing rule is proven in a unit test with the `TestClock` (give the
  layer its waits, `testLayerWith` in `adapters/sqlite/test/support.ts`);
  a stack under test proves only the wiring, waiting for what happens
  (`tests/no-waiting` refuses a sleep there, and `Budget.ts` gives an
  integration test three seconds). A file that must see a real wait sets
  it in its lane, as the `mail` lane sets the minute between codes.
- **A failed delivery is `pending` until its retries run out.** "Failed"
  after one attempt is true only of a delivery a machine sends, or with no
  retries configured. A pending delivery may have attempts behind it:
  read `readyAt` and `attemptCount`, not the status alone, to say what it
  is doing (`app/domain/DeliveryState.ts` does this for the dashboard).
- **A delivery's `url` and `timeoutSeconds` are not fixed.** They follow
  the destination in routing each time the delivery is handed out. Where
  an old attempt went is on the attempt (`Attempt.url`), not the delivery.
- **Emptying an object's storage does not stop its migrations.**
  `Drizzle.DurableObject` applies whatever the history table
  (`__alchemy_migrations`) lacks each time an instance is constructed, and
  `storage.deleteAll()` drops that table with the rest. An emptied object
  that is constructed again recreates every table, empty, and goes on as a
  new environment. So a purge writes a marker after emptying storage, and
  the instance reads it before it opens the database: one that finds it
  opens nothing and refuses everything. Do not restart an object with
  `state.abort` to get there sooner: a reset breaks the stubs other
  Workers hold, and their next calls fail as unreachable. And
  `deleteAll()` does not close sockets: close them first.
- **An error an object fails with crosses as plain data.** Alchemy sends a
  failure as `{ _tag, ...fields }` by structured clone, so a field that is a
  class instance (a `DateTime`) fails the call with a `DataCloneError`,
  which arrives as `RpcCallError`. Give an error in `errors` only strings,
  numbers and plain values.
- **An object has one alarm, and four askers.** Never use the alarm
  outside `apps/environment/src/Alarm.ts`: it alone takes the
  `AlarmStore` port, and `EnvironmentLive.ts`, which fills that port, is
  the only other code that calls `setAlarm`, `getAlarm` or `deleteAlarm`.
  A second caller would move another's wake-up. The sweep asks through
  `Wakeup`, usage through `UsageWakeup`, alerts through `AlertsWakeup`
  and retention through `RetentionWakeup`; each has its own time, kept
  in storage, and the alarm is the earliest. A pause takes back only the
  sweep's, a purge all. When it fires the sweep runs every time, and the
  usage report, held alerts and retention's pruning only once their own
  time has come. Another asker gets a time of
  its own there (`AlarmTimes.ts`), never a call of its own. The relay sets
  none: everything it must do later is a pending delivery's `dueAt`, which
  the sweep already wakes for, and a watcher's old socket is closed when
  `publish` next comes across it. Alchemy's `makeCallback` and `scheduleEvent`
  keep their jobs on the same native alarm, so they are out too.
- **The object's runtime handlers are not checked by the types.** `fetch`,
  `alarm` and the `webSocket*` handlers are returned beside the calls of
  `EnvironmentRpc`, and only those are checked: a misspelt handler, or a
  frame no case handles, compiles and is never called. Every path you add
  to one needs a test that reaches it, on the object in Bun
  (`apps/environment/test/Listening.test.ts` and its neighbours), and each
  handler is reached once through the real runtime
  (`test/integration/relay.test.ts`).
- **`state.getWebSockets` lists sockets that are dead or closing.** A
  replaced socket stays listed for a while, and a closed laptop's stays
  open on the server until the network gives up. Pick the listener's
  socket only through `listener` in `RelaySockets.ts`: presence, the
  nudge, the takeover and who may `Take` all go through it. Watchers go
  through `watchers` in `WatcherSockets.ts` the same way.
- **The heartbeat is the runtime's auto-response,** a text `ping` answered
  `pong` without waking the object. Alchemy's RPC-over-WebSocket transport
  insists on owning that pair, so it cannot share the environment object
  with the relay.
- **An upgrade through the web Worker is not forwarded like a request.**
  Its forwarder re-sends a request through an HTTP client, which turns a
  101 into an ordinary response and loses the socket. So an upgrade on a
  forwarded path goes to the service binding raw (`passUpgrade` in
  `WebWorker.ts`, through Alchemy's `fromCloudflareFetcher`). Keep it so if
  you change the forwarder. `dh` is still given the API Worker's own
  address (`api.<domain>`).
- **Every call of the environment object that writes to the change log is
  followed by `publish`,** which sends watchers the rows written since
  each was last sent any (`published` in `EnvironmentCore.ts`). Nothing in
  the contexts announces a write: a new call, alarm path or socket frame
  that can write must be wrapped too, or watchers see its rows only when
  something else writes. `publish` never fails the call it follows.
- **A watcher's socket is never a listener's.** It is tagged `watcher`,
  and everything about listeners reads only sockets tagged `listener`.
  `webSocketMessage` in `EnvironmentCore.ts` sends a watcher's frames to
  `WatcherSockets.ts` by its tag; a watcher may send only `ping`.
- **CI deploys `prod` with a token that can do only what the stack does
  today.** A new kind of Cloudflare resource or binding (an R2 bucket, a KV
  namespace, a custom domain) needs its permission added to that token
  before the merge, or the deploy after it fails with a 403, possibly
  after applying the rest. No test catches this: the tests run in local
  simulators, and pull requests never see the token. The permissions are
  the bootstrap stack's, in `bootstrap/src/CiDeployToken.ts`: add the new
  one there in the same change, say in the pull request that the
  bootstrap must run before it merges, and have whoever runs the service
  run it (`bun run bootstrap`, which updates the token in place).
- **`DURABLEHOOKS_OPERATORS` is a variable only locally.** On a deployed
  stage it is a Secrets Store secret the stack looks up, and setting the
  variable there does nothing. Never read it through `Config` in a
  Worker's code: Alchemy would bind what it read as plain text, under the
  name the secret is bound with. `OperatorListSecret.ts` reads it past
  that, for the local secret only. A deploy to an account without the
  secret stops and says to run the bootstrap, which makes it.
- **Two `alchemy dev` processes must not share a stage.** They share state
  and the environments' SQLite files. If a dev stack is already running in
  this checkout (check who holds port 4400 before starting one), give yours
  its own: `DURABLEHOOKS_DEV_INGEST_PORT=4600 DURABLEHOOKS_DEV_API_PORT=4601
DURABLEHOOKS_DEV_WEB_PORT=4602 DURABLEHOOKS_DEV_ADMIN_PORT=4603
bun alchemy dev --stage dev_<name>`.
- **Stop a dev stack by its own process tree.** Other projects on the same
  machine may be running `alchemy dev` too, and so may a person in this one:
  never `pkill` by a pattern, and never stop a process you did not start.
- **The integration lanes run at once, and share the machine.** Each lane
  is a `bun test` process with a stage, ports and a stack of its own, and
  its files run one after another on that stack (`test/integration/run.ts`).
  At most a lane for every six cores runs at a time (`--concurrency`): a
  lane is a dozen workerd processes, and CPU-bound tests slow when lanes
  contend. Lanes share two things. The folder the simulator writes mail
  to: an address no other run uses (`Lanes.person`) keeps a lane's mail
  its own, and `run.ts` removes what the run wrote once every lane has
  ended. And the
  Workers' bundles (`test/support/BundleCache.ts`): a stack started with
  the cache never follows an edit, which is why `bun run dev` and
  `e2e:up` leave it off. Each lane removes what its stage left in
  `.alchemy/` when it ends (`preload.ts`), and only what it created.
- **The end-to-end tests clean up after themselves, and after runs that
  could not.** Each stack gets a stage `e2e_<random>` and free ports; on any
  ending its process tree is stopped and its files in `.alchemy/` removed.
  A run killed outright leaves entries in `.alchemy/e2e/`, which the next run
  (or `bun run e2e:reap`) uses to finish the job. `bun run e2e:up` keeps
  the stacks up between runs; stop it with Ctrl-C or `bun run e2e:down`,
  never by killing its processes one by one.
- **The devtools server keeps a session after its page has gone.** Read
  tools still answer for a closed tab, and the newest connected session is
  the default, so pass `session` when two pages are open. The server reads
  `apps/web/src/DevTools.ts` when it starts: restart it after a change
  there.
- **A signature's timestamp is read against when the webhook arrived,**
  never the clock. `Pattern.verify` is given the arrival (`receivedAt`),
  so checking a held webhook again a week later reads it as it arrived.
  Pass the arrival in anything new that checks.
- **A preset is data, and nothing branches on a provider.** A preset file
  holds no function (the registry's test walks each one), and the object,
  the API, `dh` and the dashboard run any scheme through `Scheme.ts`
  without asking which provider or pattern it is. A provider that seems to
  need code of its own needs a pattern ("Add a pattern").
- **The service never shows the signature it expected,** and nothing
  signs a body and hands the signature back. Either would sign any body
  for whoever can read a request. A check's steps carry a secret's last
  four and never a signature; a test event's answer carries no headers.
- **A secret is `Redacted` from end to end.** In a form it is read on
  submit as `Schema.Redacted`, in the API's payloads and answers it is
  `Redacted`, and in `dh` from the moment it is read. Between the API
  Worker and the object it crosses as text (`SetSourceSecretWire`,
  `RevealedSecretWire`), on a call nothing logs or traces: never log,
  span or put in an error anything of such a call's arguments or answer.
  A provider's secret is never read back at all.
- **A delivery is signed, then claimed.** Other calls to the object are
  taken to run while WebCrypto is waited on, so a hand-out reads the
  delivery, signs, and claims it with a write that applies only over the
  delivery as it was read (`saveIfUnchanged`); a hand-out that lost
  finds nothing, and a machine's `Take` reads the next. Never claim first
  and sign after: its release is one more write that can fail.
- **A delivery that cannot be signed is not sent, and not claimed.** A
  secrets key or a secret that cannot be read fails the hand-out with
  `SigningUnavailable` and writes nothing: the dispatcher hands its
  message back, the sweep offers it again. Never send one unsigned.
- **A sender's `x-durablehooks-*` headers are dropped**
  (`ForwardedHeaders.ts`), so `x-durablehooks-verified` and
  `x-durablehooks-test` can only be ours. A new header of ours goes under
  that prefix.
- **We never replace or remove a header the sender sent, except to make
  fresh a signature we verified.** Ours goes on a delivery under
  `webhook-*` only when the sender sent none of those three, or all three
  as Standard Webhooks writes them (then beside its signature, over its id
  and time). Any other `webhook-*` of the sender's (a provider's own
  `webhook-signature` in hex) goes as sent, and that delivery carries no
  signature of ours (`DeliveryHeaders.ts`, docs/definition.md, "Known
  gaps"). A verified request's id is the one its scheme read at receive,
  used as it is at hand-out.
- **A secret set or rolled with nothing kept is the only one.** Every
  other secret of its name, previous ones an earlier roll kept included,
  is deleted in the same transaction (`SecretRepositorySqlite.ts`), so a
  leaked one stops at once.
- **The secrets key is a Secrets Store secret per keyring line, which
  the bootstrap makes, once.** Its kept key (`bootstrap/src/KeptKey.ts`)
  generates it and the bootstrap's state keeps it; a sealing or reading
  one is protected and never adopted, `--adopt` included, except in a
  restore, since a new key loses every secret stored under it. Only the
  environment Worker binds them. `DURABLEHOOKS_SECRETS_KEY` (and `_<n>`)
  is a variable only locally, read past the Worker's own configuration
  as the operators' list is (`SecretsKeySecret.ts`); unset, a local stack
  uses a development key per version everyone can read. A deploy to an
  account without a key stops and says to run the bootstrap.
- **The keyring changes only as its comment says.** A version's number is
  never used again; a new one is added `reading` and the bootstrap run
  before the deploy that binds it; a line is deleted only after a run of
  the bootstrap saw it `retiring`, and only once every environment was
  resealed (`resealSecrets`). `DURABLEHOOKS_SECRETS_KEYRING` overrides it
  on a local stack only, for tests; `alchemy.run.ts` refuses it anywhere
  else. A key is printed only by `bun run bootstrap:key`, never logged,
  spanned or put in an error: say a version and its fingerprint.
- **Locally each Secrets Store secret is in a store of its own.** The
  simulator seeds its secrets at once, and two written into one store
  fail on its file's lock (`SQLITE_BUSY`). A new account secret declared
  through `AccountSecret.ts` gives its own `localStore`.
- **`HttpApi` answers a payload its Schema refuses with an empty 400.** A
  check whose message matters is made in the handler, after access: the
  apply endpoint takes the routing context's plain Schema, and the API
  Worker checks each source's `verify` with `SourcesVerify.refusedVerify`
  (`InvalidVerify`, naming the source); the object checks again. The
  connect endpoint takes plain strings, read by `Connections.read` in
  `packages/api` (`InvalidConnection`, `InvalidDestination`).
- **A Schema drops a key it does not know, silently.** A misspelt key in
  routing would be a setting not applied (`verfiy`: a source that does not
  verify). So a source keeps its unknown keys (`Source` in
  `RoutingDefinition.ts`) and `refusedVerify` refuses them by name, and a
  key inside `verify` no form takes, on the server and in `dh apply`;
  `dh apply` also refuses any unknown key anywhere in the config file
  (`unknownKeys`). Routing in force is read leniently, as stored. A new
  key beside `verify` goes in `sourceFields`, or it is refused.
- **The sources' overview lists at most fifty sources routing does not
  name,** the busiest first, and says how many more (`unlisted`): anybody
  can post to any well-formed source name, and each listed source is two
  reads in the object that also serves ingest (`seenSourcesCap`).
- **A held request has no delivery,** so it is also listed under
  `deliveries=none`, the Requests screen's **Not routed** filter included,
  though its row says "Held" there. Narrowed by both, the list is the
  held ones.
- **A secret set for a source is checked against the scheme routing has
  then.** One a later `verify` cannot use is passed over when a webhook is
  checked, and with none left the verdict is `NoSecret`, not a defect.
- **Verdict counts begin with their migration,** as the other counts do:
  the day's verified, failed and held, and `requests_rejected`, have no
  backfill.
- **A test event's request and deliveries are on no usage meter; its
  attempts are.** They are real sends to a real destination. A released
  request is counted on `requests`, and its deliveries on `deliveries`
  and `billable`, when it is released; its `requests_rejected` stays.
- **On a source's screen, what comes and goes is keyed.** An element added
  or removed before a component's position draws the component anew, and
  what a person just did in it (a test event's result) is gone. The
  source screen's banner, address and columns carry keys for that reason
  (`SourcePage.ts`); keep them, and key anything new that comes and goes.
- **Every command the dashboard prints about signatures is in
  `domain/SignatureCommands.ts`,** and about routing (`dh apply`, the
  lines **Add to config** gives, as `dh apply` prints them when the file
  is behind) in `domain/RoutingCommands.ts`, as those of
  connecting a machine are in `domain/Local.ts`, each one `dh` runs today,
  in a table of tests.
  Change a flag in `apps/cli` and change it there.
- **The docs show the dashboard's snippets word for word.**
  `apps/web/content/docs/signed-deliveries.md` has each of
  `domain/VerifySnippets.ts`'s, and a test in `apps/web/test/site` fails
  when they part. Change both.
- **Acme's verifying scenarios are not sent to a service that is behind.**
  Acme and the service are deployed apart: against a service that refuses
  `sources`, drops it, or has no secret endpoints, a run leaves `verified`
  and `forged` out and says why, and so does the report, never judging
  them wrong.
- **A second code to one address within a minute is not sent, and nothing
  says so.** Signing up and then asking for a reset at once leaves the
  reset's mail unsent, and the sign-up's code is no use to it: a code
  that confirms an address is refused where a reset's is asked for
  (`/email-otp/reset-password`), so the reset waits a minute and asks
  again. "Send the code again"
  on the way in therefore never promises a mail (`WayIn.sentAgain`), and a
  journey that needs a second mail within the minute asks again until it
  comes, as the page tells a person to (`hosted/sign-in-page`).
- **The way in never moves an address it does not own.** A person signed
  out at `/device?user_code=...` who signs up is asked for the code on the
  same address, so `dh login`'s approval follows. A step pushed onto the
  history there would lose where they were going: add a step to
  `SignInPage.ts`'s `stepAt` and `addressOf`, never a `Router.push` of
  your own from a step.

## Vendored repositories

`repos/` holds the source of the libraries this project builds on, as
reference material. `bun install` puts them there (or run
`bun run repos:sync`), each at exactly what the workspace catalog pins (a
release tag, or for Effect UI the commit its snapshot was built from), so
they match the code that runs. They are gitignored but searchable.

- Treat `repos/` as read-only. Do not edit it, and do not import from it:
  code imports from the normal package dependencies.
- Each tag or commit is fetched once per machine, into
  `~/.cache/durablehooks/repos/`, and copied into each checkout without
  `.git`. The copies are plain
  folders, not nested repositories, on purpose: T3 Code would give a nested
  repository a worktree of its own in every thread and initialise its
  submodules (Alchemy's are 1.6 GB). `t3.json` also tells it to leave
  `repos/` alone. Do not turn them back into clones.
- Prefer patterns, examples and APIs from the vendored source over memory,
  generated guesses or web search results. Both libraries move fast, and
  memory of them is often out of date.

### Effect

- `repos/effect/LLMS.md`: read first.
- `repos/effect/ai-docs/src/`: worked examples, by topic.
- `repos/effect/packages/effect/src/`: the source. `Schema.ts`, `http/`,
  `http-api/`, `cli/`, `crypto/`, `sql/`.
- `repos/effect/packages/*/test/`: how a module is meant to be used.

### Effect UI

- `repos/ui/LLMS.md`: read first.
- `repos/ui/ai-docs/src/10_ui/`: one worked example per topic, and under
  `fixtures/` a small app laid out the way the dashboard is.
- `repos/ui/packages/ui/src/`: the source. `Component.ts`, `Query.ts`,
  `Command.ts`, `Router.ts`, `html/`, and `testing/` for the test harness.
- `repos/ui/examples/`: runnable apps. `auth` and `routing` are the
  closest to the dashboard.

To move to a newer Effect UI, set the `@effect/ui`, `@effect/ui-kit` and
`@effect/ui-devtools` entries of the workspace catalog to the snapshots of
the newest commit of `Effect-TS/ui`, all by the same full hash, and run
`bun install`: the reference clone follows.

### Alchemy

- `repos/alchemy/examples/`: runnable projects. The closest to this one are
  `cloudflare-durable-object-sql` and `monorepo-single-stack`.
- `repos/alchemy/website/src/content/docs/`: the documentation source.
  `cloudflare/compute/durable-objects.mdx` and
  `cloudflare/compute/cross-worker-durable-object.mdx` cover the patterns
  used here.
- `repos/alchemy/packages/cloudflare/src/Workers/`: Workers, Durable Objects
  and the calls between them.
- `repos/alchemy/packages/drizzle/src/Cloudflare.ts`: Drizzle on Durable
  Object SQLite.
- `repos/alchemy/packages/integration-tests/test/Cloudflare/Workers/fixtures/`:
  small, complete examples of each binding.
