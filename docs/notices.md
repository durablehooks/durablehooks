# Notices

The service tells whoever runs it what matters, in Slack: who signed up
and got going, what operators did, what broke. This page lists every kind
of notice, who sends it, when, what it says, where it goes and how often
it may repeat. [definition.md](definition.md) has the short version,
under Observability.

**What is built.** Slice 1: the shape below, the notices queue, the
notifier Worker, the Slack adapter, and the first two kinds, `SignedUp`
and `WorkspaceCreated`. A deploy of `prod` can post its outcome.
Slice 2: an environment's milestones, `FirstRequest`, `FirstDelivery` and
`MachineLinked`. Slice 3: the operator audit, `OperatorActed` and
`OperatorSignedIn`. Slice 4: the notifier's scheduled jobs, the daily
`Digest` and the checks' `Finding`s and `Recovered`, with their
cool-downs in `notice_cooldowns`. Slice 5: errors, the notifier as the
Tail Worker of every other Worker (`ErrorsSeen`, `NewErrors`,
`ErrorsRolledUp`). Slice 6: what Acme, the canary, says itself ("Acme's
own", below). Slice 7: a Slack app in place of incoming webhooks, whose
port can reply in a thread and edit a message. Slice 8: threads, kept in
`notice_threads` ("Threads", below). Slice 9: the channels chosen in the
control plane, kept in `notice_channels`, and each deploy's line told
through the notifier (`DeployStarted`, `DeployEnded`). Checked by the unit
tests beside each package and by `test/integration/notices.test.ts`,
against a stand-in for Slack (and one for the canary).

**Alerts are not notices.** What a tenant is told of their own
environment (an issue that opened or was resolved, docs/definition.md,
"Alerts") is an alert: it goes on the alerts queue, never this one, the
alerter Worker sends it by mail to the workspace's members and to the
tenant's own webhook, and nothing of it reaches the operators' Slack app
or channels. A notice tells whoever runs the service; an alert tells the
customer. The alerter's own errors are heard as any Worker's are
("Errors", below); an alert it could not send is logged at warning level
only, since it is the tenant's to put right.

## Shape

A notice is data, not text. `contexts/notices` holds:

- `domain/Notice.ts`: the `Notice` union, one `Schema.TaggedClass` per
  kind, and `channelOf`, the channel each kind goes to.
- `domain/Wording.ts`: what each says, a pure function of the notice and
  of what the notifier looked up for it (`Facts`).
- `application/Notices.ts`: the port producers send through. It never
  fails.
- `application/Slack.ts`: the port the notifier posts through, to a
  Slack channel by its ID, and its two failures: `SlackUnavailable`
  (tried again) and `SlackRejected` (dropped).
- `domain/SlackChannels.ts`, `application/ChannelChoices.ts` and
  `application/SlackWorkspace.ts`: the channels operators chose, where
  each notice goes under that choice and which channels may be chosen;
  the port to the choice kept; and the port the control plane asks Slack
  through for the app's workspace and channels ("Channels and settings",
  below).
- `application/Announcer.ts`: the notifier's use case: look up, word,
  find the thread, post, and keep the thread.
- `domain/Threading.ts` and `application/Threads.ts`: which notices are
  threaded and how, and the port to the threads kept ("Threads",
  below).
- `domain/Found.ts`, `domain/Checks.ts`, `domain/Cooldown.ts` and
  `application/Alerting.ts`: what the scheduled checks find, the rules
  and thresholds they find it by, when a finding is said, and the use
  case that says it ("The checks", below), behind
  `application/CooldownRepository.ts`.
- `domain/ErrorTrace.ts`, `domain/ErrorGroups.ts` and
  `application/ErrorAlerts.ts`: what counts as an error in another
  Worker and what of it is kept, how errors are grouped and when each
  group is said, and the use case that says it ("Errors", below), behind
  `application/ErrorCooldowns.ts`.

Producers never call Slack. They put the notice on the notices queue
(`adapters/notices-queue`), and the notifier Worker (`apps/notifier`)
takes it off, looks up what it needs in the control database through
tenancy's ports, words it and posts it (`adapters/slack`). So a request
never waits on Slack, an environment's object still makes no outgoing
calls, retries come from the queue, and only one Worker posts with the
Slack app's token (the admin Worker holds it too, only to list channels
for the control plane).

## The queue

`NoticesEu`, in the EU jurisdiction, as the stack's other queues are: a
notice carries an account's email address. A message is the notice's
JSON form (`Schema.toCodecJson(Notice)`).

- **Sending.** `QueuedNotices` gives a send one second. One that fails or
  takes longer is logged as a warning and dropped: nothing a person does
  fails or waits because of a notice.
- **Consuming.** Batches of up to ten, gathered for at most five seconds
  (a local stack may say less with `DURABLEHOOKS_QUEUE_BATCH_WAIT`, which
  sets every queue consumer's wait and which the integration and
  end-to-end stacks set to none; a deployed stage refuses it), posted one at a time (Slack takes about one message a second in a
  channel). Each message is settled on its own, but for the errors the
  tail handler saw (`ErrorsSeen`): those of a batch are merged and
  counted together, and acknowledged or tried again together
  ("Errors", below).
- **Retrying.** A post Slack could not take now (no answer within ten
  seconds, a 429, a 5xx, an answer that is not Slack's JSON, or Slack's
  own word that it is limiting or failing: `ratelimited`,
  `internal_error`, `service_unavailable` and the like) is tried again after 15 seconds, then twice as
  long each time up to 15 minutes, and never sooner than a 429's
  `Retry-After`, however long (up to the queue's longest delay, 24
  hours): ten retries, about an hour and a quarter in all. Then it
  is logged as an error and dropped. There is no dead-letter queue: a
  notice that late is not worth keeping. Once a post in a batch is
  answered with a 429 and `Retry-After`, the remaining Slack posts,
  including error reports, wait at least that long.
- **Dropping.** A message that is not a notice is logged as an error and
  acknowledged. So is a post Slack refused for good (any other code of
  an `ok: false` answer, such as `invalid_auth`, `token_revoked`,
  `not_in_channel` or `is_archived`, or a 4xx other than 429), which is
  never tried again.

## Channels and settings

Operators choose four destinations in Settings.

- **Default** (`growth` in the API) receives operator actions and sign-ins.
- **Usage** (`usage`) receives sign-ups, new workspaces, first webhooks,
  first deliveries, first machines and the daily digest.
- **Alerts** (`alerts`) receives findings, recoveries and Worker errors.
- **Deploys** (`deploys`) receives production deploy starts and outcomes.

Usage and Alerts each use Default unless given their own channel. Deploys
is off until explicitly set. Existing choices keep their original Default
and Alerts channels. The notifier acknowledges unrouted deploys without
posting them. Only the current destination can receive a reply or edit.
Choosing a destination later does not replay missed notices.

The notifier posts as a Slack app, through Slack's Web API
(`adapters/slack/src/SlackApi.ts`): `chat.postMessage` for a message, and
`chat.update` to edit one it posted. An app, not an incoming webhook,
because Slack answers a post with where the message is (its channel and
`ts`), which is what a reply in its thread, or an edit of it, needs; a
webhook answers only `ok`.

**The token** is the one setting, and the only credential:
`DURABLEHOOKS_SLACK_BOT_TOKEN`, the app's Bot User OAuth Token,
`xoxb-...`. It changes only when the app is reinstalled. The bootstrap
stack sets it as a secret of the GitHub environment `production` from the
shell it runs in, or removes it when not given, and the deploy passes it
to the stack (CONTRIBUTING.md, "Slack"), which binds it, as a secret, to
two Workers:

