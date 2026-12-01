# Notices

The service tells whoever runs it what matters, in Slack: who signed up
and got going, what operators did, what broke. This page lists every kind
of notice, who sends it, when, what it says, where it goes and how often
it may repeat. [definition.md](definition.md) has the short version,
under Observability.

**What is built.** Slice 1: the shape below, the notices queue, the
notifier Worker, the Slack adapter, and the first two kinds, `SignedUp`
and `WorkspaceCreated`. And each deploy of `prod` posts its outcome.
Slice 2: an environment's milestones, `FirstRequest`, `FirstDelivery` and
`MachineLinked`. Slice 3: the operator audit, `OperatorActed` and
`OperatorSignedIn`. Checked by the unit tests beside each package and by
`test/integration/notices.test.ts`, against a stand-in for Slack.

## Shape

A notice is data, not text. `contexts/notices` holds:

- `domain/Notice.ts`: the `Notice` union, one `Schema.TaggedClass` per
  kind, and `channelOf`, the channel each kind goes to.
- `domain/Wording.ts`: what each says, a pure function of the notice and
  of what the notifier looked up for it (`Facts`).
- `application/Notices.ts`: the port producers send through. It never
  fails.
- `application/Slack.ts`: the port the notifier posts through, and its
  two failures: `SlackUnavailable` (tried again) and `SlackRejected`
  (dropped).
- `application/Announcer.ts`: the notifier's use case: look up, word,
  post.

Producers never call Slack. They put the notice on the notices queue
(`adapters/notices-queue`), and the notifier Worker (`apps/notifier`)
takes it off, looks up what it needs in the control database through
tenancy's ports, words it and posts it (`adapters/slack`). So a request
never waits on Slack, an environment's object still makes no outgoing
calls, retries come from the queue, and only one Worker holds a webhook.

## The queue

`NoticesEu`, in the EU jurisdiction, as the stack's other queues are: a
notice carries an account's email address. A message is the notice's
JSON form (`Schema.toCodecJson(Notice)`).

- **Sending.** `QueuedNotices` gives a send one second. One that fails or
  takes longer is logged as a warning and dropped: nothing a person does
  fails or waits because of a notice.
- **Consuming.** Batches of up to ten, gathered for at most five seconds,
  posted one at a time (Slack takes about one message a second on a
  webhook). Each message is settled on its own.
- **Retrying.** A post Slack could not take now (no answer within ten
  seconds, a 429, a 5xx) is tried again after 15 seconds, then twice as
  long each time up to 15 minutes, and never sooner than a 429's
  `Retry-After`: ten retries, about an hour and a quarter in all. Then it
  is logged as an error and dropped. There is no dead-letter queue: a
  notice that late is not worth keeping.
- **Dropping.** A message that is not a notice is logged as an error and
  acknowledged. So is a post Slack refused for good (a 4xx other than
  429: a revoked webhook, an archived channel), which is never tried
  again.

## Channels and settings

Two channels:

- `growth`: sign-ups, new workspaces, an environment's milestones, what
  operators did, and later a daily digest. Read when convenient.
- `alerts`: later, checks that found something wrong and errors. Read
  now.

Two settings, read by the notifier and nowhere else, both secrets:

- `DURABLEHOOKS_SLACK_WEBHOOK_URL`: the incoming webhook for everything.
- `DURABLEHOOKS_SLACK_ALERTS_WEBHOOK_URL`: optional, where alerts go
  instead. Unset, they go to the first.

Neither set is no Slack: the notifier logs what it would have posted, at
debug level, and acknowledges it. That is the case under `alchemy dev`,
in every test that does not stand in for Slack, and on a deployment
without the setting. The alerts webhook alone is refused, and so is any
address but Slack's own (`https://hooks.slack.com/...`): plain `http` is
let through only to `localhost` or `127.0.0.1`, for the tests. A value
that will not do stops the stack when it is planned, without repeating
the address, which is the channel's credential.

Deployed, the bootstrap stack sets both as secrets of the GitHub
environment `production`, from the shell it runs in, or removes them when
they are not given, and `deploy.yml` passes them to the stack
(CONTRIBUTING.md, "Slack").

## Privacy: what a notice never carries

A tenant's data stays out of Slack, as `apps/admin/src/OperatorView.ts`
keeps it out of the control plane: never a webhook's body or headers, an
API key or any part of one, a session or a token, a destination's URL or
name, or a query string. An account's email address, a workspace's and an
environment's name and slug, counts, identifiers and times are fine. An
error's text, when a later kind carries one, is cut short and has its
query strings removed.

Everything a person chose (an email address, a name, a slug) is escaped
before it is put in a message (`&`, `<`, `>`), so a name cannot mention a
channel or make a link.

