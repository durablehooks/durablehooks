# Acme, the canary

Acme is a customer of the hosted Durablehooks service that knows what it
sent, so it can say whether the service did right by every event. It is a
stack of its own (`acme.run.ts`), deployed into a **different Cloudflare
account** from the service's, so it reaches the service only over the public
internet, as any customer does. Of this repository it imports only the
canary's contract (`packages/api/src/Canary.ts`).

Every minute a cron tick:

1. makes sure its environment's routing is what its scenarios need, through
   the public API, and replaces it if not, and that the sources the service
   verifies are set up (below);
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
12,400 events a day, and a tick makes at most 40 fetches to the service.

## Signatures

Two scenarios hold the service to what it promises of a source it
verifies. Each has a source of its own that routing says verifies as Stripe
(`sources: { verified: { verify: "stripe" } }`, in `enforce` mode); every
other source does not verify, so its provider's signature still arrives as
it was sent, which `intact` checks. Every delivery also carries the
service's own `webhook-*` headers, whatever its source; the other scenarios
pass them over.

- **`verified`**, twelve an hour: a webhook signed as Stripe signs, with the
  source's secret. Ingest answers 200; the receiver answers the first
  attempt 500, so it is retried, and the second 200. Every attempt must
  carry a `Stripe-Signature` made when that attempt was sent, which
  Stripe's own check accepts with the source's secret (its five minutes
  counted to when the attempt arrived), later than the attempt before it;
  the service's own signature (`webhook-id`, `webhook-timestamp`,
  `webhook-signature`, checked as the Standard Webhooks specification says
  with the destination's signing secret), as fresh, under the same
  `webhook-id` each time; and `x-durablehooks-verified: true`. The retry is
  the point: a provider's signature forwarded as it was sent is too old for
  the provider's check by the time a late retry arrives.
- **`forged`**, six an hour: a webhook signed as Stripe signs, then its body
  changed, as a forger who altered an amount would send it. Ingest must
  answer 401, naming the request it held; nothing may arrive at the
  receiver its source is connected to by the event's deadline; and the API
  must have the request held (failed verification, `enforce`) with no
  delivery. One that arrives is wrong, and says it was a forged webhook
  delivered. A 401 that does not name the request is wrong too, said at
  the deadline, so a forged webhook delivered after it is still said.

**The secrets.** A verifying source's secret is Acme's own: `whsec_` and the
hex of an HMAC of the source's name under the signing secret the stack
keeps, so it is never a setting and every deploy derives the same. Acme
sets it on the source (`PUT .../sources/<source>/secret`) when the API's
list of secrets (`GET .../secrets`) shows another by its last four, and
reads the destination's signing secret (`GET
.../destinations/verified/secret`) to check the service's signature on what
arrives; a receiver in an isolate that has not read it reads it itself,
waiting a few seconds at most, and reads it again before it says a
signature does not verify, since the one it kept may have been rolled
since. An attempt it could not check, or kept no record of
the signatures on, is said as Acme's failing, not the service's, and the
step says which attempts it did check. Neither secret is written to the ledger
or a log. A stack that lost its state, and so its signing secret, sets new
ones; events in flight then are lost to the event token anyway.

**A service that is behind.** Acme and the service are deployed apart. If
the service refuses routing with `sources`, which it does with a 400 (the
API's answer to routing it will not take), Acme applies the routing every
other scenario needs without these two. Any other refusal of routing (a
401, a 403, a 429, a 5xx) says nothing of `sources`: it is Acme's setup
failing, the tick sends nothing, and no routing is changed, so a retry of
`verified` still pending never goes out under routing without `verify`.
If it keeps the routing and drops
`sources`, or a secret's endpoint answers 404, the service does not verify
sources yet. Either way, and when Acme could not finish setting them up
(no answer, its fetches for the minute spent), the two are not sent, so
nothing of them is judged and nothing is wrong, and the report's line for
each starts with why: "Not sent: not yet available on this service, …" or
"Not sent: Acme could not set up its verifying sources, which is Acme's
failing, not the service's …". Every other scenario is sent as ever.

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
  and the secret `DURABLEHOOKS_CANARY_TOKEN`, the same report token.

A key is shown once, and Alchemy compares what it is given with what it
last wrote, so a later run needs the same four again; give a new key to
replace the old one. `ACME_RETRY_SECONDS`, `ACME_VOLUME`,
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