- the notifier, which posts with it;
- the admin Worker, which asks Slack which workspace and bot it is
  (`auth.test`) and which channels it can see (`conversations.list`), so
  operators choose from a list (`adapters/slack/src/SlackWorkspaceApi.ts`).
  It never posts.

No token is no Slack: the notifier logs what it would have posted, at
debug level, and acknowledges it, and the control plane says the app is
not set. That is the case under `alchemy dev`, in every test that does not
stand in for Slack, and on a deployment without the token. A user token
(`xoxp-`) or an app-level token (`xapp-`) is refused, with what to give
instead; a value that will not do stops the stack when it is planned,
without repeating the token. It goes to Slack in the `Authorization` header
and nowhere else, and the HTTP client's span and trace context are off for
these requests. A second setting, `DURABLEHOOKS_SLACK_API_URL`, is only for
the tests, which stand in for Slack's Web API on this machine: it may only
be `localhost` or `127.0.0.1`, so the token is never sent anywhere but
Slack.

**The channels** are chosen by an operator in the control plane, under
Settings, and changed there, with no bootstrap and no deploy. The admin
API's `GET /v1/settings/slack` answers the app (which workspace and bot,
or why Slack could not say: unreachable, or refused, as an app without the
read scopes is with `missing_scope`), the channels it can see (public and
private, not archived, by name, each with whether the app is in it; at
most a thousand, five pages of 200, and it says when there were more), and
the choice. `PUT /v1/settings/slack` takes the default channel's ID in
`growth`, IDs or null for `alerts`, `usage` and `deploys`, a reason, and
`expectedRevision` from the choice shown when editing began (zero for
the first save). A form missing any field must be reloaded. A stale save
returns 409 so the operator can review the new routes before trying again.
To stop deploy notices when another channel has become unavailable,
set only Deploys to Off. The Worker checks the revision and keeps the
other three destinations exactly as saved, including unavailable channels.
If Slack cannot list any channels, use **Turn off Deploys** beside the
error. This action uses the saved routes and ignores any unsaved picks.
Clearing Usage or Alerts would send those notices to Default.

For every other save, the Worker asks Slack for the channels again and
refuses a channel that is missing or lacks the app (400). Invite the app
there first. Both paths record the reason and revision in the operator
log as `slack.channels` and check the revision again at write time.

The choice is the service's own setting, so it is kept in the control
database, `notice_channels` (`adapters/d1/src/ChannelChoicesD1.ts`): one
row per revision, keeping channel IDs and names, time and operator.
A single statement appends only the next revision. The latest row is
in force. The revision in each successful log entry identifies the full
record even if the channel names in the label were cut short. The
notifier normally reads it through a cache that keeps a finished answer for 30
seconds (`CachedChannelChoices.ts`), so a change is used within half a
minute. With nothing chosen, nothing is posted: the notifier logs, at
info level, that no channels are chosen, and acknowledges the notice. A
notice from before the choice is not kept for it. A choice that cannot be
read fails the notice, which the queue tries again, as it does a Slack
that cannot take it now: the database may be back soon. The notifier
bypasses the cache to attempt a confirmation in Default. Slack may refuse
it, for example if the bot lost access. The saved revision remains in
force. Check Settings and History to verify the change. Restoring access
does not replay a permanently refused confirmation.

### Switching versions and rolling back

Before changing the audience, finish the control database migrations and
switch both the admin and notifier to the revision-aware release. Keep the
existing destinations in place until old requests have drained and the
30-second channel cache has expired. The cutover migration renames the
original `slack` key to `slack:1` and blocks writes to the old key, even
on a fresh database. An old notifier reading after cutover sees no
channels. During mixed operation it can acknowledge and drop notices.
If the previous notifier posted "Deploying" for the cutover itself,
follow that post's GitHub Actions link for the result. The new notifier
leaves messages in the previous channel untouched.

Reload Settings and compare the four destinations with the intended
Slack audiences before saving. Check a real usage notice and the next
deployment in their respective channels. A delivered confirmation
verifies only Default.

For rollback, keep the revision-aware admin and notifier together with
the migrated database. If either must return to the two-channel version,
pause notice consumption and scheduled posts first and drain in-flight
work. Leave the migrations in place. Before resuming, restore a compatible
admin, verify the latest revision and all four destinations in Settings,
then restore the compatible notifier. Recreating the old key would send
both usage and deployments to a single audience. Missed posts are not
replayed.

### Making the app

The app is described by a manifest, checked in at
[slack-app.yaml](slack-app.yaml): its name, Durablehooks, a bot user, and
three scopes. Nothing else: it subscribes to no events and has no
interactivity, so Slack never calls it and it has no address of its own.

- `chat:write`: it posts, and edits its own messages.
- `channels:read`: the control plane lists the public channels it can
  see, and whether it is in each (`conversations.list`).
- `groups:read`: the same for private channels, which it sees only once
  invited.

`auth.test`, which names the workspace and the bot, needs no scope.

1. In Slack, open api.slack.com/apps, choose Create New App, then From a
   manifest, pick the workspace, and paste `docs/slack-app.yaml`.
2. Install it to the workspace.
3. Copy its Bot User OAuth Token, from OAuth & Permissions: that is
   `DURABLEHOOKS_SLACK_BOT_TOKEN`. Run the bootstrap with it, and deploy.
4. In each channel it should post to, `/invite @Durablehooks`.
5. In the control plane, under Settings, choose Default. To keep the
   feeds separate, choose a channel for each of Usage, Alerts and Deploys.
   Invite the app to each channel first.

An app made from the manifest before it had the two read scopes lists no
channels (Slack answers `missing_scope`, which the Settings screen says):
paste the manifest again, and in OAuth & Permissions choose Reinstall to
Workspace. If Slack shows another token after, run the bootstrap with it.

The app reads no messages, and posts only where it is invited: a token
that leaks can post as Durablehooks in those channels, and list the names
of the channels it can see, and nothing more.

Acme, the canary, keeps an incoming webhook of its own
(`ACME_SLACK_WEBHOOK_URL`, "Acme's own", below), and never this app's
token. It runs in another account so that it does not depend on the
service, and it must not share the service's credential either.

## Privacy: what a notice never carries

A tenant's data stays out of Slack, as `apps/admin/src/OperatorView.ts`
keeps it out of the control plane: never a webhook's body or headers, an
API key or any part of one, a session or a token, a destination's URL or
name, or a query string. An account's email address, a workspace's and an
environment's name and slug, counts, identifiers and times are fine. An
error's text is its first line only, cut short, with every URL reduced to
its host, its query strings removed, and anything shaped like a
credential or a JSON object masked ("What is kept", below).

Everything a person chose (an email address, a name, a slug) is escaped
before it is put in a message (`&`, `<`, `>`), so a name cannot mention a
channel or make a link. And Slack is told to parse nothing itself: every
text of a block is `verbatim` (no bare address made a link, no `@here`
made a mention), the message's `text` (what notifications and screen
readers read) is sent without `link_names` and with `parse: "none"`, so
no bare address there is made a link either, and no link is unfurled
(`adapters/slack/src/SlackApi.ts`). An edit (`chat.update`) is sent
`parse: "none"` too, since without it Slack goes back to its default. A link the wording writes itself
(`<url|label>`) is still one.