## Every kind

| Kind               | Sent by                                                                                | When                                                                | Channel | Repeats  |
| ------------------ | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------- | -------- |
| `SignedUp`         | The API Worker, from Better Auth's `user.create.after` (`apps/api/src/Auth.ts`)        | An account is made                                                  | growth  | Each one |
| `WorkspaceCreated` | The API Worker, from the organization plugin's `afterCreateOrganization`               | A workspace is made, from the dashboard, `dh` or the API            | growth  | Each one |
| `FirstRequest`     | The environment's object, after `receive` (`apps/environment/src/Milestones.ts`)       | An environment stores its first webhook ever                        | growth  | Never    |
| `FirstDelivery`    | The environment's object, after an attempt is recorded                                 | An environment's first delivery is delivered                        | growth  | Never    |
| `MachineLinked`    | The API Worker, from the relay's upgrade (`apps/api/src/RelayUpgrade.ts`)              | An environment is listened to from a machine, the first time        | growth  | Never    |
| `OperatorActed`    | The admin Worker, as the operator log's listener (`apps/admin/src/OperatorNotices.ts`) | An operator's action in the log has ended                           | growth  | Each one |
| `OperatorSignedIn` | The admin Worker, as the operator log's listener                                       | A sign-in to the control plane with an operator's address has ended | growth  | Each one |

### `SignedUp`

Carries the account's identifier, its email address, its name if it gave
one, how the address was let sign up, and when. How it was let in is
`SignInPolicy.admission` (`contexts/tenancy`), asked by the `before` hook
that decides whether it may, and left on the request's context for the
`after` hook: `listed` (the deployment's sign-up list), `added` (an
operator added it) or `operator` (an operator's own). The notice is sent
in the background: Better Auth's `runInBackground`, which Alchemy keeps
the request alive for with `waitUntil` after the answer has gone.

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
good, to the growth channel, and none says anything of the webhook, the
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
  (`adapters/sqlite/src/Firsts.ts`): a request is the first when no request
  has a lower identifier (identifiers sort by time, and requests are never
  deleted); a delivery is the first delivered when no other delivered one
  was completed before it. Exactly one thing is first, however calls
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
first. A first machine written by a statement whose answer was lost, and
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
signed in to (none when refused), how it ended and when.

**What the notifier adds** (`DirectoryFacts.ts`): what the target is now,
as the directory has it: an environment's name and its workspace's (as
for a milestone), a person's address (`PeopleRepository.find`), an API
key's environment (`ApiKeyRepository.findById`), a workspace's name. A
thing the directory no longer has (an environment just deleted) is named
by the log's label or identifier. A sign-up address is its own name. And
a link to the control plane's Log narrowed to the target's history
(`/log?targetKind=...&targetId=...`), or, for a sign-in, to that
address's sign-ins (`/log?operator=...&action=operator.sign-in`). The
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
mentions nobody. A row whose end could not be written says so.

> Operator action succeeded: Suspend an environment (production in Analytical Engines), by operator@example.com
> \>runaway destination
> environment `env_…` · slug `k3v8…` · workspace `org_…` · log entry `opa_…` · 2026-11-30 12:04 UTC · Its history in the control plane

> Operator action failed: Disable an account (operator@example.com), by operator@example.com

> Operator action interrupted (it may or may not have taken effect): Delete an environment (environment `acme-prod`), by operator@example.com

> Operator signed in to the control plane: operator@example.com
> account `usr_…` · log entry `opa_…` · 2026-11-30 12:04 UTC · Their sign-ins in the control plane

> Failed sign-in to the control plane: operator@example.com

A sign-in is recorded, and so told, only for an address on the
operators' list: any other is turned away as a wrong password before it
reaches the log (`apps/admin/src/SignIn.ts`), so a tenant cannot fill
the channel. A failed one is a wrong password for an operator's address,
or a sign-in system that could not be reached.

## The deploy's own line

The last step of `.github/workflows/deploy.yml` posts one line to
`DURABLEHOOKS_SLACK_WEBHOOK_URL`, when it is set, whatever happened: `prod
deployed`, `prod failed to deploy`, or `prod was not deployed` (an
earlier step failed, or the run was cancelled), with the short commit,
its message's first line, who pushed it and a link to the run. When the
deploy failed and its output shows Cloudflare refusing it (a 403, an
authentication error), the line adds that CI's token may lack a
permission and the bootstrap may need running
(`bootstrap/src/CiDeployToken.ts`). The JSON is built with `jq` from
environment variables, so a commit message cannot become a command, and
the step never fails the job. It does not go through the notifier: a
deploy that failed may have no notifier to go through.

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
