# Acme, the canary

Acme is a customer of the hosted Durablehooks service that knows what it
sent, so it can say whether the service did right by every event. It is a
stack of its own (`acme.run.ts`), deployed into a **different Cloudflare
account** from the service's, so it reaches the service only over the public
internet, as any customer does. Of this repository it imports only the
canary's contract (`packages/api/src/Canary.ts`).

Every minute a cron tick:

1. makes sure its environment's routing is what its scenarios need, through
   the public API, and replaces it if not;
2. **sends** the events due that minute to the environment's ingest
   address, signed as Stripe and GitHub sign;
3. **checks** every open event that is due: what was expected (stored with
   the event when it was sent), what arrived at its receivers
   (`POST /hooks/<receiver>`, which answer as the event's scenario says),
   and what the service's API says. An event is `open` until all of it has
   been seen or its deadline passes, then `right` or `wrong`. `wrong` is for
   good; an attempt that arrives for a `right` event opens it again, so an
   attempt the service should not have made is judged too. A tick that
   could not send still checks;
4. prunes: events that came out right after 7 days, wrong ones after 90;
5. **tells Slack** what changed, when `ACME_SLACK_WEBHOOK_URL` is set
   ("Slack", below).

It serves the report the control plane shows, behind a bearer token:
`GET /report`, `GET /events`, `GET /events/:eventId`, and `POST /tick`, which
runs a tick now and says what it did (a 503, with what it did, if it could
not send).

Two ticks may run at once (the cron and `POST /tick`): an event is sent
only by the tick whose write to the ledger kept it, and replayed only by
the check whose write claimed the replay. A replay that may have reached
the service and whose outcome Acme does not know (no answer, a status that
is neither a 2xx nor a 4xx, or the tick stopped) is never asked for again: judged on its attempt if one
arrives, not judged if none does. Ingest does not deduplicate, so Acme
never submits an event a second time: an event whose answer from ingest
Acme did not record is judged on its attempts if any arrived, and otherwise
kept open to its deadline and then deleted, never blamed on the service.
One ingest gave no answer to at all is judged on its attempts too, but is
wrong if none arrived by the time the first must have: that is an outage.
Only an event a tick kept and certainly never began to submit is deleted at
once, for a later tick to send as new.

The scenarios are in `src/scenarios/`, one file each; adding coverage is
adding a file and listing it in `Scenarios.ts`. At volume 1 Acme sends about
12,000 events a day, and a tick makes at most 40 fetches to the service.

## Settings

| Setting                  | What it is                                                                                                                         |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `ACME_API_URL`           | The service's API, such as `https://api.durablehooks.workers.dev`. `https` with a key, but to `localhost`.                         |
| `ACME_ENVIRONMENT_ID`    | The environment Acme sends to, `env_...`.                                                                                          |
| `ACME_API_KEY`           | A key of that environment (a secret). Leave it unset for a local stack with sign-in off.                                           |
| `ACME_REPORT_TOKEN`      | The token the report and `POST /tick` are read with (a secret).                                                                    |
| `ACME_RETRY_SECONDS`     | The service's retry waits, `30,120,...`. Unset: the documented schedule.                                                           |
| `ACME_VOLUME`            | How many times the scenarios' rates to send. Unset: 1.                                                                             |
| `ACME_STEADY_SAMPLE`     | One `steady` event in this many is read back from the API. Unset: 10.                                                              |
| `ACME_FETCH_BUDGET`      | The most fetches to the service one tick makes, at least 8. Unset: 40, under the free plan's 50.                                   |
| `ACME_SLACK_WEBHOOK_URL` | A Slack channel's incoming webhook (a secret), `https://hooks.slack.com/...`, or `http` to `localhost`. Unset: Acme posts nothing. |

The secret Acme signs its webhooks with is not a setting: the stack makes a
random one and keeps it in its state.

## Slack

Acme tells a Slack channel when what it finds changes. It, and not the
service's own notifier (docs/notices.md), says the service is doing wrong:
it is outside the service, so if the service is down, Acme still can say
so, where the notifier may be down with it. It posts with code of its own
(`src/application/Slack.ts`, `src/adapters/SlackHttp.ts`): it imports
nothing of the service.

What it says, each on a change of state only, at the end of a tick, at
most one post of each a tick:

- **The service out of reach.** A part of the service (ingest, or the API)
  is down for a tick when every call Acme made to it went unanswered or
  was answered 5xx; a refusal (a 4xx) is an answer. After three such ticks
  in a row Acme says so, once, and says it is reachable again, once, at
  the first tick one of its calls is answered. A tick that made no call to
  a part (its routing confirmed already, nothing due to read, its own
  ledger failing) says nothing of it: what Acme failed to do is never the
  service's doing. Only statuses are said, never an error's text.
- **Events wrong.** The events a tick finds wrong, by scenario, with the
  scenario's own sentence (`expects`) and the findings, as the report says
  them, and when. A scenario is in trouble from its first wrong event until
  it recovers, and in that time a wrong event is said only if its finding
  is new to the trouble (numbers aside); the rest are counted, so an
  outage that makes every minute's events wrong is one post, not one a
  minute.
- **A scenario right again.** Once none of its events has come out wrong
  for an hour, and an event of it sent since has come out right: with when
  it went wrong and how many events did.

As Slack is sent them (`*...*` is bold there):

```text
*Acme cannot reach the service*
• ingest: every call failed, 3 ticks in a row since 2026-12-01 12:02 UTC (last: no answer ×6)

*Acme: 18 events came out wrong*, checked by 2026-12-01 12:01 UTC (sent 2026-12-01 12:00 UTC)
• *steady*, 18 events. It expects: Delivered on its first attempt, within seconds of being sent.
    – Intact (steady): attempt 1: the body changed. (18)
Each is on the control plane's Canary tab.

*Acme: steady is right again*, at 2026-12-01 13:02 UTC
• steady: none of its events has come out wrong since 2026-12-01 12:02 UTC, and at least one event sent since came out right; 24 events came out wrong from 2026-12-01 12:01 UTC

*Acme reaches the service again*
• ingest: at 2026-12-01 12:10 UTC, after 8 minutes (from 2026-12-01 12:02 UTC)
```

What has been told, and what is about to be, is kept in the ledger
(`src/application/Told.ts`, `src/adapters/ToldD1.ts`). One tick tells at a
time: the cron and `POST /tick` can overlap, so a tick first takes a lease
in the ledger, and one that cannot tells nothing (the next tick does).
What a tick heard of the service is kept before that, whether or not it
takes the lease, and the tick that tells folds in every tick's waiting, in
the ticks' order: a tick that could not tell still counts toward the three
in a row. A
tick keeps what it decided to tell, whole, before it posts any of it: the
posts in order, and the changes that go with them (the wrong events told,
how each part of the service and each scenario now stands). Then it posts
what is not yet posted, oldest first, and marks each one posted once Slack
took it. A post Slack cannot take now (no answer within five seconds, a
429, a 5xx) stays where it is, and the next tick posts it first: while a
part's Down is still waiting for Slack, its Back waits behind it. One
Slack refuses for good (a revoked webhook) is logged and settled as if
posted, and not asked again, so what comes after it goes ahead: if Slack
refused a Down and takes the Back, the channel hears the Back alone. A
tick that could not decide what changed (its ledger failing a read) still
posts what earlier ticks decided. A post is made
once, unless Slack took it and its answer was lost (it did not answer
within the five seconds), or the ledger failed to record that it was
posted: then the next tick posts it again. Posts are not fetches to the
service, so they spend nothing of `ACME_FETCH_BUDGET`, but they are
subrequests: at most four a tick, one at a time, so the default budget
leaves room under the free plan's 50. Nothing Acme posts carries its key,
its report token, its signing secret or an address.

Each deploy by `.github/workflows/acme.yml` also posts one line there:
deployed, failed or not run, with the commit, who pushed it and the run.

## Running it against a local stack

Start a Durablehooks stack with sign-in off and fast retries, on ports and a
stage of its own, from the repository's root:

```bash
DURABLEHOOKS_AUTH=false DURABLEHOOKS_RETRY_SECONDS=1,1 \
DURABLEHOOKS_DEV_INGEST_PORT=4700 DURABLEHOOKS_DEV_API_PORT=4701 \
DURABLEHOOKS_DEV_WEB_PORT=4702 DURABLEHOOKS_DEV_ADMIN_PORT=4703 \
  bun alchemy dev --stage dev_canary
```

Then Acme beside it, pointed at that stack's API and its default
environment, on port 4710 (`ACME_DEV_PORT` changes it):

```bash
ACME_API_URL=http://localhost:4701 \
ACME_ENVIRONMENT_ID=env_00000000000000000000000000 \
ACME_REPORT_TOKEN=local-token ACME_RETRY_SECONDS=1,1 \
  bun run acme:dev
```

A local `alchemy dev` may not fire the cron, so tick by hand, once a minute
or so, and read what came of it:

```bash
curl -X POST -H 'authorization: Bearer local-token' http://localhost:4710/tick
curl -H 'authorization: Bearer local-token' http://localhost:4710/report
curl -H 'authorization: Bearer local-token' 'http://localhost:4710/events?scenario=retry'
curl -H 'authorization: Bearer local-token' http://localhost:4710/events/<id>
```

Stop each stack with Ctrl-C. The `exhausted` and `outage` scenarios need the
documented schedule to show anything; under `1,1` they settle in seconds.

## Setting up production, once

Acme's `prod` stage is deployed by `.github/workflows/acme.yml` on every
push to `main` that changes it, into a Cloudflare account that is **not**
the service's (someone's own), so it reaches the service only as a customer
can.

