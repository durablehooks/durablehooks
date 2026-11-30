# Notices

The service tells whoever runs it what matters, in Slack: who signed up
and got going, what operators did, what broke. This page lists every kind
of notice, who sends it, when, what it says, where it goes and how often
it may repeat. [definition.md](definition.md) has the short version,
under Observability.

**What is built.** Slice 1: the shape below, the notices queue, the
notifier Worker, the Slack adapter, and the first two kinds, `SignedUp`
and `WorkspaceCreated`. And each deploy of `prod` posts its outcome.
Checked by the unit tests beside each package and by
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

- `growth`: sign-ups, new workspaces, and later milestones, what
  operators did and a daily digest. Read when convenient.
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

| Kind               | Sent by                                                                         | When                                                     | Channel | Repeats  |
| ------------------ | ------------------------------------------------------------------------------- | -------------------------------------------------------- | ------- | -------- |
| `SignedUp`         | The API Worker, from Better Auth's `user.create.after` (`apps/api/src/Auth.ts`) | An account is made                                       | growth  | Each one |
| `WorkspaceCreated` | The API Worker, from the organization plugin's `afterCreateOrganization`        | A workspace is made, from the dashboard, `dh` or the API | growth  | Each one |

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
   with `QueuedNotices.bind` (and `Cloudflare.Queues.WriteQueueBinding`).
4. A row in the table above, and a case in
   `test/integration/notices.test.ts`.
