# GitHub to Slack through Durablehooks

[Dogfood](dogfood.run.ts) is an independent Alchemy stack. Its Effect
Worker receives GitHub events at `POST /github` through the same public
Durablehooks endpoint and delivery path our customers use.
It posts to one Slack channel, with links to the GitHub object and the
request in Durablehooks. The dashboard still requires workspace access.

> CI failed on pull request #12: run #482 after 4m 12s
> Open on GitHub · Inspect webhook
>
> ↳ CI recovered on pull request #12: run #482, attempt 2 in 4m 12s

The Worker reuses the Standard Webhooks preset, Slack adapter, kernel
identifiers and the repo’s D1 and Effect tooling. Only this stack binds its
settings and ledger. The platform stack has no dependency on it. Acme
remains an independent check of the service.

For agent investigations, scheduled checks and the isolated OAuth client,
see [Using our own MCP](mcp.md).

## Try a failure and replay locally

Use the [repository setup](../CONTRIBUTING.md) and run from the root.

```sh
bun test dogfood
bun run test:e2e e2e/journeys/local/github-slack.test.ts
```

The [journey](../e2e/journeys/local/github-slack.test.ts) starts a local
Durablehooks stack and the [Worker](src/DogfoodWorker.ts) on loopback.
It uses a fresh environment, isolated CLI credentials and synthetic data.
Alchemy runs the Worker and its migrations against local D1. Only the
Slack API is simulated. No accounts, public URLs or Slack credentials are needed.

1. The CLI sets up a destination with `via: "listen"`, reads its signing
   key, enables GitHub verification and connects with `dh listen --local --json`.
2. `dh send` submits a signed pull request. The test simulates a Slack
   outage. `dh deliveries get` shows one failed attempt with HTTP 503.
3. `dh deliveries replay` succeeds. Replaying again and sending a new
   GitHub delivery for the same PR produce no additional post.
4. The journey switches to direct HTTP on the local stack. For a second
   PR the dispatcher retries the 503 automatically. The test checks both
   attempt histories and a total of four Slack calls and two posts.
5. With Slack healthy, the journey builds the CLI package and runs the
   [test-webhooks skill](../skills/test-webhooks/SKILL.md) using its
   [GitHub MCP input](../skills/test-webhooks/scripts/github-pr.jsonl).
   A local `dh dev github` target points at the isolated stack's ingest
   address. Its generated GitHub key is the source secret for this run.
   The destination still checks its own Standard Webhooks signature.

The skill sends one synthetic pull request twice and then tampers with the
body. Ingest accepts the pair and holds the third request with HTTP 401.
After both valid deliveries settle, the journey checks **one additional
Slack call and one additional post** for that PR. The MCP result alone
cannot prove this. CI runs the journey on every PR, including changes to
internal Markdown. The full local suite already includes it.

Use `--json` when capturing listener output. Normal startup prints the
destination signing key. The local stack permits loopback destinations.
A production route requires a public HTTPS endpoint for this example.

To run the stack alone against a local Slack simulator, set the repository,
environment, channel and signing secret below using synthetic values.
Set `DOGFOOD_SLACK_API_URL` to the loopback base URL serving
`chat.postMessage`. Run `bun run dogfood:dev` from the repository root.
It uses a dummy token, stage `dev_dogfood` and port 4720 by default
(`DOGFOOD_DEV_PORT` to change it). Local development requires a simulator,
and a deployment rejects that setting.

## What reaches Slack

Start with `workflow_run` and `pull_request`. The Worker acknowledges
uninteresting events, GitHub pings and signed Durablehooks test events
with 204. A test event checks connectivity without posting.

| GitHub subscription                          | Messages                                                                                                                                                                                              |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workflow_run`                               | Completed CI failures, timeouts and startup failures. A passing rerun replies to a previously posted failure of that run. Success or failure of the Deploy workflow on main for a push or manual run. |
| `pull_request`                               | Opened, including drafts, and merged. Skip bot authors.                                                                                                                                               |
| Optional `pull_request_review`               | Approvals and requests for changes from people, threaded by PR.                                                                                                                                       |
| Optional `release`, `issues`, `star`, `fork` | Published releases, issues opened by people, new star totals and forks. Returning to a previous star total is silent.                                                                                 |

[GitHub.ts](../contexts/routing/src/domain/GitHub.ts) matches this repository's `ci.yml`, `deploy.yml`
and `main`. Adjust these for another repository. Run duration includes
workflow checks. A failed workflow may never have started the deployment.
A green run on a new commit has a different run ID and does not close an
older failure. Titles, branch names, logins, arbitrary links and payload
text stay out of Slack. Link previews are off.

## Connect production

These steps create real resources. Run them only when ready to enable
the pilot. The platform deploy does not provision this example.

1. Create a dedicated hosted workspace and an empty production environment.
   Limit membership to people allowed to see the repository's webhook
   bodies, manage signing keys and replay deliveries. The Worker posts as
   the service's existing Slack bot, the owner's choice for this pilot.
   Invite the bot to a private pilot channel such as `#dogfood` and note
   the channel ID. Deploy notices and Acme stay independent of this path.
2. The [Dogfood workflow](../.github/workflows/dogfood.yml) deploys into
   the service's Cloudflare account with CI's credentials and Alchemy
   state store. The production Worker name is `durablehooks-github-slack`.
   Confirm the name is available and identify the account’s `workers.dev`
   subdomain. The URL below must belong to this Worker before any event
   is connected.