What that deploy needs and cannot make for itself is a stack of its own,
`bootstrap/acme.run.ts`, run by hand from a laptop, as the service's own
bootstrap is (CONTRIBUTING.md, "The bootstrap stack"). It makes the token
CI deploys with, a random report token, the `acme` environment on GitHub
with every secret and variable the workflow reads, and the two settings the
service's deploy reads to show the report in the control plane. Nothing is
set by hand, and no secret is ever shown.

### 1. An environment and a key in the hosted service

Acme is a customer, so it needs what any customer has. Signed in to the
hosted service as yourself:

```bash
dh login --api-url https://api.durablehooks.workers.dev
dh environments create canary
dh use canary
dh environments list --json      # note the canary environment's id, env_...
dh keys create "acme canary"     # prints the key, dh_..., once
```

The key may read and replay the environment's requests and deliveries and
read and apply its routing, which is everything Acme does; it can do nothing
in any other environment.

### 2. An Alchemy profile for Acme's account

The bootstrap runs with the Alchemy profile signed in to Acme's account:
the default one, unless `--profile` names another. Never the `durablehooks`
profile, which is the service's account. The profile needs:

- Cloudflare, signed in with OAuth and All Scopes, and on Cloudflare's
  consent page Account API Token Provisioning turned on (under Sensitive
  scopes, off by default): the bootstrap makes an account token.
