# GitHub and Polar Sandbox to Slack

Run the entire flow locally from the repository root.

```bash
bun run test:e2e e2e/journeys/local/notification-relay.test.ts
```

The journey creates a disposable environment, real queue and dispatcher,
a separate Bun receiver with SQLite, and a loopback Slack API. It generates
GitHub and Polar Sandbox fixtures with provider signatures. It exercises a
503, manual replay and duplicate provider events. No account is needed.
The existing GitHub Worker and standalone Polar example are independent.

## What moves

1. Verified GitHub requests go to `/github`. The app checks its destination
   signature and the verification result, ignores generated tests, and
   uses [the existing mapping](src/GitHub.ts). Repository and numeric IDs
   determine the links. PR titles and other user text stay out of Slack.
2. A separate verified Polar Sandbox source goes to `/polar`. It uses the
   subscription messages from the [Polar example](../examples/polar-slack/handler.js)
   and hashes Polar's signed webhook ID for deduplication. Billing customer
   data stays out of the outgoing event. Use a separate tenant source from
   Durablehooks' own billing endpoint.
3. The app publishes `github.notice` or `polar.notice` for recipient `team`
   with a stable ID. It acknowledges mapped input after the API returns
   a receipt with deliveries. A timeout retries with the same ID.
4. Durablehooks delivers a signed event to `team.slack` at `/notify`. A
   separate key protects this endpoint. The app's Slack adapter keeps the
   bot credential, handles Slack's JSON errors and Retry-After, and uses
   the original ledger and thread recovery logic. The API and CLI never
   need a bot token or Slack webhook URL.

## Migration checklist

Rehearse in an isolated environment first. Use the existing deployment
until a separate cutover is approved. Do not connect both senders to the
same Slack channel during rehearsal.

- Put the Bun server behind HTTPS with persistent private storage. It
  binds to loopback on `DOGFOOD_DEV_PORT` and writes `notifications.sqlite`
  in its working directory. Run `bun dogfood/src/RelayServer.ts` from a
  checkout with dependencies installed. Use one ledger per deployment.
- Configure `gh` and `billing` as separate destinations for enforced GitHub
  and Polar sources. Add `team.slack` with both event types. The journey
  contains the exact config. Set a different destination signing key for
  each route via the secret manager, respectively `GITHUB_DESTINATION_SECRET`,
  `POLAR_DESTINATION_SECRET` and `DOGFOOD_SIGNING_SECRET`. Keep source
  verification keys in Durablehooks.
- Configure `DOGFOOD_ENVIRONMENT_ID`, `DOGFOOD_GITHUB_REPOSITORY`,
  `DOGFOOD_SLACK_CHANNEL` and `DURABLEHOOKS_API_URL`. Local mode requires
  `DOGFOOD_SLACK_API_URL` pointing to a loopback fixture. Hosted operation
  requires an environment-scoped `DURABLEHOOKS_API_KEY` and a dedicated
  `DOGFOOD_SLACK_BOT_TOKEN` with the Slack override unset. Keep those
  credentials out of config files and logs.
- Before cutover, drain outstanding old sends and transfer settled ledger
  rows and thread references from D1, or choose a clean boundary and
  exclude historical events. There is no automated state transfer. Keep
  the original routing and ledger available for rollback. A replay across
  two independent ledgers can duplicate a post.
- For a Slack failure, fix the cause and replay the **outgoing delivery**
  in Activity. Replaying the input only gets the existing publish receipt.
  A missing subscription leaves a stored event with no deliveries. After
  correcting routing, republish with a fresh ID and matching notification
  key after confirming no Slack post exists.

The relay still owns app-specific mapping, formatting and the Slack API
call. It needs a Bun host and persistent volume. It does not replace the
running Worker automatically. A crash after Slack accepts a post but before
the ledger commits can still duplicate it. The local journey proves no
external provider registration, Slack permissions or production deployment.
