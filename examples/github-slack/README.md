# GitHub to Slack through Durablehooks

A standalone Cloudflare Worker receives GitHub events at `POST /github`.
It posts to one Slack channel, with links to the GitHub object and the
request in Durablehooks. The dashboard still requires workspace access.

> CI failed on pull request #12: run #482 after 4m 12s
> Open on GitHub · Inspect webhook
>
> ↳ CI recovered on pull request #12: run #482, attempt 2 in 4m 12s

## Try a failure and replay locally

Use the [repository setup](../../CONTRIBUTING.md) and run from the root.

```sh
bun test examples/github-slack
bun run test:e2e e2e/journeys/local/github-slack.test.ts
```

The [journey](../../e2e/journeys/local/github-slack.test.ts) starts a local
Durablehooks stack and the [preview server](preview.js) on loopback.
It uses a fresh environment, isolated CLI credentials and synthetic data.
The preview runs the same handler with in-memory SQLite and a simulated
Slack API. No accounts, public URLs or Slack credentials are needed.

1. The CLI sets up a destination with `via: "listen"`, reads its signing
   key, enables GitHub verification and connects with `dh listen --local --json`.
2. `dh send` submits a signed pull request. The preview simulates a Slack
   outage. `dh deliveries get` shows one failed attempt with HTTP 503.
3. `dh deliveries replay` succeeds. Replaying again and sending a new
   GitHub delivery for the same PR produce no additional post.
4. The journey switches to direct HTTP on the local stack. For a second
   PR the dispatcher retries the 503 automatically. The test checks both
   attempt histories and a total of four Slack calls and two posts.

Use `--json` when capturing listener output. Normal startup prints the
destination signing key. The local stack permits loopback destinations.
A production route requires a public HTTPS endpoint for this example.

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

[events.js](events.js) matches this repository's `ci.yml`, `deploy.yml`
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
   bodies, manage signing keys and replay deliveries. Create a separate
   Slack app with the `chat:write` bot scope and invite it only to a private
   pilot channel such as `#dogfood`. Use its bot token and the channel ID.
   Keep the existing operator app, deploy notices and Acme independent.
2. In the intended Cloudflare account, use Wrangler 4 from this directory.
   Create a new D1 database and copy its ID to the ignored config file.
   Set the repository, channel ID and Durablehooks environment ID there.
   Choose a unique Worker name. Keep both secrets out of the file.

   ```sh
   cd examples/github-slack
   cp wrangler.example.toml wrangler.toml
   wrangler whoami
   wrangler d1 create github-slack
   # Fill in wrangler.toml before continuing.
   wrangler d1 execute github-slack --remote --file schema.sql
   wrangler deploy
   wrangler secret put SLACK_BOT_TOKEN
   ```

3. Sign in with `dh login`. Set `ENV_ID` to the same hosted environment
   ID. Check `dh routing -e "$ENV_ID"` is empty. **Apply replaces routing.**
   Before registering GitHub, create only the destination so its signing
   secret can be installed first. Save this as `durablehooks.config.ts`
   in a private setup directory, substituting the deployed Worker URL.

   ```ts
   export default {
     destinations: { slack: { url: "https://YOUR-WORKER.workers.dev/github" } },
     connections: [],
   };
   ```

   From the directory with `wrangler.toml`, set `ROUTE_FILE` to the
   absolute path of that file. Disable shell tracing. The pipe sends the
   destination key straight to Wrangler. Never use a Slack URL as the
   destination or copy a credential into an argument.

   ```sh
   dh apply -e "$ENV_ID" -c "$ROUTE_FILE"
   dh secrets reveal --destination slack -e "$ENV_ID" | wrangler secret put DURABLEHOOKS_SIGNING_SECRET
   dh providers -e "$ENV_ID"
   ```

4. Check GitHub browser approval is available. Review the repository,
   events and target before approving the private link. Use the
   [manual route](https://durablehooks.com/docs/routing#connecting-polar-or-github)
   if OAuth is unavailable. If registration is interrupted, check GitHub
   for an existing hook before trying again.

   ```sh
   dh connect github --oauth --repo durablehooks/durablehooks \
     --event workflow_run --event pull_request --destination slack -e "$ENV_ID"
   dh routing -e "$ENV_ID"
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
- Keep [the existing deploy notices](../../docs/notices.md#the-deploys-own-line)
  until every expected event is accounted for and a separate change covers
  deploy starts, actual step results, cancellations and failure hints.
  Keep outage alerts independent of this path.
- To roll back, disable the repository webhook in GitHub. Cancel pending
  deliveries in Durablehooks. Remove the bot from the pilot channel to
  stop further posts immediately. Preserve D1 while investigating and
  check for pending retries before enabling the bot again.

## Delivery guarantees

D1 keeps notification keys and Slack thread timestamps until you delete
them. The key includes the repository and the event's own identity, so
it survives a new delivery ID. A concurrent attempt gets 503 while the
first holds a one-minute lease. A successful post is remembered across
deployments and channel changes. New replies use only a thread saved for
the current channel.

Slack and D1 cannot commit together. A lost response, expired lease or
crash after Slack accepts a post can cause a duplicate. Events can arrive
out of order. A recovery that arrives before its failure is skipped and
can be replayed after the failure posts. Use this for notifications only.