- GitHub, through the GitHub CLI (`gh auth login` first), as someone who
  administers the repository.

```bash
bun alchemy profile edit --reconfigure Cloudflare
bun alchemy profile edit --add GitHub --config bootstrap/acme.run.ts
```

### 3. Alchemy's state store in that account

```bash
bun alchemy state bootstrap --backend cloudflare
```

It makes the state store's Worker and its secrets in that account, or
brings an older one up to this Alchemy's version. CI never makes one: a
deploy there that finds none fails. **In an account other projects use,
mind the upgrade:** a store brought up to a newer version refuses an older
Alchemy, so every project that keeps its state there must be on an Alchemy
at least as new before it deploys again.

### 4. The bootstrap

With the environment's id and key from step 1, and the address Acme will be
served at, which is `https://acme.<subdomain>.workers.dev` with the
account's `workers.dev` subdomain (on the account's **Workers & Pages**
page):

```bash
ACME_API_URL=https://api.durablehooks.workers.dev \
ACME_ENVIRONMENT_ID=env_... \
ACME_API_KEY=dh_... \
ACME_URL=https://acme.<subdomain>.workers.dev \
  bun run bootstrap:acme
```

`bun run bootstrap:acme:plan` shows what it would do first. What it is
given is checked before anything is planned. It makes:

- an account token, `acme-ci-deploy`, with exactly what a deploy of Acme
  does (`bootstrap/src/AcmeCiToken.ts`: Workers Scripts, D1 and Secrets
  Store, all Write);
- the report token, at random, kept in the stack's state;
- the `acme` environment, which only `main` may deploy from, with the
  secrets `ACME_CLOUDFLARE_API_TOKEN`, `ACME_CLOUDFLARE_ACCOUNT_ID`,
  `ACME_REPORT_TOKEN` and `ACME_API_KEY` and the variables `ACME_API_URL`
  and `ACME_ENVIRONMENT_ID`;
- on the `production` environment, the variable `DURABLEHOOKS_CANARY_URL`
  and the secret `DURABLEHOOKS_CANARY_TOKEN`, the same report token;
- the secret `ACME_SLACK_WEBHOOK_URL` on `acme`, when it is given one
  (below).

A key is shown once, and Alchemy compares what it is given with what it
last wrote, so a later run needs the same four again; give a new key to
replace the old one.

Slack is optional: give `ACME_SLACK_WEBHOOK_URL` too, a channel's incoming
webhook (`https://hooks.slack.com/services/...`; CONTRIBUTING.md,
"Slack", says how to make one), and it is set on `acme`; leave it out and
it is removed, so give it on every run that should keep Slack on. Anything
but Slack's own address stops the run.

`ACME_RETRY_SECONDS`, `ACME_VOLUME`,
`ACME_STEADY_SAMPLE` and `ACME_FETCH_BUDGET` are not the bootstrap's: set
them as variables of the `acme` environment if the defaults will not do
(`gh variable set ACME_VOLUME --env acme --body 2`).

### 5. Deploy

Run the workflow once by hand (`gh workflow run acme.yml`), or push a change
to `acme/`. It deploys, ticks once, and fails if the report cannot be read.
The service's next deploy binds the two settings, and the control plane's
Canary tab shows the report.

## By hand

`bun run acme:deploy` deploys `prod` from a laptop, with the same settings
in the environment as the workflow sets, into the account of the profile it
is run with.