3. Run `dh login` and set `DOGFOOD_ENVIRONMENT_ID` to the empty production
   environment's ID. Check `dh routing -e "$DOGFOOD_ENVIRONMENT_ID"` is
   empty. **Apply replaces routing.** First create the destination alone
   to obtain its signing key. Save this file outside the repository,
   replacing `YOUR-SUBDOMAIN`, and set `ROUTE_FILE` to its absolute path.

   ```ts
   export default {
     destinations: {
       slack: {
         url: "https://durablehooks-github-slack.YOUR-SUBDOMAIN.workers.dev/github",
       },
     },
     connections: [],
   };
   ```

4. Apply the destination, then add three secrets to the repository's
   `production` environment, which only `main` can read. Pipe the signing
   secret straight into `gh` so it never reaches the terminal. Keep shell
   tracing off.

   ```sh
   export DOGFOOD_GITHUB_REPOSITORY=durablehooks/durablehooks
   dh apply -e "$DOGFOOD_ENVIRONMENT_ID" -c "$ROUTE_FILE"
   dh secrets reveal --destination slack -e "$DOGFOOD_ENVIRONMENT_ID" |
     gh secret set DOGFOOD_SIGNING_SECRET --env production
   gh secret set DOGFOOD_ENVIRONMENT_ID --env production   # prompts for it
   gh secret set DOGFOOD_SLACK_CHANNEL --env production    # the channel ID
   ```

   The IDs are secrets only so GitHub masks them in the public logs. The
   workflow passes `DURABLEHOOKS_SLACK_BOT_TOKEN` to the Worker as
   `DOGFOOD_SLACK_BOT_TOKEN`, fixes the repository and leaves
   `DOGFOOD_SLACK_API_URL` unset. Run **Dogfood** from the Actions tab on
   `main`, or `gh workflow run dogfood.yml --ref main`. It takes no inputs.
   It checks the stack, refuses any commit but the current head of `main`,
   stops before Cloudflare if a secret is missing and deploys stage `prod`.
   Alchemy binds the settings and applies the migrations. The log masks
   the subdomain in the URL it prints. If the Worker name differs, correct
   the destination before approving GitHub access. Then check
   `dh providers -e "$DOGFOOD_ENVIRONMENT_ID"`.

   Run the workflow again to redeploy. A rotated destination secret needs
   the environment secret updated first. Skip the initial routing setup.

5. Check GitHub browser approval is available. Review the repository,
   events and target before approving the private link. Use the
   [manual route](https://durablehooks.com/docs/routing#connecting-polar-or-github)
   if OAuth is unavailable. If registration is interrupted, check GitHub
   for an existing hook before trying again.

   ```sh
   dh connect github --oauth --repo "$DOGFOOD_GITHUB_REPOSITORY" \
     --event workflow_run --event pull_request --destination slack -e "$DOGFOOD_ENVIRONMENT_ID"
   dh routing -e "$DOGFOOD_ENVIRONMENT_ID"
   ```

   Verify that only the GitHub source reaches this destination and that
   GitHub verification is enforced. Do not reapply the destination-only
   file. The Worker verifies the Standard Webhooks signature over the
   delivery ID, timestamp and raw body. The verification and test markers
   are additional HTTP headers. Keep HTTPS and the isolated source even
   though the handler checks these markers. The Slack token stays in the
   Worker. The GitHub signing secret stays between GitHub and Durablehooks.

## Run the pilot for a week

- Compare GitHub's recent webhook deliveries with verified requests,
  delivery attempts and Slack posts every day. Check an opened and merged
  PR, a failed run and its successful rerun, and a Deploy workflow.
  Track missing and duplicate posts, time to Slack and noise. A 204 can
  mean an intentional skip. Inspect the event and action before counting
  a missing message.
- Replay one successful delivery to confirm silence. If Slack rate limits
  the Worker, check the 503 and `Retry-After` in the timeline. Fix rejected
  credentials or channel membership before replaying a failed delivery.
  If GitHub never got an ingest acknowledgement, use
  [GitHub redelivery](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/redelivering-webhooks).
- Keep [the existing deploy notices](../docs/notices.md#the-deploys-own-line)
  until every expected event is accounted for and a separate change covers
  deploy starts, actual step results, cancellations and failure hints.
  Keep outage alerts independent of this path.
- To roll back, disable the repository webhook in GitHub. Cancel pending
  deliveries in Durablehooks. Remove the bot from the pilot channel to
  stop further posts immediately. This leaves the bot's other channels and
  the platform's deploy and rollback untouched. Preserve D1 while investigating and
  check for pending retries before enabling the bot again.

## Delivery guarantees

D1 keeps notification keys and Slack thread timestamps until you delete
them. The key includes the repository and the event's own identity, so
it survives a new delivery ID. A concurrent attempt for the same event or
thread gets 503 while the first holds a one-minute lease. If the time
left before posting cannot cover Slack’s timeout, the Worker returns 503
so a retry reads the thread again. A successful post is remembered across
deployments and channel changes. New replies use only a thread saved for
the current channel. If Slack reports a deleted parent, the Worker
forgets that timestamp so the next eligible post can open a new thread.
A CI recovery needs an earlier failure in that thread. The Worker skips
attempts older than the latest recorded result and repeated successes.

Slack and D1 cannot commit together. A lost response, expired lease or
crash after Slack accepts a post can cause a duplicate. Slack can still
deliver an in-flight message out of order. A recovery that arrives before
its failure is skipped and can be replayed after the failure posts. Use
this for notifications only.

See [the outbound migration](sending.md) for a separate local GitHub and Polar Sandbox rehearsal with an isolated Slack API.
