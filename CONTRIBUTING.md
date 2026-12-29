# Contributing

Check [the licence map](LICENSING.md) before contributing. Changes to a
file use that file’s licence. Keep hosted-only paths in [cloud.json](cloud.json)
and check that the [self-hosted export](SELFHOST.md) builds independently.

The repository uses [Bun](https://bun.sh) for packages, tests, formatting,
linting and typechecking. Browser journeys use [e2e](https://e2e.com) on Bun.
There is no `typescript` dependency.

It needs a canary build: `bun lint` is not in a Bun release yet. The exact
build is pinned in `package.json` (`packageManager`). Install the same one
with `npm install --global bun@<that version>`.

```bash
bun install
bun run verify    # format check, lint, typecheck, all three test layers
bun run verify:changed  # fast checks and targeted checks for the diff
bun run verify:fast  # format check, lint, typecheck, unit tests: seconds
bun fmt           # format
bun lint --fix    # lint and apply fixes
bun check         # typecheck
bun test          # unit tests: fast, no stack
bun run test:integration   # the stack in this process, through the typed client
bun run test:e2e  # the stack from outside, as a person uses it
bun run test:browser  # just the browser journeys, with pinned Chromium
bun run test:harness  # the end-to-end harness's own clean-up tests
bun run e2e:up    # keep end-to-end instances up, so test:e2e takes seconds
```

The three test layers each have their own configuration, so each
command runs only its own files:

| Layer       | Command                    | Files                                                                     | Configuration                             |
| ----------- | -------------------------- | ------------------------------------------------------------------------- | ----------------------------------------- |
| Unit        | `bun test`                 | `test/` beside the code in `contexts/`, `adapters/`, `apps/`, `packages/` | `bunfig.toml`                             |
| Integration | `bun run test:integration` | `test/integration/*.test.ts`                                              | `test/integration/bunfig.toml`            |
| End-to-end  | `bun run test:e2e`         | `e2e/journeys/`                                                           | `e2e/bunfig.toml` and `e2e/e2e.config.ts` |
| Harness     | `bun run test:harness`     | `e2e/harness/`                                                            | `e2e/harness/bunfig.toml`                 |

Run `bun run verify:changed --dry-run` to inspect checks for the diff
against the merge base with `origin/main`, including uncommitted and
untracked files. Pass `--base <ref>` to compare with another branch.
Omit `--dry-run` to run the plan. Selection is by path. Use the
[verification map](docs/verification.md) for additional behaviour-specific
checks and live screen checks. The merge queue runs every layer.

The integration tests boot the stack in-process with `@alchemy.run/test`
and call it with the API's typed client. They run in lanes
(`test/integration/Lanes.ts`): the files of a lane share one stack,
deployed with that lane's settings, and the lanes run at once, each on a
stage and ports of its own, in about a minute in all. Every stack under
test runs its waits near zero (retries, queue batches, the usage flush),
and no test at either stack layer waits on the clock: a lint refuses a
sleep there, and an integration test that takes over three seconds fails
([test conventions](test/AGENTS.md)). The end-to-end tests treat
Durablehooks as a black box: they start `alchemy dev` as a process, send
webhooks over HTTP, run `dh` as a command, and use the dashboard in a
browser. The first browser run downloads Chromium. With `bun run e2e:up`
running in another terminal, a run attaches to its instances. Otherwise
it starts its own.
How to run and extend them is in [e2e/README.md](e2e/README.md).

[CI](.github/workflows/ci.yml) runs Checks alongside test selection.
Only PRs confined to internal Markdown can skip stacks. The merge queue
always runs every layer. Integration runs on two runners, the local and
hosted journeys on one each, and the harness on its own. Failed jobs
upload logs. The required **CI** job checks the plan and its results.

Checks includes [zizmor](https://docs.zizmor.sh) and blocks high and
critical dependency findings on PRs and merge groups. CodeQL and OpenSSF
Scorecard remain advisory. Review new high and critical CodeQL findings
before merging. See [verification](docs/verification.md) for timings,
cache ownership and the limits of dependency review.

`bun install` also puts the Effect and Alchemy sources into `repos/`, each
at the tag of the version pinned in the workspace catalog, as reference for
coding agents (see [AGENTS.md](AGENTS.md)). A tag is cloned once per machine
into `~/.cache/durablehooks/repos/` (or under `$XDG_CACHE_HOME`) and copied
into each checkout, so a new worktree does not fetch it again. The folder is
gitignored, skipped in CI, and only warns when offline. Run
`bun run repos:sync` after changing either version.

## Run it locally

```bash
bun run dev
```

This starts the whole stack on your machine, in local simulators. No
Cloudflare account is needed.

| What      | Where                     |
| --------- | ------------------------- |
| Ingest    | http://localhost:4400     |
| API       | http://localhost:4401     |
| Site      | http://localhost:4402     |
| Dashboard | http://localhost:4402/app |
| Admin     | http://localhost:4403     |

The admin Worker is the control plane, for whoever runs the hosted
service: its app at every address, and its API under `/v1`. `bun run dev`
runs with sign-in off, so it has no operators and refuses every request.
To use it, start a stack of your own with sign-in on and an operator (on
other ports and a stage of its own if `bun run dev` is up), make the
operator's account, and sign in at the admin address:

```bash
DURABLEHOOKS_AUTH=true DURABLEHOOKS_OPERATORS=operator@example.test \
DURABLEHOOKS_DESTINATIONS=any \
DURABLEHOOKS_DEV_INGEST_PORT=4600 DURABLEHOOKS_DEV_API_PORT=4601 \
DURABLEHOOKS_DEV_WEB_PORT=4602 DURABLEHOOKS_DEV_ADMIN_PORT=4603 \
bun alchemy dev --stage dev_operator
```

Deployed, the operators' list is a secret in the account's Secrets Store
(see "Deploying"). Locally the stack makes that secret itself, in
Alchemy's simulator, from `DURABLEHOOKS_OPERATORS`, and the Workers read
it the way a deployed stack does. An operator's address may always sign
up, so it needs no sign-up allowlist.

Its script and stylesheet are built into `apps/web/dist-admin`, apart from
the site's and the dashboard's, when the stack starts; `bun run build`
builds both again.

The site, the dashboard and the control plane's app are one package,
`apps/web`. Its stylesheet and the two apps' scripts are built each time
the stack starts. While you work
on the dashboard, build them again as the source changes, in another
terminal, and reload the page without the cache (the local server goes on
answering "not modified" for a file it has already served):

```bash
bun run --filter @durablehooks/web dev
```

The site's pages are rendered by the Worker itself, so a change to one
shows after the stack is restarted.

`bun lint` also checks the design: every class is written through
`cn(...)`, and may only name a colour, size or shadow the theme has. See
[Design](apps/web/AGENTS.md#design).

Wait for it to print `Done`, then, in a second terminal, start something to
deliver to:

```bash
bun e2e/acme.ts              # prints what it is sent; listens on 3000
```

Acme records every request a receiver (`/hooks/<name>`) is sent, answers
200 unless scripted otherwise, and can send webhooks itself. It prints a
`curl` cheat sheet when it starts.

In a third, apply the routing in `durablehooks.config.ts` and watch the
environment; in a fourth, send it webhooks:

```bash
bun dh use local             # once: plain commands go to the local stack
bun dh apply
bun dh routing               # prints the URL each source is sent to
bun dh tail                  # until Ctrl-C: --> each request, <-- each outcome

bun dh send stripe           # a small JSON test event, to /in/local/stripe
bun dh send stripe -d '{"type":"payment_intent.succeeded"}' -H 'x-tag: one'
bun dh send stripe -d @payload.json    # or -d - for standard input

bun dh deliveries list
bun dh deliveries get <delivery-id>
bun dh requests list
bun dh requests get <request-id>
```

`bun dh` runs the CLI from source, from the workspace root. Told nothing,
`dh` goes to the hosted service (`https://api.durablehooks.com`), as it
does for anyone who installed it from npm; `bun dh use local` sends plain
commands to the local stack and the local environment,
`env_00000000000000000000000000`, whose ingest address is `/in/local`,
until you choose again, and `--local` does for one command. After
`bun dh login`, plain commands go to the hosted environment it selected. `--api-url` and `-e` (or
`DURABLEHOOKS_API_URL` and `DURABLEHOOKS_ENVIRONMENT`) name another API and
another environment, and `--json` prints the API's own encoding (`dh send
--json` prints ingest's answer, and `dh tail --json` one event per line).
`dh send` posts to ingest where the API it talks to says ingest is served,
local or hosted: there is no address to give.

`bun run dev` runs the stack with sign-in off (`DURABLEHOOKS_AUTH=false`),
delivers to any address, `localhost` included
(`DURABLEHOOKS_DESTINATIONS=any`, which a deployed stage refuses: there
routing may name only public addresses, and an app on your machine is
reached with `dh listen`), and builds the dashboard with Effect UI's devtools: a button in the corner
of `/app` opens an inspector of what each part of the page holds and what
each message changed, and Pick finds the part behind an element. For an
agent to read the same, run their MCP server in another terminal and leave
it running across restarts of the stack:

```bash
bun run devtools            # http://127.0.0.1:4774, and /mcp for agents
bun run devtools:dispatch   # the same, and agents may also act on a screen
```

`.mcp.json` names it `effect-ui`. With `dispatch`, an agent can send a
screen the messages a click or a form would, and they run for real against
the stack the page is on. [The web guide](apps/web/AGENTS.md#the-devtools) covers agent access. The page works without it, and keeps
trying to connect until it is up. Nothing of the devtools is deployed:
`alchemy deploy` refuses `DURABLEHOOKS_DEVTOOLS`, and every other way of
starting the stack leaves it off.

To run it locally the way it is deployed, start it yourself:

```bash
DURABLEHOOKS_SIGNUP_ALLOWLIST=you@example.com bun alchemy dev
bun dh login --api-url http://localhost:4401
```

`dh login` opens the sign-in page in your browser, where you create the
account the first time and approve the code the terminal shows. Like a
deployed stage it sends only to public addresses, so routing to Acme on
`localhost` is refused; add `DURABLEHOOKS_DESTINATIONS=any` to deliver
there.

The allowlist is addresses separated by commas, compared without case. An
entry that is not an address is an error where the API Worker reads the
list, rather than being skipped. It is optional, and the hosted service
does not set it: an operator's address may always sign up, and operators
let others in from the control plane. It is deployment configuration:
never write a real address into a file that is committed.

Any well-formed environment identifier works: an environment's database is
created the first time it is used. Local data is kept in `.alchemy/` and
survives a restart. Delete that folder to start empty.

A webhook posted to a source with no connection is stored and sent nowhere.
To see a failed delivery, script the receiver to fail:

```bash
curl -X PUT http://localhost:3000/receivers/app/behavior -d '{"status":500}'
```

It is retried after 30 seconds, then at longer waits, for about a day.
`DURABLEHOOKS_RETRY_SECONDS` replaces the waits for a stack, as seconds
separated by commas: `DURABLEHOOKS_RETRY_SECONDS=2,5 bun run dev` tries
three times in seven seconds, and an empty value turns retries off. A local
stack may give fractions of a second; the integration and end-to-end tests
run on `0.02,0.02`, with every other wait near zero too (docs/pitfalls.md, "A
stack under test runs every wait near zero").

`DURABLEHOOKS_RETENTION_DAYS` keeps each environment's requests for so
many whole days, at least 1, and deletes them after, whole (the
deliveries, attempts and change log rows with them); a held one is kept
7 days at most, and one with a delivery still pending (a retry waiting,
a paused environment) stays until that delivery settles, so the days are
not a deadline. Unset, the default here and on `prod` today, nothing is
deleted. A value that is not a whole number of days stops the stack from
starting. The integration tests' open lane sets 30
(`test/integration/Lanes.ts`), and what it prunes is tested on the object
in Bun (`apps/environment/test/Retention.test.ts`).

`DURABLEHOOKS_DEV_INGEST_PORT`, `DURABLEHOOKS_DEV_API_PORT`,
`DURABLEHOOKS_DEV_WEB_PORT` and `DURABLEHOOKS_DEV_ADMIN_PORT` change the
ports. The integration and end-to-end tests pick free ports of their own,
and the end-to-end tests stages of their own too, so both can run while
`bun run dev` is up.

A destination with `via: "listen"` is sent by `dh listen`, not the
dispatcher, even on the local stack. Leave `via` off locally, where the
dispatcher already reaches `localhost`; to try the relay, add it and run
`dh listen --local` beside the stack:

```bash
bun dh listen --local        # stderr says where it listens; stdout a line per delivery
bun dh listener              # who is listening, and whether they are online
```

To try signature verification, say in `durablehooks.config.ts` how a
source verifies (`sources: { stripe: { verify: "stripe" } }`), apply it,
give the source a secret, and send a test event the stack signs with it:

```bash
bun dh secrets set stripe    # asked for without echo; any whsec_... will do locally
bun dh trigger stripe payment_intent.succeeded
bun dh trigger stripe invoice.paid --fault tampered   # held, and why
```

The local stack encrypts secrets under a fixed development key unless
`DURABLEHOOKS_SECRETS_KEY` is set (see "Deploying"), so they survive a
restart. `docs/signatures.md` is the design.

To run a second stack beside one that is already up, give it its own stage
as well as its own ports, or the two will share state:

```bash
DURABLEHOOKS_DESTINATIONS=any \
  DURABLEHOOKS_DEV_INGEST_PORT=4600 DURABLEHOOKS_DEV_API_PORT=4601 \
  DURABLEHOOKS_DEV_WEB_PORT=4602 DURABLEHOOKS_DEV_ADMIN_PORT=4603 \
  bun alchemy dev --stage dev_second
```

## Deploying

A merge to `main` deploys the `prod` stage to Cloudflare, from
`.github/workflows/deploy.yml`, once its tree has passed CI. When the pull
request was up to date with `main`, its own run tested that tree and the
deploy starts at once; otherwise the deploy runs CI first. Running the
Deploy workflow by hand on `main` deploys it again. Pull requests deploy
nothing: they are tested in local simulators only.

`prod` keeps Alchemy's state, and the secret that signs sessions, in
Cloudflare's state store: a Worker in the account, shared by every stage
that uses it. Every other stage keeps its state in `.alchemy/`. The stage
name decides which, so a deploy of `prod` from a laptop reads the same
state as CI:

```bash
bun alchemy deploy --stage prod --profile durablehooks
```

`prod` is deployed with `DURABLEHOOKS_DOMAIN=durablehooks.com`, written in
`deploy.yml`, so it is served at `https://durablehooks.com` (the site and
dashboard), `https://api.durablehooks.com` (the API, and what
`dh login --api-url` takes), `https://in.durablehooks.com` (ingest) and
`https://admin.durablehooks.com` (the control plane). The domain is fixed
for good: every passkey is bound to it. Its Workers are named `www`, `api`,
`in` and `admin`, so their `workers.dev` addresses
(`https://www.durablehooks.workers.dev` and the rest) still answer. Each
Worker takes its short name from the stage, so no other stage can take
`prod`'s, and `prod` can never lose them. It sends account mail from
`noreply@mail.durablehooks.com`, also written in `deploy.yml`, on the
sending subdomain the bootstrap stack makes.

Who may sign in to the control plane is a secret, `DURABLEHOOKS_OPERATORS`,
in the account's Secrets Store: addresses separated by commas, compared
without regard to case, each the address of an ordinary account. The
deploy does not set it and CI does not hold it: the bootstrap stack does
(below). The admin and API Workers read it while they run and keep what
they read for 30 seconds. A deploy to an account without the secret stops
and says to run the bootstrap. An operator's address may always sign up,
so the first operator makes their account on the site like anyone else;
after that, operators let others sign up from the control plane, also
without a deploy. `DURABLEHOOKS_SIGNUP_ALLOWLIST` is optional and the
hosted service does not set it.

To change the operators, run the bootstrap again with the whole new list:

```bash
DURABLEHOOKS_OPERATORS=you@example.com,them@example.com bun run bootstrap
```

The Workers see the change within 30 seconds, with no deploy of `prod`,
and taking an address off ends that operator's access the same way. The
bootstrap compares the list with the one it last wrote, not with what the
store holds, so an edit made in the Cloudflare dashboard stays until the
bootstrap runs with a different list: change the list only this way.

An environment's secrets (a provider's secret set for a source, and the
signing secret of each destination) are kept in its own database,
encrypted with a key derived from the secrets key in the same Secrets
Store, which has versions, one secret each (`DURABLEHOOKS_SECRETS_KEY` for
version 1, `DURABLEHOOKS_SECRETS_KEY_<n>` after), listed in the keyring
(`adapters/secrets-store/src/SecretsKeyring.ts`). The bootstrap stack
makes each, once: 32 random bytes it generates the first time it sees the
version and keeps in its state. No later run changes it, and its only
other copy is the offline one `bun run bootstrap:key` prints. Only the
environment Worker binds them. A deploy to an account without one stops
and says to run the bootstrap. Losing a key, or replacing it, makes every
secret stored under it unreadable, unless it is restored from the offline
copy; it is rotated, and restored, as docs/signatures.md says ("The
secrets key's life"). Locally the stack makes each in the simulator, as it
makes the operators' list, with a development key per version unless the
variable of its name is set (64 hexadecimal characters, such as
`openssl rand -hex 32` prints).

The deploy needs no Worker's address: the stack gives each Worker the
addresses of the others that Alchemy reports, `workers.dev` ones without a
domain and the domain's with `DURABLEHOOKS_DOMAIN`.

Before a partial rollout or rollback, check [both usage ledger
writers](docs/usage.md#verified-counter-rollout-and-rollback). Keep the
Meter and Admin Workers compatible with verified counters. Defer environment
deletions and purge retries while either writer is incompatible.

### Opening sign-up

`prod`'s sign-up is open to anyone. Closed, only an operator, an address
an operator let in from the control plane, and an address a workspace
invited may make an account. It is open only with `DURABLEHOOKS_SIGNUP_OPEN=true`,
which the Deploy step of `deploy.yml` reads as
`vars.DURABLEHOOKS_SIGNUP_OPEN` and passes as `false` when no variable of
that name reaches it. It is read when the stack is built, so opening or
closing it takes a deploy.

Set it in one place only: the `production` environment's variable.
GitHub fills `vars` from the organization, the repository and the
environment, and when more than one has the name the environment's wins
(docs.github.com, "Configuration variable precedence"). So a repository
or organization variable of this name would open `prod` whenever the
environment has none. Neither should ever have one. Check all three before
opening or closing, and expect at most the environment's:

```bash
gh variable list --env production --repo durablehooks/durablehooks
gh variable list --repo durablehooks/durablehooks
gh api repos/durablehooks/durablehooks/actions/organization-variables --jq '.variables[].name'
```

To open it, plan the rollback first (below), then:

```bash
gh variable set DURABLEHOOKS_SIGNUP_OPEN --env production --body true --repo durablehooks/durablehooks
gh workflow run deploy.yml --ref main --repo durablehooks/durablehooks
```

To close it, set the environment's variable to `false` and deploy again.
Do not delete it: an explicit `false` in the environment outranks any
repository or organization variable, while a deleted one lets either
through.

```bash
gh variable set DURABLEHOOKS_SIGNUP_OPEN --env production --body false --repo durablehooks/durablehooks
gh workflow run deploy.yml --ref main --repo durablehooks/durablehooks
```

The site's header, the Sign-up screen and the Deploy step's log (which
prints the step's environment) say what the deploy was built with, not
whether the API admits an address. Check admission itself, with a mailbox
the team controls that is not an operator's, not on the control plane's
list and not invited:

- Open: sign up with it at `https://durablehooks.com/app/sign-up`. It
  must be mailed a code. Disable the account it makes afterwards.
- Closed, after the rollback: sign up with another such mailbox (the
  first already has an account). It must be refused with `Sign-up is
closed.` and be mailed nothing. If it is not refused, check the three
  lists above again before anything else.

Only `true` and `false` are read: anything else stops
the deploy, and so does `true` on a stack that sends no mail, since the
code mailed to an address is the only proof it belongs to whoever signed
up with it. `deploy.yml` always names the sender. Check that
`mail.durablehooks.com` sends (the bootstrap's output says whether it is
enabled) before opening sign-up.

Open, the site's header offers Sign up instead of Get started, the
control plane's Sign-up screen says `Open to anyone`, and each new
account is announced `through open sign-up`. Nothing else changes: no one
becomes an operator, a disabled account stays out, and a new account makes
its own first workspace, as any account with none does. Keep in mind what
does not hold anyone back:

- Sign-up is limited per client address only, to 3 a minute, and an
  address is mailed at most one code a minute and five an hour. There is
  no limit on sign-ups or mail across the service.
- Anyone may sign up with any address, which mails that address a code.
  The account has no session until the code is entered, and nothing
  removes one whose address is never confirmed.
- With billing on, as `prod` is, a new workspace is on Free and its
  webhooks are refused past the plan's allowance. With billing off it has
  no plan, and nothing it receives or delivers is refused for one.
- Each sign-up is a Slack post from the notifier, the same path and app
  token as Worker errors, alerts and deploys. A burst of sign-ups can
  make Slack answer 429, and then every waiting post, error reports
  included, waits at least as long as Slack asks (docs/notices.md,
  "Retrying"). Watch the Alerts channel while sign-up is open, and close
  it if posts fall behind.

Closing sign-up again leaves every account made while it was open. An
operator disables one from its page in the control plane's People.

Accounts whose address was never confirmed stay too, and are held back
only by mail: without `DURABLEHOOKS_MAIL_FROM` the API stops requiring a
confirmed address, so any of them could sign in with its password,
including one made with someone else's address. Before `prod` ever stops
sending mail, close sign-up, find every account in the control database's
`user` table with `emailVerified` 0, and disable each in People (or
confirm it is one an operator knows).

### The canary

Acme (`acme/`) is a customer of the hosted service that knows what it
sent: each minute it sends webhooks to an environment of its own, receives
the deliveries, and checks every event against what it expected and what
the API says. It is a stack of its own, deployed into a different
Cloudflare account by `.github/workflows/acme.yml` when `acme/` changes,
so it reaches the service only as a customer can. `acme/README.md` says
how to run it against a local stack and how to set it up, once.

The control plane's Canary screen shows its report. The admin Worker reads it
from where Acme is deployed, with two settings of the `production`
environment, passed by the deploy:

- `DURABLEHOOKS_CANARY_URL`, a variable: the canary's origin, `https`.
- `DURABLEHOOKS_CANARY_TOKEN`, a secret: the token Acme was deployed with
  (its `ACME_REPORT_TOKEN`).

Neither is set by hand. Acme has a bootstrap of its own,
`bootstrap/acme.run.ts`, run with `bun run bootstrap:acme` and the profile
of Acme's account, never the `durablehooks` one. It makes the token Acme's
CI deploys with, the report token, the `acme` environment and everything in
it, and these two settings, together (`acme/README.md`, "Setting up
production, once"). It is told `ACME_API_URL`, `ACME_ENVIRONMENT_ID`,
`ACME_API_KEY` and `ACME_URL`, and, optionally, `ACME_SLACK_WEBHOOK_URL`:
the Slack channel Acme tells what it finds wrong with the service, and
each of its deploys' outcomes (docs/notices.md, "Acme's own"). Given, it
is set on `acme`; left out, it is removed, so give it on every run that
should keep Acme's Slack on.

Both or neither: one alone stops the deploy, and with neither the screen says
the deployment has no canary. Changing either needs a deploy of `prod`,
unlike the operators' list. Neither touches the service's own bootstrap
stack or CI's token. Under `bun run dev` the same two variables work. Plain `http` is
accepted only to `localhost` or `127.0.0.1`, deployed or not: the token is
sent with every request.

### Slack

The notifier Worker posts notices to Slack, as a Slack app: who signed
up, each new workspace (docs/notices.md has every kind), and one message
per deploy of `prod`: deploying, then edited to deployed, failed or not
run, with the commit, who pushed it, and a link to the run. CI tells the
notifier about the deploy through the notices queue; it holds no Slack
token and names no channel.

One setting, a secret of the `production` environment, passed by the
deploy: `DURABLEHOOKS_SLACK_BOT_TOKEN`, the app's Bot User OAuth Token,
`xoxb-...`. It is not set by hand: the bootstrap stack sets it, from the
shell (below). It must be a bot token (`xoxb-`); the bootstrap and the
deploy both stop on anything else. No token is no Slack: the notifier logs
what it would have posted. Changing it needs a deploy of `prod`. Under
`bun run dev` the same variable works.

Which channels notices go to is not a setting: an operator chooses them in
the control plane, under Settings, from the channels the app can see, and
changes them there, with no bootstrap and no deploy. Until they are
chosen, nothing is posted.

To make the app: in Slack, open api.slack.com/apps, Create New App, From
a manifest, and paste [docs/slack-app.yaml](docs/slack-app.yaml), which
asks for three scopes: `chat:write` to post, and `channels:read` and
`groups:read` so the control plane can list the channels. Install it to
the workspace, copy its Bot User OAuth Token, `/invite @Durablehooks` in
each channel it should post to, run the bootstrap with the token, deploy,
and choose the channels (docs/notices.md, "Making the app"). An app made
before it had the read scopes must be reinstalled from the manifest. The
token is the app's credential: keep it in the shell you run the bootstrap
from, and nowhere else.

### The bootstrap stack

What `prod` is deployed into, and cannot make for itself, is a stack of
its own, `bootstrap/bootstrap.run.ts`, run by hand from a laptop, never by
CI. It manages the operators' list, the keys used to encrypt environment
secrets and CI's Cloudflare API token (`durablehooks-ci-deploy`). It also
manages GitHub's `production` environment, from which only `main` may deploy,
including `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. The Slack
token and Polar setup are optional.

The stack sets up `mail.durablehooks.com` for Cloudflare Email Sending.
Cloudflare creates the sending records with message previews off because
account mail carries sign-in codes. The `durablehooks.com` zone itself is not the bootstrap's:
it must be in the account first, and the run stops, before anything is
planned, if it is not. The run's output says whether the subdomain is
enabled: mail sends once its records have validated. Its state
is in Cloudflare's state store, beside `prod`'s, so any laptop signed in
to the account can run it.

`bun run bootstrap` deploys it, and `bun run bootstrap:plan` shows what it
would change; both name the `durablehooks` profile themselves, as the
default one is someone's own account, and the stage, `prod`, the only one
it has. Both need the operators in the shell, as `DURABLEHOOKS_OPERATORS`:
it is read from there and from no file. Unset, empty, or with an entry
that is not an address, the run stops before anything is planned, so a
run can never empty the list. The Slack app's token is optional, read
from the shell the same way, as `DURABLEHOOKS_SLACK_BOT_TOKEN`: given, it
is set on `production` as a secret; left out, it is removed from it, so
give it on every run that should keep Slack on. The run's output says
whether Slack is set. Alchemy prefers `CLOUDFLARE_API_TOKEN` and
`GITHUB_TOKEN` in the shell to the profile, so leave them unset unless
they are meant.

For [connection OAuth apps](docs/provider-connections.md#provision-the-hosted-clients),
the separate `bootstrap:connections` stack registers Polar production and
sandbox clients and can import a GitHub OAuth App. This runs independently
of the billing setup below.

For [Polar setup](docs/billing.md#set-up-polar), supply both
`DURABLEHOOKS_POLAR_SETUP_TOKEN` and `DURABLEHOOKS_POLAR_ACCESS_TOKEN`
in the shell alongside the usual inputs. The plan only reads Polar. Apply
creates missing resources and writes the deployment settings. Omit both
tokens on later runs to keep billing untouched. Activation is separate.

CI's token can do exactly what a deploy of `prod` does: on the one
account, Workers Scripts, D1, Queues and Secrets Store, each Write; and on
the one zone, `durablehooks.com`, Zone Read and Workers Routes Write, for
the Workers' custom domains, and Dynamic URL Redirects Write, for the
redirect from `www.` to the domain. The `send_email` binding needs nothing more:
it is a setting of the Worker's script. The lists, and why each group is
there, are in `bootstrap/src/CiDeployToken.ts`. A change to the stack
that needs a new kind of Cloudflare resource or binding (an R2 bucket, a
KV namespace, a DNS record) adds its
permission there, in the same pull request, and the bootstrap is run
before the pull request merges: the token is changed in place, its value
stays the same, and the deploy after the merge has what it needs. CI
cannot use the OAuth sign-in a laptop does: there is no browser, and with
`CI` set Alchemy reads `CLOUDFLARE_API_TOKEN` instead.

The three Polar settings in GitHub are retained when omitted. The Slack
token and a key on a `retiring` line of the keyring may be deleted.
The bootstrap protects every other resource. A plan that would delete or
replace one, including `alchemy destroy`, stops before anything is applied.
The secrets key is also never adopted, even with `--adopt`: a run that
finds a `DURABLEHOOKS_SECRETS_KEY` it did not make (its state lost, or the
key made by hand) stops rather than write a new key over it. Its only
other copy is the bootstrap's state, since Cloudflare never shows a secret
back, so that state is not to be deleted.

### Setting it up, once

1. Provision the state store, signed in to the account with Alchemy. A
   deploy in CI refuses to create it. Name the backend: the command has no
   stage, and without one the stack's choice is local state. It also makes
   the account's Secrets Store, if it has none:

   ```bash
   bun alchemy state bootstrap --backend cloudflare --profile durablehooks
   ```

2. Let the `durablehooks` profile do what the bootstrap does. For
   Cloudflare, sign in again with OAuth, choose All Scopes, and on
   Cloudflare's consent page turn on Account API Token Provisioning, under
   Sensitive scopes, which is off by default; whoever signs in must be
   allowed to make the account's API tokens. For GitHub, add it to the
   profile and choose GitHub CLI, which uses `gh auth token` (run
   `gh auth login` first), as someone who administers the repository:

   ```bash
   bun alchemy profile edit --profile durablehooks --reconfigure Cloudflare
   bun alchemy profile edit --profile durablehooks --add GitHub --config bootstrap/bootstrap.run.ts
   ```

3. Run the bootstrap, with the operators' addresses, and the Slack
   app's token if notices should be posted (see "Slack" above):

   ```bash
   DURABLEHOOKS_SLACK_BOT_TOKEN=xoxb-... \
   DURABLEHOOKS_OPERATORS=you@example.com,them@example.com bun run bootstrap
   ```

   Then sign up on the site with an operator's address: it needs no
   allowlist. The first run also makes the secrets key, a key for each
   line of the keyring, which needs nothing given: a later run keeps it.
   Then take its offline copy, and keep each version's key and
   fingerprint in a password manager, away from the account: with them a
   lost state or a lost secret can be given its key back
   (docs/signatures.md, "The secrets key's life"):

   ```bash
   bun run bootstrap:key
   ```

   Take it again whenever a run of the bootstrap adds a line to the
   keyring. Once the stack is deployed with that line, check the copy
   against the key the service runs with: the control plane's **Secrets
   key** screen shows each version's fingerprint under **Keys in use**,
   never the key, and the same fingerprint is the same key. A rotation
   re-encrypts every environment's secrets from the same screen before an
   older version is retired (docs/signatures.md, "The secrets key's
   life").

   An account bootstrapped before the secrets key existed needs only the
   same command, run again with the list as it is, before the change
   that binds the key is deployed: that run makes the key and changes
   nothing else.

   An account and a repository set up by hand, before the bootstrap
   existed, need nothing more for its first run. It takes the
   `DURABLEHOOKS_OPERATORS` secret over, writing the list it was given;
   it writes the `production` environment's settings and secrets over
   theirs, as GitHub creates and replaces them alike; and it makes a new
   token, as Cloudflare never shows an existing token's value again. Once
   it has run, revoke the old token in the Cloudflare dashboard (Manage
   Account, Account API Tokens), and delete the two environment secrets
   the deploy no longer reads, which the bootstrap does not own:

   ```bash
   gh secret delete DURABLEHOOKS_OPERATORS --env production --repo durablehooks/durablehooks
   gh secret delete DURABLEHOOKS_SIGNUP_ALLOWLIST --env production --repo durablehooks/durablehooks
   ```

4. Require the `CI` check on `main`.

No Worker's address is set by hand: the stack gives each Worker the ones it
needs, from what Alchemy reports, its own included.

## Releases

Only `dh` goes to npm. For a change someone installing it should hear
about, run `bun changeset`, pick `durablehooks` and a patch, and write what
changed for them. Commit the file in `.changeset/` with the change. The
workspace package stays private. We ship the bundle in `apps/cli/dist-npm/`
and stay at `0.0.x` while we promise no compatibility.

1. A push to `main` with changesets opens or updates **chore: version
   packages**. It bumps `apps/cli/package.json`, updates `bun.lock` and
   writes `apps/cli/CHANGELOG.md`. A workflow opened the pull request,
   so Release dh starts CI on its branch and CI reports the result on
   the commit. Put it through the merge queue as usual.
2. With no changesets left, Release dh tests the package on Node 22.18.
   Unless the repository variable `NPM_PUBLISH` is `true`, it builds and
   shows a dry run. Otherwise it skips a version already on npm or with a
   GitHub release, stages a new one under the npm tag `next` and marks it
   with a GitHub release and tag `dh-v<version>`. The workflow cannot
   publish.
3. From the repository root, signed in to npm, run `bun stage`. Pick the
   version, check who staged it and press Enter twice. npm asks for
   two-factor authentication. Only after approval can anyone install it.
   Approving moves only `next`.
4. `bun stage` then asks Release dh to promote the version. It waits for
   npm to list it, installs it from npm, runs it, and points `latest` at
   it. `latest` is always the newest `0.0.x` on npm that is not deprecated,
   whatever order versions were approved in. A schedule applies the same
   rule, so approving on npmjs.com works too, only later. GitHub stops
   schedules after 60 days without activity in the repository. Nobody moves
   `latest` by hand: the next run would put it back.

To take back a published version, deprecate it with
`npm deprecate durablehooks@<version> "<why>"` and run
`gh workflow run release-dh.yml --ref main -f promote=<version>`. `latest`
goes back to the newest version that is left. The run prints the version it
chose. If a promotion fails, re-run all its jobs, not only the failed one.

To stop staging and promoting, run `gh variable delete NPM_PUBLISH`. To reject a version,
stop staging first, find its ID with `npm stage list durablehooks`, run
`npm stage reject <stage-id>` and delete the GitHub release and its tag.
Put the fix on `main` before turning staging back on. If staging succeeded
but creating the release failed, check the staged version and create the
missing release at the run's commit before trying again.

### Before the first release

Use Node 22.14 or later with npm 11.15 or later for
[staging](https://docs.npmjs.com/staged-publishing) and
[trust](https://docs.npmjs.com/cli/commands/npm-trust).

1. In the repository's Actions settings, enable **Allow GitHub Actions
   to create and approve pull requests**. The organisation must allow
   it first. In the `npm` environment keep
   `main` and remove the `dh-v*` tag rule. The job runs on `main` even
   when it creates a tag. Once the old workflow is retired, delete its
   secret if present (`gh secret delete NPM_TOKEN --env npm`).
2. npm needs an existing package before it can trust a workflow. Sign
   in on your machine and stage a small package from an empty directory.
   npm publishes its own placeholder, `0.0.0-stage`, as soon as you
   stage a new name. That version is reserved. Leave the empty `0.0.0`
   staged until the real CLI is public. Rejecting the only staged
   version before the first publish removes the placeholder and
   unpublishes the package.

   ```bash
   npm login
   (
     cd "$(mktemp -d)" || exit 1
     printf '%s\n' '{"name":"durablehooks","version":"0.0.0","description":"Reserved for the Durablehooks CLI"}' > package.json
     npm stage publish . --access public --tag stage
   )
   npm stage list durablehooks
   ```

3. On npmjs.com, under the package's settings, require two-factor
   authentication and disallow tokens. Add a GitHub Actions
   [trusted publisher](https://docs.npmjs.com/trusted-publishers) for
   `durablehooks/durablehooks`, workflow `release-dh.yml`, environment
   `npm`. Allow staging, and turn on **Allow npm dist-tag**, which the
   promotion needs and npm leaves off. Leave direct publishing off. The
   tag setting is only on npmjs.com. The commands for the rest are

   ```bash
   npm access set mfa=publish durablehooks
   npm trust github durablehooks --repo durablehooks/durablehooks --file release-dh.yml --env npm --allow-stage-publish
   ```

4. From the checkout run `gh variable set NPM_PUBLISH --body true`.
   With no pending changesets, run `gh workflow run release-dh.yml --ref main -f stage=true`
   and approve only the CLI version with `bun stage`. Do this within
   [48 hours](https://github.blog/changelog/2026-10-02-unvalidated-npm-trusted-publishing-configurations-now-expire/)
   or an unused trust configuration expires. Without `-f stage=true`
   a manual run always shows a dry run.
5. Once `npm view durablehooks@latest version` shows the CLI version,
   find the ID of `0.0.0` with `npm stage list durablehooks` and reject
   only that empty version with `npm stage reject <stage-id>`.

## Layout

Start with [the product direction](docs/product.md) for who we build for
and how to assess a change. The [project definition](docs/definition.md)
records product decisions. The [architecture map](docs/architecture.md)
covers where things go and the dependency rules.

Workspace packages are consumed as source: a package's `exports` point at
its `.ts` files and nothing is built. Relative imports carry the `.ts`
extension.

Dependency versions are pinned in the workspace catalog in the root
`package.json`. `bunfig.toml` refuses a version published less than three
days ago.

## Changing the database

Edit `adapters/sqlite/src/schema.ts`, then generate a migration and commit
both:

```bash
cd adapters/sqlite
bun run generate
```

Restart `bun run dev` afterwards. Never edit a migration that has been
applied anywhere.
