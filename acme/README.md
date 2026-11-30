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
4. prunes: events that came out right after 7 days, wrong ones after 90.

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

| Setting               | What it is                                                                                                 |
| --------------------- | ---------------------------------------------------------------------------------------------------------- |
| `ACME_API_URL`        | The service's API, such as `https://api.durablehooks.workers.dev`. `https` with a key, but to `localhost`. |
| `ACME_ENVIRONMENT_ID` | The environment Acme sends to, `env_...`.                                                                  |
| `ACME_API_KEY`        | A key of that environment (a secret). Leave it unset for a local stack with sign-in off.                   |
| `ACME_REPORT_TOKEN`   | The token the report and `POST /tick` are read with (a secret).                                            |
| `ACME_RETRY_SECONDS`  | The service's retry waits, `30,120,...`. Unset: the documented schedule.                                   |
| `ACME_VOLUME`         | How many times the scenarios' rates to send. Unset: 1.                                                     |
| `ACME_STEADY_SAMPLE`  | One `steady` event in this many is read back from the API. Unset: 10.                                      |
| `ACME_FETCH_BUDGET`   | The most fetches to the service one tick makes, at least 8. Unset: 40, under the free plan's 50.           |

The secret Acme signs its webhooks with is not a setting: the stack makes a
random one and keeps it in its state.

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
push to `main` that changes it, into the owner's **personal** Cloudflare
account, never the service's.

### 1. An environment and a key in the hosted service

Signed in to the hosted service as yourself:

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

### 2. A Cloudflare token for the personal account

In the personal account's dashboard, under **My Profile > API Tokens >
Create Token**, make a custom token for that account with exactly what a
deploy of Acme does (the same groups the service's own CI token has, less
Queues, which Acme does not use):

- **Account > Workers Scripts > Edit**: the Worker, its cron, and the state
  store, itself a Worker that CI reads the stack's state through
- **Account > D1 > Edit**: the ledger
- **Account > Secrets Store > Edit**: CI reads the state store's credentials
  from the account's Secrets Store, and Cloudflare refuses that binding to a
  token that can only read

Note the account's id (on the account's **Workers & Pages** page).

### 3. Alchemy's state store in that account

Once, from a laptop, with an Alchemy profile signed in to the personal
account (`bun alchemy profile edit --profile acme --add Cloudflare`):

```bash
bun alchemy state bootstrap --backend cloudflare --profile acme
```

It makes the state store's Worker and its secrets in that account. CI never
makes one: a deploy there that finds none fails.

### 4. The `acme` environment on GitHub

The workflow reads its credentials and settings from a GitHub environment
named `acme`, which only `main` may deploy from:

```bash
gh api -X PUT repos/durablehooks/durablehooks/environments/acme \
  --input - <<'EOF'
{ "deployment_branch_policy": { "protected_branches": false, "custom_branch_policies": true } }
EOF
gh api -X POST repos/durablehooks/durablehooks/environments/acme/deployment-branch-policies \
  -f name=main -f type=branch

gh secret set ACME_CLOUDFLARE_API_TOKEN --env acme      # the token from step 2
gh secret set ACME_CLOUDFLARE_ACCOUNT_ID --env acme     # the account id
gh secret set ACME_API_KEY --env acme                   # the dh_ key from step 1
openssl rand -hex 32 | tee /dev/stderr | gh secret set ACME_REPORT_TOKEN --env acme

gh variable set ACME_API_URL --env acme --body https://api.durablehooks.workers.dev
gh variable set ACME_ENVIRONMENT_ID --env acme --body env_...
```

Keep the report token printed by the last secret: the service needs it too.
`ACME_RETRY_SECONDS`, `ACME_VOLUME`, `ACME_STEADY_SAMPLE` and
`ACME_FETCH_BUDGET` may be set the same way, as variables; unset, the
defaults apply.

Then run the workflow once by hand (`gh workflow run acme.yml`), or push a
change to `acme/`. It deploys, ticks once, and fails if the report cannot be
read. Its log prints Acme's address, `https://acme.<account>.workers.dev`.

### 5. Showing the report in the control plane

The service's own deploy reads the report from Acme and shows it in the
control plane. Give the `production` environment the address and the same
token:

```bash
gh variable set DURABLEHOOKS_CANARY_URL --env production --body https://acme.<account>.workers.dev
gh secret set DURABLEHOOKS_CANARY_TOKEN --env production   # the same value as ACME_REPORT_TOKEN
```

The next deploy of the service picks them up.

## By hand

`bun run acme:deploy --profile acme` deploys `prod` from a laptop, with
the same settings in the environment as the workflow sets.
