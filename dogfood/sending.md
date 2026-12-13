# GitHub and Polar Sandbox to Slack

## Native GitHub route

The production migration target runs in the platform dispatcher. No extra
receiver, public relay, destination signing secret or publishing API key
is required. Run `bun run test:e2e e2e/journeys/local/sending.e2e.ts` for a
disposable local stage with a loopback Slack fixture.

### Cutover after approval

1. Check the existing GitHub source enforces verification. Save its current
   routing privately for rollback. Identify every old GitHub → Slack
   connection and any existing `team` subscriber matching `github.notice`.
   Avoid overlapping senders. Rehearse in isolation first.
2. Configure the production deployment variables `DH_ACTION_ENVIRONMENT`,
   `DH_ACTION_SOURCE` (the exact GitHub source name),
   `DH_ACTION_REPOSITORY` (owner/repo), `DH_ACTION_CHANNEL` (Slack ID)
   and secret `DH_ACTION_BOT_TOKEN` for a dedicated bot in the target
   channel. Use a fresh, unique webhook secret for `DH_ACTION_GITHUB_SECRET`.
   Deploy these settings before installing that secret on the source and
   GitHub. Confirm generated tests on this source are refused (409) first.
   This prevents a workspace reader from reusing a generated signature.
   Rotate the source and GitHub together in a maintenance window. Never
   reuse this secret on another source. Drain pending transformations and
   posts before future rotations. The bot verifies a signed approval stored
   with each outgoing notice. Changing the secret invalidates old approvals.
   Keep the operator bot separate. Leaving the environment unset disables native Slack. Deploying enables the choice on Routes
   without changing tenant routing.
3. Suspend manual replays. In a first reviewed apply remove the old
   GitHub → Slack connections. Also remove `github.notice` from any
   legacy `team.*` subscription such as `team.legacy`. Remove the destination
   if it has no other events. Keep its original definition in the private
   rollback copy. Preserve unrelated routes and subscriptions.
   Reconcile protected additions with the checked-in config first. Use
   `dh apply --preview` and apply the exact reviewed plan with `--confirm`.
   Confirm no legacy connection or matching subscription remains.
   Allow in-flight intake using the prior routing to finish,
   then drain the old deliveries, scheduled retries and any work inside
   the old Worker. Verify no live claims or unfinished posts remain.
   Record the boundary in incoming history. Webhooks received during this
   gap are captured but do not automatically generate notices.
4. Only after that check, use a second preview and confirmed apply to add
   the destinations below and connect the verified source to `github-notice`.
   Substitute the configured repository and channel. The dashboard's
   **Create route** also works once the previous sender is disconnected.
   Reconcile gap requests against both histories. Replay only confirmed
   missing notices to the new destination, never every delivery.

   ```ts
   "github-notice": { url: "https://actions.invalid/github/team/all" },
   "team.slack": {
     url: "https://actions.invalid/slack/C0123456789/acme/widgets",
     events: ["github.notice"],
   },
   ```

5. Choose a clean boundary for the new ledger. Keep the original Worker
   and D1 database available through rollback. Old threads do not transfer
   automatically. Avoid replays across that boundary. A crash after Slack
   accepts a message but before the sent mark commits can duplicate it.
6. Verify one real GitHub event, its linked outgoing delivery and one Slack
   post. For rollback, remove the incoming publication connection first.
   Keep the Slack subscriber installed and suspend manual replays. Confirm
   removal and wait for every in-flight intake using the old routing to
   finish verification and storage. If that cannot be confirmed, keep the
   legacy sender off. Then drain or cancel all incoming transformations,
   including scheduled retries.
   Cancellation cannot stop an active claim. Wait for those attempts to
   finish and recheck that no incoming transformation can publish again.
   Only then drain or cancel outgoing Slack deliveries, wait for active
   posts to finish and recheck both queues. Restore the saved routing with
   another reviewed apply before resuming the old sender. Retire the
   old Worker only after verification and separate approval. Retain its D1
   history. The manual Dogfood workflow is independent of platform deploys.

## Standalone GitHub and Polar example

Run the standalone example locally from the repository root.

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
   uses [the existing mapping](../contexts/routing/src/domain/GitHub.ts). Repository and numeric IDs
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
