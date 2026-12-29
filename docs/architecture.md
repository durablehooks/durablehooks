# Architecture

Paths are relative to the repository root. See [authorization](authorization.md) for access decisions and [runtime constraints](pitfalls.md) for failure modes.

## The two builds

`Stack.ts` wires the shared Workers. The full checkout adds the hosted
Workers in `alchemy.run.ts`. The API and meter import `Edition.ts` for
workspace provisioning, billing and usage terms.

`bun run selfhost <new-directory>` copies the core into a separate tree.
It excludes [the ELv2 paths](../cloud.json), installs each Worker’s
`SelfHosted.ts` as `Edition.ts` and uses `selfhost.run.ts` as the exported
`alchemy.run.ts`. Run the exported stack from that directory. The checkout
itself always resolves the hosted implementations.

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
                 triggers (`Jobs.ts`: every five minutes including pending
                 deploy edits, hourly, the daily digest; the hourly also forgets threads 30 days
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
                 `DeployEnded`), each kind's channel (`growth`, `usage`,
                 `deploys` or `alerts`) and its wording (`Wording.ts`); the ports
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
                 `notice_channels`, the Slack channels saved at each revision,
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
dogfood/       GitHub to Slack, a separate Alchemy stack with its own D1
               ledger. It receives signed deliveries over HTTP like any
               customer. See dogfood/README.md for the pilot.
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
               stage, where a maintainer approves it with npm and 2FA),
               promote.ts (which version npm's latest should be)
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

The web Worker renders one opening screen per isolate. It gives the public
sign-in settings up to 100 ms over the API binding, using a fresh request
without the visitor's URL or credentials. Effect UI hydrates that screen and
its successful query in the browser. A slow or failed read leaves the
browser to fetch the settings. The viewer, stack addresses and tenant data
stay in the browser. The dashboard starts the address read once `whoami`
succeeds. Only after the environment watcher clears the screen to read
can link focus, hover or touch prefetch its Requests or Deliveries list.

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
(Not verified · Set up, Enforced, Report only, Held N, No secret, Not connected) and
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

The hosted admin Worker consumes fixed page, connection and internal MCP
labels from `ProductCountsEu`. Web and API send them in the background. The admin
cron combines these counts with Growth, billing and Usage in
`ProductExports.ts` and sends [hourly totals](growth/README.md#posthog)
directly to PostHog. No new database binding reaches a public Worker.

Optional browser analytics use the web Worker's `/ember` proxy. Production
maps the environment variable `DURABLEHOOKS_POSTHOG_CONSENT_KEY` to the
build setting `DURABLEHOOKS_POSTHOG_KEY`. Without a token the site omits
the tracking script and the dashboard omits the SDK. The control plane
has neither. `AnalyticsChoice.ts` starts measurement after opt-in, storing
a random browser ID or a refusal locally. Change it at
`/privacy#analytics-choice`. No account is identified.

`siteAnalytics.ts` reports fixed site categories and actions without an SDK.
`PostHogLayer.ts` uses the memory-only SDK for dashboard route patterns,
command outcomes and failure locations. `AnalyticsLog.ts` reads Effect UI
log entries. `domain/Analytics.ts` filters outgoing properties. No titles,
raw URLs, error text, form values or webhook data should reach PostHog.
`ProductEvents.ts` names milestones by command and result. For example,
follow `inbox requested`, `populated inbox viewed`, `inbox kept` and
`destination connected` by browser. A checkout opening is only a redirect.
Use Polar's records for completed purchases.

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
   (`recordAttempt`). Each job carries a new `claimId`. The environment
   saves it with the outgoing header summary in `deliveries.last_claim`
   and `handed_out_headers`, respectively. The transaction recording an
   attempt checks the claim again before taking those headers. A dispatcher
   that cannot echo claim IDs gets no new jobs during rollout. The sweep
   requeues pending work. A job whose URL is not a public address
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
   delivery whose current claim matches the report (docs/relay.md).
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
  that), so a browser and Bun run it alike. The CLI, browser and hosted MCP
  tools build samples from this same registry. The environment signs what
  it is sent. Only the hosted MCP tools build fixtures in the API Worker.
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
- `dogfood/` shares the kernel, signature verifier, Slack port and adapter.
  Only its own entry point builds the destination. The product stack does
  not import it or bind its credentials, Worker or database.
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

### Add a Worker

Declare it in its own package under `apps/`, with `main: import.meta.url`,
then `yield*` it in `alchemy.run.ts`. To call an environment, bind with
`yield* Environment.from(EnvironmentHost)` and use `EnvironmentClient.make`.
Spread `ErrorTail.props` (`adapters/notices-queue`) into its props and
name it in `NotifierWorkerNames.bind`, so the notifier hears its errors.