## Every kind

| Kind               | Sent by                                                                                           | When                                                                | Channel | Repeats               |
| ------------------ | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------- | --------------------- |
| `SignedUp`         | The API Worker, from Better Auth's `user.create.after` (`apps/api/src/Auth.ts`)                   | An account is made                                                  | usage   | Each one              |
| `WorkspaceCreated` | The API Worker, from the organization plugin's `afterCreateOrganization`                          | A workspace is made, from the dashboard, `dh` or the API            | usage   | Each one              |
| `FirstRequest`     | The environment's object, after `receive` or a check again (`apps/environment/src/Milestones.ts`) | An environment takes its first webhook from a sender, not held      | usage   | Never                 |
| `FirstDelivery`    | The environment's object, after an attempt is recorded                                            | An environment's first delivery is delivered                        | usage   | Never                 |
| `MachineLinked`    | The API Worker, from the relay's upgrade (`apps/api/src/RelayUpgrade.ts`)                         | An environment is listened to from a machine, the first time        | usage   | Never                 |
| `OperatorActed`    | The admin Worker, as the operator log's listener (`apps/admin/src/OperatorNotices.ts`)            | An operator's action in the log has ended                           | growth  | Each one              |
| `OperatorSignedIn` | The admin Worker, as the operator log's listener                                                  | A sign-in to the control plane with an operator's address has ended | growth  | Each one              |
| `Digest`           | The notifier, on its daily cron trigger, through the queue (`apps/notifier/src/Jobs.ts`)          | 08:10 UTC, for the 24 hours to 08:00                                | usage   | Daily                 |
| `Finding`          | The notifier, on its five-minute and hourly cron triggers, posted directly                        | A check finds something, new or still true after its cool-down      | alerts  | Per check's cool-down |
| `Recovered`        | The notifier, as `Finding`                                                                        | A check of a state no longer finds it                               | alerts  | Each one              |
| `ErrorsSeen`       | The notifier's `tail()` handler, through the queue (`apps/notifier/src/Tail.ts`)                  | Another Worker's invocation had an error; never posted as it is     | alerts  | Not posted            |
| `NewErrors`        | The notifier's queue consumer, posted directly (`ErrorAlerts.seen`)                               | An error's signature is new, or silent for six hours before         | alerts  | Once per signature    |
| `ErrorsRolledUp`   | The notifier, on its hourly cron trigger, posted directly (`ErrorAlerts.rollUp`)                  | Signatures already said kept happening                              | alerts  | Hourly, while they do |
| `DeployStarted`    | CI, `.github/workflows/deploy.yml`, through the queue over Cloudflare's API                       | A deploy of `prod` starts                                           | deploys | Each one              |
| `DeployEnded`      | CI, as `DeployStarted`                                                                            | A deploy of `prod` has ended, however it ended                      | deploys | Each one              |

### `SignedUp`

Carries the account's identifier, its email address, its name if it gave
one, how the address was let sign up, and when. How it was let in is
`SignInPolicy.admission` (`contexts/tenancy`), asked by the `before` hook
that decides whether it may, and left on the request's context for the
`after` hook: `listed` (the deployment's sign-up list), `added` (an
operator added it, whether or not it was also mailed that it may sign
up), `invited` (a member invited it to a workspace, and the invitation
is still pending) or `operator` (an operator's own). On a deployment
whose sign-up is open (`DURABLEHOOKS_SIGNUP_OPEN`), an address none of
those let in is sent with `admission` null and `open: true`, worded
`through open sign-up`. That is a field of its own rather than a fifth
admission so that a notifier deployed a moment before the API Worker
still decodes it (and says no way in) instead of dropping it, and a
notice from before has no `open` and reads as it did. The notice is sent
in the background: Better Auth's `runInBackground`, which Alchemy keeps
the request alive for with `waitUntil` after the answer has gone. On a
deployment that sends mail, Better Auth is given no handler for
background work, so that a code's mail is sent before the answer; there
the notice is waited for too, bounded to a second.

Every account is made by signing up with an address and a password, so
each is announced once, whatever let it in. With mail, that is when the
account is made, before its address is confirmed by its code; a code, an
invitation accepted and a passkey never make an account.

> New sign-up: ada@example.com (Ada Lovelace), added by an operator
> account `usr_…` · 2026-11-30 12:04 UTC

A refused sign-up sends nothing.

### `WorkspaceCreated`

Carries the workspace's identifier, name and slug, its creator's
identifier and email address, and when. Whether it is the creator's first
is looked up by the notifier (`DirectoryFacts.ts`): it is their first if
it is the oldest workspace they belong to. A lookup that fails leaves
that out. The organization plugin's hook is given nothing to send in the
background with, so the send is waited for (a few milliseconds, at most
a second).

> New workspace: Analytical Engines, made by ada@example.com, their first
> workspace `org_…` · slug `ws-…` · by account `usr_…` · 2026-11-30 12:04 UTC

### An environment's milestones

Three moments that say a new environment is being used: its first
webhook, its first delivery, its first machine. Each is told once for
good, to the usage channel, and none says anything of the webhook, the
destination or the machine.

Each carries the environment's identifier and when. Its object knows no
more of it, so the notifier looks up the rest in the directory
(`DirectoryFacts.ts`, through `EnvironmentRepository` and
`WorkspaceDirectoryRepository`): its name and slug, its workspace's name
and identifier, whether it is a member's local environment (`localTo`),
and when it was made, which the message turns into how long the
milestone took ("2 hours after it was made"). An environment the
directory does not have (deleted since, or a stack with sign-in off,
whose environments are in no directory) is named by its identifier alone.
A member's local environment is called that, not by its name, which is
always `local`.

> First webhook into production in Analytical Engines, 2 hours after it was made
> environment `env_…` · slug `k3v8…` · workspace `org_…` · source `stripe` · 2026-11-30 12:04 UTC

> First delivery from production in Analytical Engines, sent by the dispatcher, 2 hours after it was made

> First machine linked to production in Analytical Engines, 5 minutes after it was made

- **`FirstRequest`** also carries the source the path named (the name in
  `/in/<address>/<source>`, which is routing's configuration), or nothing
  when it named none.
- **`FirstDelivery`** also says who sent it: the dispatcher, or a machine
  running `dh listen`. Never where it went.
- **`MachineLinked`** says that a machine was linked, never which: the
  control plane is not shown that either.

**How "first" is decided.**

- The webhook and the delivery are decided by the environment's object
  (`Milestones.ts`), after the call that stored them: `receive`, and every
  attempt recorded, the dispatcher's `recordAttempt` and a machine's
  `Outcome` alike. It asks its own rows of the thing just stored
  (`adapters/sqlite/src/Firsts.ts`): a request is the first when it counts
  and no request that counts has a lower identifier (identifiers sort by
  time, and retention deletes a request only days after the call after
  the first wrote the milestone's key, which decides it for good); a
  delivery is the first delivered
  when no other delivered one was completed before it. A request counts
  when a sender sent it and it was taken: a test event (sent by
  Durablehooks, from the dashboard or `dh trigger`) never counts, and a
  webhook held by verification (a bad signature under `enforce`: stored,
  given no delivery, answered 401) does not while it is held. Checking
  held webhooks again (`verifyRequest`, `verifyRequests`) asks too, of the
  oldest it released: a held webhook released is taken then, and may be
  the first, told as of the moment it was released. Exactly one thing is first, however calls
  interleave, so exactly one call sends. Once it is decided, a key in the
  object's storage (`durablehooks.noticed.first_request`,
  `durablehooks.noticed.first_delivery`) says so, read once per instance,
  and after that nothing is asked at all. When something came before the
  thing, and before this instance started, the milestone is decided
  without a notice: that is how an environment from before this was built
  stays quiet. When what came before is the same instance's own, its call
  may still be on its way to deciding, so nothing is decided and the next
  call asks again. The key also keeps a replayed first delivery, pending
  again, from letting the next one delivered be taken for the first.
- The machine is decided by the directory: `Environments.recordMachine`
  first writes the machine with an `UPDATE` that touches only a row with
  none (`setFirstMachine`), which returns the row if it wrote it, and
  only then, if it did not, writes over the machine there. With sign-in
  off there is no directory, and no `MachineLinked`.
- A paused environment stores nothing, so reaches no milestone. A replay
  stores no request; a delivery it delivers is the first only if none was
  delivered before. A deleted environment's object answers nothing.

**What it gets wrong, rarely.** A notice the queue would not take, or one
whose object stopped, or whose read failed, before it was sent, is never
sent: the calls after it are not the first. Two deliveries delivered in
the same millisecond by calls that interleave may both be taken for the
first. A held webhook released by a check again, while a new webhook's
call is deciding, can be taken for an earlier instance's when it arrived
before the object's instance started, and then nothing is told. A first
machine written by a statement whose answer was lost, and
sent again by the control database's retries, is not told. None of this
costs the call it follows anything: the decision never fails it, and the
send is the queue's, bounded to a second.

### The operator audit

Every action an operator takes in the control plane, and every sign-in
to it, told once it has ended. Rare, and worth seeing: whoever runs the
service reads what was done to whom, and why, without opening the Log.

**Where it is hooked.** Every operator action goes through
`OperatorLog.record` (`contexts/tenancy`), which writes the action as
`started`, runs it, then writes how it ended; a sign-in goes through
`OperatorLog.signIn` the same way. Once that end is written, or writing
it failed, the log tells its listener (`OperatorLogListener`, tenancy's
own port: a `Context.Reference` whose default tells nobody) the row as it
ended, and whether the end was written. The admin Worker's listener
(`apps/admin/src/OperatorNotices.ts`) copies the row into a notice and
sends it on the notices queue. So tenancy knows nothing of notices, every
action the log records is told, one added later included, and an action
whose `started` row could not be written, which was never run, is told to
nobody. The listener cannot fail its caller: its type has no error, the
log logs and drops any defect of it, and the send is the queue's, bounded
to a second. It runs before the operator is answered, which costs the
queue's send, a few milliseconds.

**What it carries.** Only what the log's row holds: the row's identifier,
the operator's address, the action's dotted name, its target (kind,
identifier, and the label the log kept, such as a deleted environment's
slug), the reason the operator typed for the log, how it ended
(`succeeded`, `failed` or `interrupted`), whether that end was written,
and when it started. A sign-in carries the address, the account it
signed in to (none when refused), whether it was with the password
(`operator.sign-in` in the log) or a passkey (`operator.passkey-sign-in`),
how it ended and when.

**What the notifier adds** (`DirectoryFacts.ts`): what the target is now,
as the directory has it: an environment's name and its workspace's (as
for a milestone), a person's address (`PeopleRepository.find`), an API
key's environment (`ApiKeyRepository.findById`), a workspace's name. A
thing the directory no longer has (an environment just deleted) is named
by the log's label or identifier. A sign-up address is its own name, and
a run of the canary (`canary.run`) the scenarios it asked for, or "every
scenario". For `slack.channels`, the operator log keeps the revision, names
and reason. The admin omits the target and reason from the queued notice,
and the notifier also hides them on older queued messages. This keeps
private channel names out of Default. Re-encrypting every environment's secrets under the sealing
key (`secrets-key.reseal`) names no target, and the log records it a
page of the walk at a time, so a walk is told once per page, each with
the same reason. And
a link to the control plane's Log narrowed to the target's history
(`/log?targetKind=...&targetId=...`), or, for a sign-in, to that
address's sign-ins that way (`/log?operator=...&action=operator.sign-in`,
or `operator.passkey-sign-in`). The
notifier knows the control plane's address because the stack binds the
admin Worker's `url` into it (`apps/notifier/src/ControlPlane.ts`, as the
API Worker is given it); a notifier given none, as while the stack is
planned, posts without the link. Each lookup that fails is left out, and
the link stays.

