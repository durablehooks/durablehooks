# End-to-end tests

These tests use Durablehooks the way someone outside it does: webhooks over
HTTP to the ingest address, `dh` as a command, and the dashboard in a
browser. They import nothing from the workspace (a lint rule in
`bunfig.toml` enforces it), and their expectations come from the
documentation, with small schemas of their own.

They are the third of three test layers:

| Command                    | What runs                                                            |
| -------------------------- | -------------------------------------------------------------------- |
| `bun test`                 | unit tests beside the code, no stack                                 |
| `bun run test:integration` | `test/integration/`: the stack in-process, the typed client          |
| `bun run test:e2e`         | `e2e/journeys/`: the stacks as separate processes, used from outside |
| `bun run test:harness`     | `e2e/harness/`: the harness's own clean-up promises                  |

The Bun suites have their own configuration (`bunfig.toml`,
`test/integration/bunfig.toml`, `e2e/bunfig.toml`, `e2e/harness/bunfig.toml`),
passed with `--config`. Browser files use [e2e](https://e2e.com) and
`e2e/e2e.config.ts`. `bun run verify` runs all of them.

## The fast loop

Starting two stacks takes most of the time of a run, so keep them up:

```bash
bun run e2e:up                       # terminal 1: Acme and both stacks, until Ctrl-C
bun run test:e2e                     # terminal 2: every journey on both runners
bun run test:browser                 # all browser journeys
bun run test:e2e e2e/journeys/local/docs.e2e.ts       # one browser file
bun run test:e2e e2e/journeys/local/receive.test.ts    # one Bun file
bun test --config=e2e/bunfig.toml e2e/journeys/local/cli.test.ts   # one file, plain bun test
bun run e2e:status                   # what is up, and how much of the sign-up pool is used
bun run e2e:down                     # stop them from another terminal (or Ctrl-C in terminal 1)
```

`e2e:up` starts Acme, the stack with sign-in off and the stack with sign-in
on under the same supervised harness a run uses, waits until each is ready
(including the dispatcher canary, once), prints their addresses and writes
them to `.alchemy/e2e/instances.json`. `alchemy dev` rebuilds a Worker when
its source changes (`[Ingest] Rebuilding` ... `Updated in 1208ms`), so
product changes reach the running stacks without a restart. Acme and the
harness do not reload: after changing `e2e/acme/` or the stacks'
configuration, restart `e2e:up`. Stopping it, by Ctrl-C or `e2e:down`,
stops every process and removes every file the stages left; if it is killed
outright, the next run (or `bun run e2e:reap`) cleans up after it, as after
any dead runner.

`bun run test:e2e` (`e2e/run.ts`) says on its first line which of two
things happened:

- `e2e: attached to the instances of bun run e2e:up (pid N) in 80ms.` The
  file was there, its process alive (by pid and start time), and Acme and
  all four Workers answered. A stale file is removed and reaped.
- `e2e: no instances are up ...: starting this run's own...`, then
  `e2e: started in 12s.` It starts what its journeys use itself, runs,
  and stops them afterwards: Acme and both stacks, or, given only
  `e2e/journeys/local`, Acme and the stack with sign-in off
  (`Instances.stacksFor`; every hosted journey's `dh` also reaches the
  open stack with `--local`). Each Worker is bundled once and kept in
  `.alchemy/bundle-cache` for the next run built from the same source
  (`test/support/BundleCache.ts`); `e2e:up` does not, since its stacks
  follow edits. This is what CI and `verify` do.

Either way the run bundles `dh` once and shares its instances with both
runners. A directory selects both kinds of file beneath it. An explicit
file selects only its runner. The two pools take turns to leave CPU for
the Workers.

- Bun runs `*.test.ts`, local and hosted at once when given no paths, up to
  four workers each. Named paths use one Bun process with up to six workers.
  Tests of a file may run concurrently. Give Bun flags an explicit path,
  for example `bun run test:e2e e2e/journeys/local/receive.test.ts --timeout 120000`.
  Flags alone are rejected so they cannot silently skip the browser suite.
- e2e runs `*.e2e.ts`, up to four workers. Files run in parallel and tests of
  one file run in order, each with fresh browser state. Pass runner flags
  with `bun run test:browser`, for example `bun run test:browser --grep passkey`.

### Runs that come back

Instances outlive runs, so nothing a run leaves may matter to the next:

- Every journey works in an environment of its own (a fresh identifier on
  the open stack, a new environment on the hosted one) and receivers with
  random names. Nothing counts what is in a shared place.
- The hosted stack's sign-up allowlist is fixed when it starts. It is given
  a pool of 2000 addresses (`person-0001+e2e-<stage>@example.com` ...,
  each carrying the stage's name, so the mail to it is the stage's: see
  "Account mail" below), handed out in
  order by a counter beside the instances file, under a lock, so workers
  and consecutive runs never reuse one. Most hosted journeys share one
  account per file (`support/Owner.ts`: signed up over HTTP, no device
  flow) and make environments, so a warm run takes about 10 addresses: the
  pool lasts about 200 runs. When it is used up the run says so; restart
  `e2e:up` for a new stage and a fresh pool. (A product change would remove
  the limit: an allowlist entry for a whole domain, such as
  `*@example.com`. It is not made here.)
- The hosted stack has one operator, `operator+e2e-<stage>@example.test`. The control plane's
  journey makes its account if a run before it has not, and every address
  it lets sign up is new.
- Each journey's `dh` has its own config directory, so journeys that change
  what `dh` remembers (`dh use`, `dh logout`) cannot disturb each other.

### Account mail

The hosted stack sends account mail, as the hosted service does: it is
started with a sender (`DURABLEHOOKS_MAIL_FROM`), so signing up sends a
six-digit code and gives no session until it is entered, and a forgotten
password is reset with a code. The local simulator writes each mail to
`.alchemy/local/email/` (its text under `text/`, its HTML under `html/`),
before the request that sent it is answered. `support/Mailbox.ts` reads
them as a person reads an inbox: the newest mail to an address, the six
digits on a line of their own, and in an invitation to a workspace or word
that an address may sign up, the link on a line of its own
(`Mailbox.link`). It knows a mail only by its words: its first line names
the address it went to, and what it says tells its kind.

The folder is every stage's, and nothing in a file names the stage that
wrote it. So every address a hosted stage lets sign up, its operator's and
its canary's carry the stage's name (`LocalStack.addressFor`,
`+e2e-<stage>@`), and the mail that names it is removed with the stage,
when it stops and by the reaper. A journey that is not about signing up
makes its owner through the sign-in system's endpoints, the code included
(`Browser.signUpConfirmed`, `Owner.ts`); one in Chromium enters the code on
the page (`BrowserJourney.confirmOnPage`). No address is sent more than one code
a minute, and nothing says when one is held back: a journey that needs a
second code within the minute asks again, as the page tells a person to,
until it comes (`hosted/sign-in-page`, the reset).

### Readiness, and when a journey fails

A stack is ready only when `alchemy dev` has printed `Done` on the ports it
was given, the API and ingest Workers answer, and a canary webhook has gone
through the queue to Acme within seconds. The local queue drops messages
sent before the dispatcher has registered (docs/definition.md, "A lost
message costs 30 seconds"), so no journey starts before that is past.

A failed local journey using the harness keeps its logs and Acme records
and prints the path. Browser failures also leave the runner's trace in
`e2e/.e2e/results/<journey>/trace.md`, with the failed step, screenshot
and screen text. The next run replaces these results. Treat them as
sensitive, since a test can reveal a key. CI prints browser test names,
status and failure locations and leaves browser artifacts off the upload.
If the browser runner fails, the CI job log also records HTTP status codes
for Acme and each running stack just before cleanup. An unreachable endpoint
is marked as such. The job's log artifact keeps a separate `failure.json`
for each failed browser journey. It lists up to 30 recent network failures
by step, method, route family and status, plus counts of selected stack
messages during that journey. Other journeys can use those stacks at the
same time. A missing stack log gives a null count summary. The artifact
omits request URLs, headers, bodies, browser traces and raw stack output.

### The real browser

The first browser run downloads the pinned Chromium if needed. To install
ahead of time use `bun run --cwd e2e browser:install`. CI adds `--with-deps`
for system libraries. A missing browser fails the run. No model is configured,
telemetry is disabled and failed journeys have zero retries.

For a page alone, use the runner's `test`, `screen` and `expect` as in
`journeys/local/docs.e2e.ts`. For a journey that also needs the CLI, Acme,
mail or an account, use `browserJourney` from `support/BrowserJourney.ts`.
It runs an Effect with the same services and scoped cleanup as a Bun journey.
`support/Page.ts` uses the runner's locators and keyboard. The live Playwright
surface tracks outgoing requests, reads exact DOM text and attaches Chromium's
virtual passkey authenticator. A page starts at 420 by 760. Use `page.resize`
to check a wider layout.

Use `anotherPage` for a second person with separate cookies. A passkey stays
with its page throughout a journey. An operator signs out of the dashboard
before opening the control plane because locally a cookie reaches every port
of `localhost`.

### Against a stack that is already running

`DURABLEHOOKS_E2E_HOSTED_API_URL`, `DURABLEHOOKS_E2E_HOSTED_INGEST_URL`,
`DURABLEHOOKS_E2E_HOSTED_WEB_URL` and `DURABLEHOOKS_E2E_HOSTED_ADMIN_URL`
point the hosted journeys at a stack this run does not start, such as a
deployment; `DURABLEHOOKS_E2E_HOSTED_ALLOWLIST` lists the addresses they may
sign up with. Only the service boundary exists so far: nothing else about
running against a deployment has been built.

## Acme, by hand

Acme (`acme.ts`) is the outside world in one small server. As a provider it
sends webhooks; as the customer's app it receives deliveries, records each
one exactly (method, path, query, headers, body bytes, time), and answers
as it was scripted to. State is in memory.

```bash
bun e2e/acme.ts               # listens on 3000
bun e2e/acme.ts --port 3100
```

It prints its address and a cheat sheet. With `bun run dev` up and
`durablehooks.config.ts` applied (`bun dh apply`), deliveries go to the
receiver `app`:

```bash
# Send a webhook, and see what Durablehooks answered.
curl localhost:3000/emit -d '{"to":"http://localhost:4400/in/local/stripe","json":{"hello":"world"}}'
curl localhost:3000/emit/stripe -d '{"to":"http://localhost:4400/in/local/stripe"}'
curl localhost:3000/emit/github -d '{"to":"http://localhost:4400/in/local/github","event":"push"}'

# A burst: 20 sends, 5 at a time, of a 64 KiB body.
curl localhost:3000/emit -d '{"to":"http://localhost:4400/in/local/stripe","size":65536,"count":20,"concurrency":5}'

# What the app was sent; wait until 2 requests have arrived, or 30 seconds.
curl localhost:3000/receivers/app/received
curl 'localhost:3000/receivers/app/received?wait=2&timeout=30000'

# Script the app: answer 500, fail twice then succeed, be slow, hang, drop.
curl -X PUT localhost:3000/receivers/app/behavior -d '{"status":500}'
curl -X PUT localhost:3000/receivers/app/behavior -d '{"failFirst":2}'
curl -X PUT localhost:3000/receivers/app/behavior -d '{"delayMs":5000}'
curl -X PUT localhost:3000/receivers/app/behavior -d '{"hang":true}'
curl -X PUT localhost:3000/receivers/app/behavior -d '{"drop":true}'

curl -X POST localhost:3000/reset    # forget everything, release hung requests
curl localhost:3000/health
```

`POST /emit` takes `to`, and optionally `method`, `headers`, one of `json`,
`text`, `base64` or `size` (a body of that many bytes), `count` and
`concurrency`. It answers with what it sent (the body in base64) and every
answer it got. `/emit/stripe` and `/emit/github` send payloads and headers
as those providers do, signed with the secrets in the cheat sheet. A
receiver is any path under `/hooks/<name>`. The schemas are in
`acme/Wire.ts`, and tests drive it through `support/Acme.ts`.

## Clean-up

Everything with a lifetime is a scoped resource, so a pass, a failure, a
test's timeout and Ctrl-C all go through the same release.

**What one stack leaves**, as found by comparing `.alchemy/` before and
after `alchemy dev --stage <stage>`: its state
(`state/Durablehooks/<stage>/`), the Workers' bundles
(`bundles/Durablehooks-<stage>-*`), each Worker's cache
(`local/cache/<worker>/`), the environment objects' SQLite
(`local/<environment host>-Environment/`), the mail it sent
(`local/email/`, found by the stage's name in its addresses), the control database
(`local/d1/cloudflare-runtime-D1DatabaseObject/<id>.sqlite*`) and its
gateway's cache (`local/cache/alchemy-d1-gateway-<database>/`), and the
run log (`log/*-pid<pid>.ndjson`). Worker and database names are random and
read from the stage's state. Alchemy has no command for this:
`alchemy destroy --stage` removes only the state, and writes a log of its
own. `test/support/StageFiles.ts` has the details; it lives outside `e2e/`
because the integration layer uses it too, to remove what
`@alchemy.run/test`'s destroy leaves behind (`test/integration/preload.ts`),
and a lint zone keeps it importing nothing of Durablehooks or either layer.

**What it runs**: `bun alchemy dev`, its supervisor, the child that runs the
stack, a sidecar in a process group of its own, and `workerd` processes
under the sidecar. Stopping one (`support/ProcessTable.ts`) collects the
whole tree by parent and by process group before signalling anything,
sends SIGINT (what Ctrl-C sends), gives it 15 seconds, then SIGTERM, then
SIGKILL, and fails if anything survives. Then the ports must be closed and
the stage's files are removed.

**Ctrl-C** during a run stops every stack before the run exits. A second
Ctrl-C kills everything at once.

**A run killed outright** (SIGKILL, a crash, a closed laptop) runs no
clean-up. So every process the harness starts has an entry in
`.alchemy/e2e/`: the runner's pid, the stage and ports, and the process tree
as last seen. The run's temporary directory has an entry of its own from the
moment it is made (`support/LedgerFile.ts`), so a runner killed before it
started anything still has its directory removed. A dead `e2e:up` is a dead
runner like any other, and its instances file is removed with it. Each run begins by reaping the entries of runners that are no
longer alive: it stops their processes (a root only if its command line
still carries the stage, anything else only if it is the same process by pid
and start time), removes their stages' files and temporary directory, and
then the entry. To do it by hand:

```bash
bun run e2e:reap
```

## Writing a journey

A journey is one file in `journeys/local/` (sign-in off: a developer on
their machine) or `journeys/hosted/` (sign-in on: an owner with a
deployment):

```ts
import { expect } from "bun:test";
import { Effect } from "effect";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import { journey } from "../../support/Journey.ts";
import { OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";

journey(
  "a developer ...",
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const acme = yield* Acme;
    const dh = yield* Dh.make({
      local: open,
      environment: yield* Names.environment,
    });
    // ...
  }),
  { timeout: 120_000 },
);
```

- On the open stack any well-formed environment identifier is an
  environment: take a fresh one from `Names.environment`, so journeys never
  share data. A hosted journey takes the file's owner (`const owner =
Owner.once()` at the top, `yield* owner` inside), makes an environment
  with `owner.environment(purpose)` and a `dh` of its own with
  `owner.cli({ environment })`. Only journeys about signing up or `dh login`
  take a new address from `Accounts.next`.
- Tests of a file run concurrently (`--concurrent`), so a journey must not
  depend on another's order or leave state another reads.
- `Dh.make` gives a `dh` with its own config directory and none of your
  `DURABLEHOOKS_*` variables. `run` runs a command to the end; `json`
  decodes `--json` output with a schema; `start` runs one that keeps going,
  such as `dh login`, whose output can be awaited line by line.
- `Browser.make` is a fast browser over HTTP with a cookie jar;
  use `browserJourney` for a real one.
- Never sleep, not even a second. Wait with Acme's long poll
  (`received(name, { wait })`), a process's `line`, `page.says`, or
  `eventually`. The `tests/no-waiting` lint refuses a sleep or a timer in
  `journeys/` and `support/` (its allow list, with a reason per entry, is
  in the root `bunfig.toml`). A timing rule is a unit test with a
  `TestClock`, never a journey.
- A new journey earns its place: a promise a person would notice broken
  that no lower layer can prove as strongly. A journey is removed only
  once its promise is proven below at the same strength.
- Options: `timeout`; `concurrent`; `skip`; `failing` (below).

### Expected failures

When a journey shows the product does not do what is documented, or what is
plainly right, it keeps the right expectation, wraps it in `gap`
(`yield* gap(() => expect(...))`), and is marked
`failing: "<what happens instead>"`. It then passes while that `gap`
fails, printing `Expected failure: <name>` and the reason. It fails if it
passes (the product caught up: remove the mark and the `gap`) and if it
fails any other way (any other `expect`, such as one that checks a step
setting the journey up, a timeout, a crash, a harness error), so a broken
test cannot hide behind the mark. The known gaps of docs/definition.md that can
be seen from outside are written this way too.

## The journeys

Each journey is a promise a person would notice broken, followed through
the product as they would meet it, in named steps. What a lower layer
proves (a screen's every state, every refusal's words, a flag's every
mistake) is proven there and not again here: each file's comment says
where. Forty-one journeys, one or two a file. Among them, each critical path
a person depends on is followed once, end to end: a webhook received,
routed and delivered; a failing app retried, its issue dealt with and its
deliveries replayed; signatures verified, held, put right and rolled;
routing from the file and from the dashboard; alerts set up and arriving;
signing up, in, out and with a passkey; keys, members and tenants kept
apart; and the control plane.

| File                         | Who, doing what                                                                                                                                                                            |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `local/receive`              | a developer reads back what a provider sent: JSON exactly, binary byte for byte, an empty body, listed newest first                                                                        |
| `local/deliver`              | routes a source to two apps: each gets it once, byte for byte, with the headers a destination gets and our signature; a source with no connection is stored                                |
| `local/failing-destination`  | one source to four apps: one answers 500, one is slower than its timeout, one drops the connection, one is not there; each fails as itself, said by `dh`                                   |
| `local/routing-changes`      | applies the config file without a connection; a file behind what was connected since, refused with the lines to add, applied with them, and `--force`                                      |
| `local/burst`                | a provider sends 50 webhooks, 10 at a time                                                                                                                                                 |
| `local/cli`                  | `dh use local` and plain commands, `dh login` with sign-in off; `--json` prints only JSON and a change says where on stderr                                                                |
| `local/listen`               | `dh listen` with nothing to send, then a webhook `via: "listen"` delivered and tailed, a verified one signed fresh, one sent while stopped, a host off the machine refused, `--allow-host` |
| `local/send-and-tail`        | `dh send` and `dh tail` side by side; a failing app's retries, issue opened and resolved, as text and as `--json`                                                                          |
| `local/replay`               | a delivery waiting for its retry cancelled and refused again; replays by id, `--failed` narrowed, and of a request once its source is connected                                            |
| `local/verification`         | a Stripe source that verifies: warned of, given a secret, verified and held webhooks said by `send`, `list` and `tail`; checked again; `dh trigger` and a fault                            |
| `local/dashboard`            | in Chromium: a webhook pushed to the live list and delivered; the request beside the list; a column, a saved view, a search; the overview and connections; its own origin only             |
| `local/dashboard-replay`     | in Chromium: what failed counted in the sidebar with its issue; one replayed from its request, the rest from Deliveries; the counts go                                                     |
| `local/dashboard-signatures` | in Chromium: a held webhook put right from its page, a test event from the source's screen, a destination's secret revealed                                                                |
| `local/issues`               | in Chromium: two failing apps, an issue each; one acknowledged and resolved from its panel, the other with `dh issues`, which the open page shows                                          |
| `local/secret-roll`          | a Stripe source's secret rolled with `--keep`: the old one verifies before and during the overlap, the new during and after, the old held once it ends                                     |
| `local/timeline`             | reads a signed webhook's timeline in Chromium, at a desktop's width and a phone's: verified, two lanes, a failed attempt and its retry, signatures described, never shown                  |
| `local/get-started`          | follows Get started in Chromium from a new environment to its first delivery                                                                                                               |
| `local/docs`                 | a reader searches the docs from the keyboard, lands on a page and heading, and copies a command, in Chromium                                                                               |
| `hosted/sign-in-page`        | in Chromium: a first `dh login`, signing up with the mailed code, the workspace made and a webhook to it, its own origin only; signing out first, then Deny; a password reset by a code    |
| `hosted/passkeys`            | adds a passkey in Settings, in Chromium; signs in with it alone to approve `dh login`; sees it listed; removes it, after which it signs nobody in and the password does                    |
| `hosted/invitations`         | an owner invites from Members; the person follows the mailed link, signs up with the address fixed, enters the code, accepts                                                               |
| `hosted/dashboard`           | in Chromium: signed out, nothing but the way in; a new person signs up, a first webhook pushed, a saved view, a key, members, signing out and back                                         |
| `hosted/dashboard-replay`    | in Chromium: a signed-in owner replays a failed delivery from its request; delivered, and the timeline says "Replayed by" them                                                             |
| `hosted/connections`         | in Chromium: Add destination from Connections; a webhook delivered to it; Not in config, and the lines Add to config gives applied with `dh apply`                                         |
| `hosted/alerts`              | in Chromium: alerts by mail and to a Slack webhook turned on in Settings, a test alert arriving both ways; the webhook shown by host and last four                                         |
| `hosted/local-environment`   | in Chromium: a new person's local environment, its commands run as printed, `dh listen` online in the bar, the menu and `dh listener`, a webhook sent while stopped                        |
| `hosted/closed-door`         | no credentials and made-up ones on every route `dh` uses, and every `dh` command refused, nothing made                                                                                     |
| `hosted/api-keys`            | a key shown once, used by a program, refused elsewhere as a made-up one, unable to manage, revoked; the exports it prints                                                                  |
| `hosted/tenant-isolation`    | two owners: every refusal to read or apply the same as for a made-up identifier; a webhook to one never in the other's                                                                     |
| `hosted/context`             | `dh use` by name, slug and id, a shared name, `--local`, where a change was made, the whole address, `dh login` again; `dh logout`                                                         |
| `hosted/delivery`            | routing in a hosted environment, a webhook and `dh send` delivered once; a second environment kept apart; ingest's 404 for an unknown address                                              |
| `hosted/control-plane`       | in Chromium: only an operator signs in; a tenant found, narrowed, suspended, disabled, found by its ingest URL, deleted, a pasted key refused; an operator's passkey                       |

## What this suite found

The expected failures, and two properties of the local stacks:

- Under concurrent use, the hosted stack's control database (one D1
  database, a SQLite file the local Workers open from separate `workerd`
  processes) was locked by one Worker while another used it: `SQLITE_BUSY`
  in workerd's log, and `D1_ERROR: Failed to get session commit token:
internal error` in the Worker, so an operator's sign-in was now and then
  "not working just now". D1 never says that, so the fix is the simulator's:
  it is patched to wait for the lock as D1 would
  (`patches/@alchemy.run%2Fcloudflare-runtime@*.patch`, held to it by
  `test/integration/local-d1.test.ts`), and the D1 adapter does not treat a
  lock as transient. What it does send again is D1's own transient failures
  (`adapters/d1/src/TransientFailure.ts`, docs/definition.md); what is left
  is a 503 with `Retry-After`, and `dh` asks again. What made the locks
  long was six journeys with a browser each, run at once on two cores: each
  took 30 to 45 seconds where four cores took 4 to 9, and any page's wait
  could run out. Browser workers now run the journeys of each file in order. The hosted half has no
  retry of its own. Acme still sends a webhook again on 503, as providers
  do, and a journey says so on stderr (`acme: resent after 503 ...`) when
  it had to, so a rise is seen.
- While one delivery waits on a destination that does not answer, the open
  stack's dispatcher takes no other batch, so deliveries to other
  destinations wait too. `test/integration/deliver.test.ts` states the
  right behaviour as an expected failure, not a journey: here other files'
  journeys share the stack's queue, and can fill it until it starts a
  second batch beside the first, so the late delivery goes out on time and
  the journey passed. The journeys that make a destination slow give it a
  timeout of a few seconds, so the others are held up that long at most.

## What this suite does not cover, and what does

From outside, some promises cannot be seen without faking them:

- **The pending-delivery sweep and the 90-second claim lease** (a delivery
  sent twice when a dispatcher stops before reporting): seeing either needs
  a dispatcher stopped mid-send, or 90 seconds of waiting.
  `adapters/sqlite/test` covers the sweep and the claim against real SQLite.
- **The hour a delivery waits for a machine, and the sweep's nudges** (a
  machine told again, then the delivery failed): seeing either takes the
  clock moved. `adapters/sqlite/test` covers both with `TestClock`.
- **A message lost before the dispatcher registered** (docs/definition.md,
  "A lost message costs 30 seconds"): the harness waits it out with its
  canary before any journey starts.
- **Rate limiting of sign-in across isolates**: one local stack has one
  isolate per Worker; there is nothing to observe until Workers scale out.
- **The dashboard's every screen and state**: the journeys follow a person
  through it once. What each screen shows for each answer of the API
  (empty, failed, narrowed, paged) is covered in `apps/web/test/app` and
  `apps/web/test/admin`, against the views themselves.
- **Every refusal's words, and every mistake with a flag**: `dh` as a
  process against a stand-in API (`apps/cli/test/Program.test.ts`: an
  identifier that names nothing, a page's flags, a flag out of range, a
  config file that is not valid, no stack running, `--help` on every
  command), and the API's refusals in `test/integration/`.
- **Sizes, methods and paging at ingest; trace context; issues and alerts
  in full; a destination that is not a public address; the secrets key's
  rotation; a revoked invitation; a tenant's passkey on the control
  plane**: `test/integration/` (`receive`, `deliver`, `alerts`,
  `destinations`, `secrets-key`, `invitations`,
  `passkeys`), each with the screen's words in `apps/web/test`.
- **A new environment's address missed for 10 seconds** after it was probed
  before it existed: slugs are 60 random bits given by the server, so no
  one outside can probe a slug before the environment exists.
- **Stack state on one machine, the control database's change log, a CLI
  session's reach**: properties of deployment and storage, not of what a
  person sees.

## Layout

```
acme.ts            the world server; acme/ holds its pieces
run.ts             bun run test:e2e: attach or start, then the journeys
up.ts, down.ts, status.ts   bun run e2e:up / e2e:down / e2e:status
reap.ts            clean up after killed runs
support/           the harness (ProcessTable, Supervised, Ledger,
                   LedgerFile, Reaper, LocalStack, Instances, World,
                   Journey) and the drivers (Dh, Owner, Http, Browser,
                   BrowserJourney, Page, Acme, Eventually)
harness/           tests of the harness's own clean-up promises
journeys/local/    sign-in off
journeys/hosted/   sign-in on
../test/support/StageFiles.ts   what a stage leaves in .alchemy/, shared
                   with the integration layer
```