**What it says.** The first line starts with how the action ended, then
names the action as the Log does, as something to do ("Suspend an
environment"), never as done: a failed or interrupted action never reads
as one that happened. The words are `Wording.ts`'s `actionWords`, a copy
of the control plane's (`apps/web/src/admin/domain/Actions.ts`); an
action not in it is shown by its dotted name. The reason follows as a
quote, cut to 300 characters and escaped, so an operator's `<!channel>`
mentions nobody. A row whose end could not be written says so. A run of
the canary asks for no reason, so it has none to quote; it is told all the
same, as every action is: it is rare, done by hand, and sends webhooks
into the service, if only into the canary's own environment.

> Operator action succeeded: Suspend an environment (production in Analytical Engines), by operator@example.com
> \>runaway destination
> environment `env_…` · slug `k3v8…` · workspace `org_…` · log entry `opa_…` · 2026-11-30 12:04 UTC · Its history in the control plane

> Operator action failed: Disable an account (operator@example.com), by operator@example.com

> Operator action interrupted (it may or may not have taken effect): Delete an environment (environment `acme-prod`), by operator@example.com

> Operator signed in to the control plane: operator@example.com
> account `usr_…` · log entry `opa_…` · 2026-11-30 12:04 UTC · Their sign-ins in the control plane

> Failed sign-in to the control plane: operator@example.com

> Operator signed in to the control plane with a passkey: operator@example.com

> Operator action succeeded: Run the canary (every scenario), by operator@example.com

A sign-in is recorded, and so told, only for an address on the
operators' list: any other is turned away as a wrong password before it
reaches the log (`apps/admin/src/SignIn.ts`), so a tenant cannot fill
the channel. A failed one is a wrong password for an operator's address,
or a sign-in system that could not be reached.

## The notifier's scheduled jobs

The notifier runs three jobs on cron triggers of its own (UTC), each an
Effect of its own in `apps/notifier/src/Jobs.ts`, so the tests run them
by hand: the integration file through the local runtime's route for a
cron trigger (`/cdn-cgi/handler/scheduled`), the unit tests with a
`TestClock`.

| Job                | Cron          | What it does                                                                                                 |
| ------------------ | ------------- | ------------------------------------------------------------------------------------------------------------ |
| `everyFiveMinutes` | `*/5 * * * *` | The operators' list and the canary                                                                           |
| `hourly`           | `10 * * * *`  | Sign-up bursts, volume and failure spikes, storage, reports not recorded, stuck actions; the errors' roll-up |
| `daily`            | `10 8 * * *`  | The digest                                                                                                   |

The hourly checks and the digest run ten minutes past the hour and count
whole hours before it: the ledger is at most five minutes behind the
environments, so by then it has the whole of the hour just ended.

What they read, they read directly, with no operator behind them: the
control plane's use cases each take an `Operator` so that none runs
without one, and none is made up for a cron trigger. So a job reads the
directory through tenancy's repositories, the usage ledger through
`UsageReads`, the operator log through its repository, the operators'
list through `OperatorList` (the same secret the admin and API Workers
bind, read-only), and the canary through the admin Worker's own client
(`@durablehooks/api/CanaryClient`), with the same two settings,
`DURABLEHOOKS_CANARY_URL` and `DURABLEHOOKS_CANARY_TOKEN`. Only counts,
identifiers and names come out of any of them.

A job never fails. A check whose read failed is logged as an error and
left out of its run, and the others go on; a job that fails as a whole
is logged and ends. (Alchemy's cron source would swallow a failure
anyway, so each job logs its own.)

### The digest

`Digest`, to usage, once a day: the 24 hours to 08:00 UTC against the
24 before.

- From the directory: sign-ups and workspaces made (counted since each
  window's start less since its end), and people, workspaces and
  environments in all.
- From the ledger: workspaces active (any of their environments counted
  anything), webhooks received, deliveries delivered and failed, the
  share of settled deliveries that failed, attempts (the dispatcher's and
  machines'), and the five busiest workspaces by webhooks received, named
  from the directory.

Each figure is given against the day before as the control plane's
Overview gives one: `+8.1% on the day before`, `none the day before`,
`the same as the day before`; never a percentage of nothing, and no
share of failures when nothing settled. A day with nothing in it says so
in one line.

It goes through the notices queue, like any producer's notice, and comes
back to the notifier there, so that Slack being down at 08:10 costs it a
retry, not the day's digest.

```text
Daily digest for the 24 hours to 2026-12-01 08:00 UTC
• Sign-ups: 3 (+50.0% on the day before)
• New workspaces: 1 (none the day before)
• Active workspaces: 4 (the same as the day before)
• Webhooks received: 1,204 (-12.0% on the day before)
• Delivered: 1,100 (-15.4% on the day before)
• Failed: 20 (none the day before), 1.8% of those settled failed
• Attempts: 1,180 (-12.6% on the day before)
Busiest workspaces
1. Acme: 800 webhooks
2. workspace `org_2`: 300 webhooks
3. the environments with no workspace: 104 webhooks
In all: 42 people, 17 workspaces, 30 environments · usage from the ledger, a few minutes behind the environments
```

Its notification, and what a screen reader reads in place of the
blocks, is its text: "Daily digest for the 24 hours to 2026-12-01 08:00
UTC: 3 sign-ups, 1 new workspace, 1,204 webhooks received; 1,100
delivered, 20 failed". A quiet day:

> Daily digest: no activity in the 24 hours to 2026-12-01 08:00 UTC

### The checks

Each check is a read and a rule; the rules and their thresholds are in
`contexts/notices/src/domain/Checks.ts`, each a named number with why it
is that number, set to say little rather than much. What a check found is
a `Found` (`domain/Found.ts`), carried to alerts by a `Finding`.

| Check                  | Found                    | Runs        | Finds                                                                                                     | Cool-down | Says it is over |
| ---------------------- | ------------------------ | ----------- | --------------------------------------------------------------------------------------------------------- | --------- | --------------- |
| `sign-up-burst`        | `SignUpBurst`            | hourly      | 5 or more accounts made in the hour with addresses at one domain                                          | 6 hours   | No              |
| `volume-spike`         | `VolumeSpike`            | hourly      | A workspace (of the 25 busiest) that received at least 1,000 webhooks in the hour, and 5× the hour before | 6 hours   | No              |
| `failure-spike`        | `FailureSpike`           | hourly      | A workspace (of the 25 with the most attempts) whose attempts failed at 50% or more, of at least 100      | 6 hours   | No              |
| `storage`              | `StorageNearLimit`       | hourly      | An environment (of the 20 largest) whose newest size reading is 80% or more of the 10 GB an object holds  | 24 hours  | No              |
| `reports-not-recorded` | `ReportsNotRecorded`     | hourly      | Usage reports the ledger could not record in the hour (its dead letters): how many, and why               | 6 hours   | No              |
| `stuck-action`         | `OperatorActionStuck`    | hourly      | An operator's action still `started` more than 10 minutes after it began, within the last 24 hours        | 24 hours  | No              |
| `operators`            | `OperatorListUnreadable` | five-minute | The operators' list cannot be read: nobody can use the control plane                                      | 1 hour    | Yes             |
| `canary`               | `CanaryDown`             | five-minute | The canary has not checked for five minutes, or cannot be read                                            | 1 hour    | Yes             |

- **Failed attempts.** The ledger counts attempts and deliveries
  delivered, not failed attempts: an attempt failed when it did not
  deliver, so failed attempts are every attempt (the dispatcher's and
  machines') less the deliveries delivered, which each one attempt
  delivers, counted in the same hour.
- **The canary's rule** is the control plane's own (`mayHaveStopped` in
  `@durablehooks/api/Canary`, shared with the Canary screen): it may have
  stopped when it has not checked for five minutes. It checks every
  minute, whether or not anything is open. When it last sent is not
  asked: it sends only when someone runs it, so a canary nobody has run,
  today or ever, is not stopped. A canary
  that cannot be read is `unreachable`, `refused` or `unreadable`, with
  the sentence the control plane shows; never its token or its answer. A
  deployment with no canary has no canary check. This is the canary
  itself stopping; what it finds wrong with the service is the canary's
  own to say.
- **Stuck actions** are left to the Log after a day: nothing ends a
  `started` row later, so each is said once (its cool-down is as long as
  the window it is looked for in).
- **Privacy.** A burst names a domain and a count, never an address; a
  report not recorded names why, never the message it carried; the
  operators' list is never quoted.

> Sign-up burst: 7 sign-ups from example.com in the hour to 2026-12-01 10:00 UTC

> Volume spike: Acme received 5,400 webhooks in the hour to 2026-12-01 10:00 UTC, 12.0× the hour before (450)

> Failing deliveries in Acme: 250 of 400 attempts failed (62.5%) in the hour to 2026-12-01 10:00 UTC

> Storage near the limit: production in Acme holds 8.4 GB, 84.1% of the 10 GB an environment may hold
> still so, first said 2026-11-29 10:10 UTC · environment `env_…` · slug `k3v8q2p4m7x9` · workspace `org_1` · size read 2026-12-01 10:00 UTC · checked 2026-12-01 10:10 UTC

> Usage reports not recorded: 3 in the hour to 2026-12-01 10:00 UTC, from 2 environments
> • the queue gave up on it: 2
> • does not decode: 1

> Operator action left unfinished: Delete an environment, by op@example.com, began 2026-12-01 09:41 UTC and the Log still says it started; whether it took effect is not known

> The operators' list cannot be read: nobody can use the control plane until it can

> The canary may have stopped: it last checked what it sent 11 minutes ago

> The canary refuses this deployment's token

> The canary is reporting again (it was first said 50 minutes before)

### Not saying it twice

What has been said of each finding is kept in the control database, in
`notice_cooldowns` (`adapters/d1/src/CooldownRepositoryD1.ts`), one row
per finding's key (`storage:<environmentId>`, `canary`): when it was
first said and when last. The rules are pure, in
`domain/Cooldown.ts`:

- A finding with no row is said at once.
- One still true is said again only once its check's cool-down has
  passed since it was last said, and then says since when.
- For the two checks of a state (the operators' list, the canary), a run
  of the check that no longer finds it says it is over (`Recovered`) and
  removes the row, so the next time it is new.
- Any other row no longer found is removed quietly, once its cool-down
  has passed: a spike that comes and goes and comes back within six hours
  is said once.
- A check that could not run decides nothing: its rows stay as they are,
  and nothing is called over because it could not be looked at.

A finding is posted directly (`Alerting`), not through the queue, and its
row is written only once it was posted: one Slack could not take now is
said by the next run of its check, at most an hour later. Each finding is
settled on its own. A canary first silent and then unreadable is one key,
`canary`: the canary down, said again only after its cool-down.

## Errors

The notifier is the Tail Worker of every other Worker of the stack:
ingest, the API, the web Worker, the admin Worker, the dispatcher, the
meter, and the Worker that hosts the environment objects (their calls,
alarms and sockets included). Cloudflare calls its `tail()` handler
(`apps/notifier/src/Tail.ts`) once each of their invocations is over,
with the invocation's trace. It is never its own: a Worker that tails
itself is invoked by its own invocations. The stack makes the notifier
first and gives it to the others (`ErrorTail` in
`adapters/notices-queue`, which each Worker's props read), and gives the
notifier each Worker's script name, so an alert names the Worker
(`apps/notifier/src/WorkerNames.ts`).

### What counts as an error

The rules are pure, in `domain/ErrorTrace.ts` (`errorOf`):

- an invocation that did not end `ok`: an uncaught exception,
  `exceededCpu`, `exceededMemory`, and any other outcome;
- any exception the trace carries;
- a request answered with a 5xx, 503 included: it means an object or the
  control database could not be reached;
- a line logged at error level: by `console.error`, or by Effect's
  `logError` and `logFatal`. Our Workers log through Effect's logger,
  which writes every level with `console.log`, so the level is read from
  the line (`[time] ERROR (#n): message`), and the line after it, the
  cause, is added to the message.

Not an error:

- `canceled` and `responseStreamDisconnected`: the client went away;
- a 4xx: the caller's mistake, answered as designed;
- a warning, or anything below;
- a destination answering 5xx, or timing out: that is a failed attempt,
  recorded and retried, the product working. Neither the dispatcher nor
  the object logs anything at error level for one, and `dh listen` is not
  a Worker. `test/integration/notices.test.ts` sends a webhook to a
  destination that answers 503 and sees no alert.

One invocation is one error, however many ways it failed: its exception
if it threw, else its first error-level line; its kind is its outcome,
else `HTTP <status>`, else `exception` or `error logged`. Nearly every
invocation is none of these, and the handler returns without any I/O.

### What is kept

Only an `ErrorSample`: the Worker (as the stack named it, or its script
name; "a Worker" when the trace names none, which is always so under
local workerd), the kind, where it happened (a request's method and path,
no query or fragment, a path segment shaped like a credential masked; a
call's method, a queue's name, a cron expression, `alarm`, a socket's
event), and the message (`clean`): its first line, cut to 200
characters, styling removed, every URL reduced to its host, a query
after a path removed, a JSON object masked whole with the rest of its
line (only a body or headers would be one), and masked: an API key's secret (`dh_...`), a bearer or
basic credential, a value given to a name like `token`, `password`,
`cookie`, `session` or `key`, a JWT, and any run of 20 or more letters and
digits mixed that is not one of our identifiers (`env_01JDK...`). Never a
header, a body, or the rest of a log. An ingest path
(`/in/<slug>/<source>`) is kept: slugs are not private. Our Workers log no
tenant's data; the cleaning is for the line that does by mistake, and for
what a library writes.

### Grouping, and saying each once

`domain/ErrorGroups.ts`:

- **A signature.** The Worker, the kind and the message, with identifiers,
  hex, numbers and the path segments that carry digits taken out; an
  error with no message is grouped by where it happened instead. Its row
  in `notice_cooldowns` is `error:<signature>`, check `errors`, with
  three columns of its own: `pending` (how many times since it was last
  said), `seen_at` and `detail` (the error, as JSON)
  (`adapters/d1/src/ErrorCooldownsD1.ts`). The checks' list never shows
  these rows.
- **Seen.** The tail handler groups an invocation's errors (rarely more
  than one) and sends one `ErrorsSeen`. The consumer merges every
  `ErrorsSeen` of a batch and claims each signature as new, in one
  statement only one notifier wins. A claim won is posted at once
  (`NewErrors`); a signature whose row is live is only counted on it.
- **A flood.** More than ten new signatures at once are one message
  listing the ten most frequent and how many more.
- **The roll-up.** The hourly job says every signature counted since it
  was last said, most first, and takes from each count as many as it
  said (so what was counted meanwhile stays). It replies in each error's
  own thread, the one its `NewErrors` started: one `ErrorsRolledUp` per
  thread (a flood's errors share one), with the thread's key in its
  `thread`, and one more, a message of its own, for the errors with no
  thread kept ("Threads", below). A post Slack does not take leaves its
  own counts for the next hour; the others go on.
- **Forgotten.** A signature with nothing counted and silent for six
  hours is removed, and its thread with it, so the next time it is new
  and starts a thread of its own. A claim also wins over a
  row silent that long, should the hourly job not have run.
- **Slack down.** A new error Slack could not take gives its claim up and
  fails the batch, so the queue delivers it again and it is said then. A
  claim that could not be given up is said by the next roll-up. A batch
  that comes round again may count some of its errors twice: the counts
  are for reading at a glance.

> New error in api: HTTP 503 `a store was unavailable: PersistenceError: D1_ERROR` (3 times)

> 12 new errors at once, in api, ingest; the most frequent:
> • api: HTTP 503 `a store was unavailable`, 40 times
> • ingest: HTTP 503 on `POST /in/k3v8q2p4m7x9/stripe`, 12 times
> (eight more lines, one per error)
> …and 2 more

Its text, which is its notification and what a screen reader reads in
place of the list, names the first three after that line, each with
its message (or where, without one), so two of one kind in one Worker
are told apart: "12 new errors at once, in api, ingest; the most
frequent: api HTTP 503 `a store was unavailable` (40 times); ingest HTTP
503 on `POST /in/k3v8q2p4m7x9/stripe` (12 times); dispatcher exception
`TypeError: x is undefined` (3 times); and 9 more".

> Still happening in the last hour: api HTTP 503 `PersistenceError: D1_ERROR` 214 times; ingest HTTP 503 on `POST /in/k3v8q2p4m7x9/stripe` 41 times; and 1 more

In an error's own thread, under the message that said it was new:

> Still happening: 142 more times in the last hour

### Never worse

The tail handler never fails: a trace item it cannot read is passed over,
and a queue send that fails or takes more than a second is logged as a
warning and dropped (`QueuedNotices`). The notifier is not tailed, so
what it logs never comes back to it.

### Cost

Every invocation of every other Worker now also invokes the notifier's
`tail()`, and a Tail Worker's invocations are billed as a Worker's are:
roughly one more invocation, and a little CPU, per invocation of the
service, the environment objects' calls included. The vendored Cloudflare
and Alchemy documentation gives no figure for it; check Cloudflare's
current pricing for Tail Workers before relying on a number. Almost all
of them end at once with no I/O, and only an error costs a queue message.

### Under `alchemy dev` and the tests

Local workerd delivers tail events, so `test/integration/notices.test.ts`
makes the admin Worker answer 502 (the stand-in canary refusing its
token, a genuine failure of the canary screen), sees one `NewErrors` at
the stand-in for Slack, and the hourly roll-up count the two after it.
Locally a trace names no script, so the Worker is "a Worker" there; its
name is unproven until `prod`.

## Threads

The Slack app answers each post with where it is (`SlackRef`: the
channel's ID and the message's `ts`), so a notice can reply under an
earlier one and edit it. The notifier uses that to keep each customer's
first steps, each finding and each error together, and the channel short.

### What is threaded

A pure rule, `threadingOf` (`domain/Threading.ts`), says for each notice
the thread it replies in (by a key, if that thread is kept; else it is a
message of its own), the keys its thread is kept under, whether a reply is
also shown in the channel (`reply_broadcast`), the line it adds to the
thread's first message, and whether it closes the thread.

| Notice                                           | Replies in                                                        | Kept under                               | Shown in the channel | Adds to the first message                                            | Closes |
| ------------------------------------------------ | ----------------------------------------------------------------- | ---------------------------------------- | -------------------- | -------------------------------------------------------------------- | ------ |
| `SignedUp`                                       |                                                                   | `person:<userId>`                        |                      |                                                                      |        |
| `WorkspaceCreated`                               | `person:<creatorId>`                                              | `workspace:<workspaceId>`                | No                   | "Made workspace Analytical Engines"                                  |        |
| `FirstRequest`, `FirstDelivery`, `MachineLinked` | `workspace:<workspaceId>`, when the directory has the environment |                                          | No                   | "First webhook into production in Analytical Engines" (and the like) |        |
| `Finding`                                        | `finding:<key>`, when said again; new, it starts its own          | `finding:<key>`                          | Yes                  |                                                                      |        |
| `Recovered`                                      | `finding:<key>`                                                   |                                          | Yes                  | "Over at 2026-12-01 10:10 UTC, after 50 minutes"                     | Yes    |
| `NewErrors`                                      |                                                                   | `error:<signature>`, each error it lists |                      |                                                                      |        |
| `ErrorsRolledUp`                                 | its `thread`                                                      |                                          | No                   |                                                                      |        |
| `DeployStarted`                                  |                                                                   | `deploy:<runId>`                         |                      |                                                                      |        |
| `DeployEnded`                                    | `deploy:<runId>`                                                  |                                          | Unless it succeeded  | "Deployed at 2026-12-01 12:04 UTC" (or "Failed to deploy at …")      | Yes    |
| `Digest`, `OperatorActed`, `OperatorSignedIn`    |                                                                   |                                          |                      |                                                                      |        |

So a person's sign-up is the first message of their thread. The workspace
they make, and that workspace's first webhook, first delivery and first
machine, reply in it, and the first message is edited to list each as it
comes (`withNotes` in `Wording.ts`: a quiet line each, the last five,
after a count of any earlier), so the channel shows how far each customer
got without opening the thread. A workspace whose creator's thread is not
kept starts a thread of its own, which its milestones reply in. A finding
starts a thread; said again after its cool-down, it replies there, shown
in the channel, so it still nags; its end replies there, shown in the
channel, says on the first message that it is over, and closes the
thread. A finding new again (its cool-down forgotten since) starts a new
thread. A new error starts a thread, and the hourly roll-up replies in it
("Errors", above). An edit notifies nobody, and the first message's text,
which a notification shows, stays as it was posted.

### What is kept

`notice_threads` in the control database
(`adapters/d1/src/ThreadsD1.ts`, through the `Threads` port): a row per
key, with the first message's channel and `ts`, the message as it was
posted (its JSON, so a later edit starts again from it), the notes its
replies added (a JSON array), and when the key was given the thread.
Several keys may name one message (a person's and each of their
workspaces'), and every row of one message carries the same notes. Each
method is one statement, a list of keys sent as one JSON value read with
`json_each`:

- `find` and `findMany`: a key's thread.
- `open`: keeps keys on a thread. A key already naming the thread is
  left with its notes; a key naming another message is moved, since a
  message of its own was posted for it (a finding or an error new again,
  whose old thread outlived its cool-down) and that is where its replies
  now belong.
- `note`: appends a line to every row of one message, in the database
  (`json_insert`), and answers the notes after.
- `forget` and `forgetOpenedBefore`.

### How the announcer uses it

`Announcer.announce` words the notice, then:

1. Finds the thread it replies in, if any. A failed lookup is logged
   and the notice is a message of its own. So is one whose
   thread is in another channel than the operators' choice names for it
   now (they chose another since): it is posted there instead, and the
   keys it is kept under move to it, so nothing more goes to the channel
   left.
2. Posts it, as a reply when the thread was found. `SlackUnavailable`
   fails, as ever, so the queue tries again.
3. Once posted: keeps its keys (on the thread it replied in, or on itself
   when it is a message of its own), adds its line to the thread's notes
   and edits the first message to show them, and forgets the thread it
   closes.

Everything after the post is logged and passed over if it fails: the
notice was posted, and posting it again would say it twice. A key not
kept means the next notice for it is a message of its own; an edit not
made leaves the first message as it was. With no Slack, nothing was
posted, and nothing is kept.

### Clean-up

The hourly job forgets thread keys after 30 days
(`threadLife` in `Threading.ts`). After that, a milestone or a
finding's end is a message of its own, which is fine. A finding's end
forgets its key at once, and an error forgotten forgets its own.

### Known gaps

- A notice handled before its thread is kept is a message of its own:
  the queue does not keep order, so a workspace's first webhook taken off
  it before the workspace's own notice was posted, or a workspace before
  its creator's sign-up, starts a thread of its own.
- Two notes added to one thread at once (two notifiers, each with a
  milestone of the same workspace) may each edit the first message from
  their own read: the rows keep both lines, but the edit that lands last
  may miss the other's until the next note.
- Slack takes about one message a second in a channel. A roll-up of errors
  in many threads is that many posts, made one after another.
- A deploy that changes the notifier may have its `DeployStarted` taken
  off the queue by the notifier it replaces, which does not know the kind,
  logs it as not a notice and drops it. Its `DeployEnded` is then a
  message of its own. Rare, and nothing is lost but the thread.

## Acme's own

Acme, the canary (`acme/`), says what it finds wrong with the service in
Slack itself, with code of its own, not through the notifier. Two reasons.
It is the one part of the system outside the service, so when the service
is down, Acme can still say so, where the notifier may be down with it.
And it imports nothing of the service (docs/architecture.md, "Dependency rules"), so
it cannot use `contexts/notices` or `adapters/slack`: its port is
`acme/src/application/Slack.ts`, its adapter `acme/src/adapters/SlackHttp.ts`,
its rules `acme/src/domain/Reach.ts` and `Troubles.ts`, its words
`acme/src/domain/Notice.ts`.

| What                     | When                                                                                                                                                           | Said again                      |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| The service out of reach | Ingest or the API answered none of Acme's calls below 500 in 3 ticks or runs in a row (one that made no call to it, as a tick with nothing open, says nothing) | Once, until it is back          |
| Reachable again          | The first tick or run after that one of its calls is answered                                                                                                  | Once                            |
| Events wrong             | A tick found events wrong, and a scenario is newly in trouble or has a finding new to its trouble                                                              | Never for the same event        |
| A scenario right again   | None of its events wrong for an hour, and one sent since come out right (never one no longer sent)                                                             | Once, until it goes wrong again |

- **Not noisy.** At most one post of each a tick. A scenario in trouble
  has its later wrong events counted, not said, unless their finding is
  new (numbers aside) and the trouble has said fewer than 20; an outage
  that makes every minute's events wrong is one post, and the recovery
  says how many there were. A post never runs past 3,000 characters: one
  that would says the scenarios that fit, and the next tick the rest.
- **Acme's own failings are not the service's.** A part is down only on
  calls that went unanswered or were answered 5xx, and back only on one
  answered. A tick or run that made none (nothing open to check, its
  routing confirmed already, its ledger failing, its budget spent) says
  nothing of it either way. Acme sends only when it is run, so ingest is
  heard only in runs (from the control plane, or the round after each
  deploy), and a tick with nothing open makes no call at all.
- **Said once, in order.** What was told is kept in Acme's own ledger, in
  D1. One tick tells at a time, the one that took the ledger's lease (the
  cron and `POST /tick` can overlap). Every tick keeps what it heard of
  the service first, lease or not, and so does every run, which never
  tells; the tick that tells folds in every one waiting, in order, so a
  tick that could not tell, and a run, still count toward the three in a
  row. It keeps its whole decision (the
  posts, and the wrong events told and the states that go with them) in
  one row before it posts anything, then posts what is not yet posted,
  oldest first. A post Slack cannot take now waits for the next tick, and
  nothing decided after it is posted before it: a part's Back waits
  behind its Down while the Down is still waiting. One Slack refuses for
  good is logged and settled, and what comes after it goes ahead (a Back
  whose Down was refused is posted alone). A tick that could not decide
  what changed still posts what earlier ticks decided. A post is repeated
  only if Slack took it and its answer was lost, or the ledger could not
  record that it was posted.
- **Privacy.** Acme's data is all synthetic, and a post carries only
  scenario names, Acme's own findings and sentences, counts, statuses and
  times: never its API key, its report token, its signing secret or an
  address.
- **Settings.** `ACME_SLACK_WEBHOOK_URL`, a secret of the GitHub
  environment `acme`, which Acme's bootstrap (`bootstrap/acme.run.ts`)
  sets when it is given it and removes when not, and
  `.github/workflows/acme.yml` passes to Acme's deploy. Unset, Acme posts
  nothing. It may be the same channel as the notifier's alerts, or one of
  its own. Each deploy of Acme posts its outcome there too, as the
  service's deploy does: deployed, and whether the round it runs after
  deploying, and then its tick and report, worked; failed; or not run.

`acme/README.md`, "Slack", has each message as Slack is sent it, and
`acme/test/Telling.test.ts` runs them through the whole loop against a
model of the service and a stand-in for Slack.

## The deploy's own line

With Deploys set, each deploy of `prod` is one message in that channel, posted as it
starts and edited to how it ended. CI does not post it: it holds neither
Slack's token nor a channel, so a channel changed in the control plane
needs nothing from GitHub. `.github/workflows/deploy.yml` puts two notices
on the notices queue, which the notifier posts like any other:

- Before the deploy, "Tell the notifier the deploy started" puts
  `DeployStarted`: the stage, the short commit, its message's first line,
  who pushed it, and the run's ID and address. Posted as "Deployment to prod started:
  3f9c2a1 Fix the pager, pushed by ada" (the commit set as code), with a
  "Check deployment status" link, it starts the thread `deploy:<runId>`. On reruns CI
  appends `:<attempt>` to both notices' run IDs so a late outcome from
  another attempt cannot close the new thread.
- After it, whatever happened, "Tell the notifier how it ended" puts
  `DeployEnded`, the same and how it ended: `succeeded`, `failed`, or
  `skipped` (an earlier step failed, or the run was cancelled). It replies
  in the start's thread (`prod deployed: ...`, `prod failed to deploy:
...`, `prod was not deployed: ...`), adds that to the start's message,
  which is edited, and closes the thread. An edit notifies nobody, so a
  deploy that did not succeed is shown in the channel too
  (`reply_broadcast`). When the deploy failed and its output shows
  Cloudflare refusing it (a 403, an authentication error), the notice
  carries the hint `cloudflare-refused`, and the message says CI's token
  may lack a permission and the bootstrap may need running
  (`bootstrap/src/CiDeployToken.ts`).

A start records when the deploy began and links to the run for live
status. The notifier reads Deploys directly from the database after
looking up the thread and before posting. A missing or unreadable thread,
or one in a different channel, makes the result a standalone message.
An unreadable route retries the notice. With Deploys off, nothing posts.

After a reply, the notifier checks Deploys again before editing the start.
If the route changed, was disabled or cannot be read, it skips the edit
without reposting. Each Slack request uses the destination at its final
route check. A save after that check cannot recall the request, which
may finish after the save.

After posting the outcome, the notifier forgets the thread key only if
it still points to the start it read. A replacement start keeps its key.
A failed delete never retries the outcome. Unused keys expire with other
threads. As with other notices, the queue can redeliver an outcome if the
Worker stops after Slack accepts it but before the queue acknowledgment.

Each step finds the queue by its name with Cloudflare's API
(`GET /accounts/<account>/queues`) and sends with
`POST /accounts/<account>/queues/<queue_id>/messages`, the notice as the
message's JSON body (`content_type: "json"`), with CI's own Cloudflare
token, which may write to queues (`Queues Write`, already among its
permissions). The queue's name on `prod` is fixed for this,
`durablehooks-notices` (`NoticeQueueResource.ts`); every other stage keeps
Alchemy's random one. The notice's JSON is built by
`.github/scripts/deploy-notice.sh` with `jq`, from environment variables,
so a commit message cannot become a command, in the form a notice has on
the queue (`Schema.toCodecJson(Notice)`);
`adapters/notices-queue/test/DeployNotice.test.ts` runs the script and
decodes what it prints with the queue's own Schema. A queue not found (the
first deploy makes it; the end's step looks again, and finds it then) or a
send refused is said in the step's log, and neither step ever fails the
job.

A deploy that failed may leave no notifier to post its end: then the
notices wait on the queue for the next notifier to be deployed. And a
deploy that changes the notifier may lose its thread ("Known gaps",
above).

## Adding a kind

1. A `Schema.TaggedClass` in `domain/Notice.ts`, in the union, and its
   channel in `channelOf`. Only identifiers, names, counts and times. A
   field added to a kind later is optional: producers and the notifier
   may be a moment apart.
2. Its words in `domain/Wording.ts`, tested beside it. If it reads better
   with something its producer cannot cheaply know, add an optional field
   to `Facts` and look it up in `apps/notifier/src/DirectoryFacts.ts`.
3. Send it with `Notices.send` where it happens. A Worker binds the queue
   with `QueuedNotices.bind` (and `Cloudflare.Queues.WriteQueueBinding`),
   once: where more than one part of a Worker sends, provide
   `QueuedNotices.layer` and take `Notices` from it, as the API Worker
   does for Better Auth's hooks and the relay's upgrade.
4. A row in the table above, and a case in
   `test/integration/notices.test.ts`.

A new kind of error needs no new code: the filter is by outcome, status
and level, not by Worker. A new Worker is given the notifier as its Tail
Worker by spreading `ErrorTail.props` into its props, and a name in the
stack's `NotifierWorkerNames.bind`.

A new check is a `Found` in `domain/Found.ts` (with its `Check` name, its
case in `checkOf` and `keyOf`), its rule and thresholds in
`domain/Checks.ts`, its cool-down (and whether it says it is over) in
`domain/Cooldown.ts`, its words in `Wording.ts`, its read in
`apps/notifier/src/Checks.ts`, and a line in the job that runs it
(`Jobs.ts`).
