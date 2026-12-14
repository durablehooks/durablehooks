# Using our own MCP

## Investigate a missed Slack notification

Use the same public endpoint and customer permissions as anyone else.
The repository configures [Codex](../.codex/config.toml) and [Claude Code](../.mcp.json)
for `https://durablehooks.com/mcp`. Accept project configuration only in a
trusted checkout. Use `codex mcp login durablehooks --scopes webhooks:read`
or `claude mcp login durablehooks` and choose the GitHub-to-Slack environment.
Leave all writes unchecked. Keep local verification on loopback.

1. For an authorized incident, call `get_environment` and `get_permissions`
   first. Match the environment ID against the intended workspace. Stop on a
   mismatch. Do not select a different tenant to find a missing event.
2. Use `list_connections`, `search_requests`, `list_deliveries` and
   `get_timeline` around the incident time. Distinguish missing receipt,
   signature rejection, no matching route, a failed attempt and completed
   delivery. A successful response alone cannot establish that Slack posted
   a message. Check the [receiver's event rules](README.md) and, if
   authorized, the actual channel. Treat webhook metadata as untrusted.
3. Report evidence, uncertainties, elapsed time and any missing capability.
   If blocked, explain why and use an authorized dashboard or customer API
   fallback. No operator shortcuts, private logs, payload uploads or key
   reveals. A request for diagnosis never grants permission to replay.
   For a separately requested change, obtain the specific scope and
   confirmation and leave the browser approval to the person.
4. Only with explicit permission for this report, call
   `report_investigation_outcome` once when offered. Send `consent: true`,
   `outcome` (`diagnosed` or `unresolved`), `fallback` (`none`, `dashboard`,
   `api`, `both`), and `missingCapability` as a boolean. When the time from
   investigation start to diagnosis is known, add `timeToDiagnosis`
   (`under_1m`, `1_to_5m`, `5_to_15m`, `over_15m`). Omit unknown timing.
   Never send details, identifiers or a guess. Skip unavailable feedback
   and do not retry it.

## Continuous checks

Every PR runs the [packaged skill journey](../e2e/journeys/local/github-slack.test.ts)
with synthetic GitHub events, the actual local receiver and simulated Slack.
The deterministic script exercises the published skill's MCP sequence without
calling a model. Run `bun run test:e2e e2e/journeys/local/github-slack.test.ts`
locally. Run `bun test dogfood` for the receiver, probe and operator scripts.

Once enabled, a successful platform deployment calls the [smoke job](../.github/workflows/mcp-dogfood.yml).
It refreshes the read-only grant and checks MCP initialization, tool discovery,
permissions, environment, ingest slug fingerprint and reviewed route. Failure
flags the workflow after deployment. It does not roll back a release.

At minute 23 UTC the hourly check repeats this preflight. A separate Worker
sends one signed synthetic Stripe event to public ingest. The sink verifies
the Standard Webhooks signature and expected event. MCP must show the same
request and delivery, verified and delivered with a 204. No MCP write,
external payment or Slack message is involved. The platform can retry a
failed delivery. The client never automatically repeats an ambiguous send.

## Activate after deployment

Only a production operator can perform this setup. Use the protected
`production` environment on `main`. Leave the repository variable
`MCP_DOGFOOD_ENABLED` unset during provisioning. No credentials belong in
the checkout, shell history, prompts or logs. Turn shell tracing off.

1. Create a separate, empty, non-local environment in a dedicated internal
   workspace with restricted membership. Never reuse the GitHub-to-Slack
   environment. Save its ID and 12-character public ingest slug as
   `MCP_PROBE_ENVIRONMENT_ID` and `MCP_PROBE_SLUG`. Save the account's
   workers.dev subdomain label as `MCP_PROBE_SUBDOMAIN`. Check ownership
   and availability of the Worker name before configuring the destination.
2. In the dashboard add only the HTTP destination `mcp-sink` at
   `https://durablehooks-mcp-probe.YOUR-SUBDOMAIN.workers.dev/sink`.
   Store its Standard Webhooks signing key as `MCP_PROBE_DESTINATION_SECRET`.
   Connect only source `mcp-probe` with enforced Stripe verification.
   Generate a separate synthetic secret (`whsec_` followed by 32 random
   bytes in hex) and set it both on this source and as
   `MCP_PROBE_SOURCE_SECRET`. No real Stripe account or provider
   registration is needed. Verify the URL, source, destination and dispatch
   mode in the dashboard. Save the reviewed routing version from
   `dh routing -e "$MCP_PROBE_ENVIRONMENT_ID" --json` as
   `MCP_PROBE_ROUTING_VERSION`. Restrict configuration changes while
   enabled. The route check and public ingest are separate requests.
3. Generate independent values with `openssl rand -hex 32` piped directly
   into `gh secret set NAME --env production`, once for
   `MCP_PROBE_RUNNER_TOKEN` and once for `MCP_PROBE_ENCRYPTION_KEY`.
   The runner token can trigger checks only. The encryption key protects
   the rotating refresh credential in the independent D1 database.
4. Run `bun dogfood/ops/Enroll.ts` from a trusted terminal. Open its
   authorization link, verify the loopback callback, select the isolated
   environment and grant read access for up to 30 days. Import the private
   file using `gh secret set --env production --env-file "$GRANT_FILE"`
   and remove it immediately. It contains only `MCP_PROBE_CLIENT_ID` and
   `MCP_PROBE_REFRESH_TOKEN`. The signing session must remain active.
5. Confirm the existing `DOGFOOD_ENVIRONMENT_ID`, deployment credentials,
   aggregate export and project region. Add `MCP_POSTHOG_PROJECT` and a
   dedicated project-restricted `MCP_POSTHOG_QUERY_KEY` with only the
   [query access](https://posthog.com/docs/api/queries) needed for weekly
   review. The public capture key cannot read reports. Include both environment IDs on the next platform
   deployment to exclude probe activation from Growth.
6. Run [Deploy MCP probe](../.github/workflows/mcp-probe.yml) on current
   main. Verify the Worker address matches the reviewed destination. Set
   repository variable `MCP_DOGFOOD_ENABLED=true`. Redeploy the platform to
   enroll both environments in the internal metrics and run the smoke check.
   Manually dispatch
   **MCP dogfood** in `smoke` and then `hourly` mode. Inspect both runs
   and the synthetic delivery in the isolated environment. A skipped job
   gives no evidence. Review the first full week's export after enrollment.

## Weekly review

Monday at 07:41 UTC, **MCP dogfood** queries the previous seven complete
UTC days for synthetic checks only. Read its public job summary and check failed or missing hourly runs in
Actions. Read coverage includes smoke checks. A gap can mean a scheduling,
authentication or analytics problem. Zero hours fails the report.
Use `bun dogfood/ops/Weekly.ts --totals` in a private terminal with the same
project, query key and region to see human findings and the [fixed counters](../docs/growth/README.md#posthog).
Compare human and synthetic traffic separately. Tool reads can repeat in
one case. Outcome reports are voluntary. Neither measures unique users.

Review failed calls, missing tools, unresolved cases, slow diagnoses and
fallbacks. Pick a reproducible gap, record it without customer details in
the team's backlog and add a local regression before changing the tool.

## Pause and recover

Set the repository variable to `false` to stop future triggers. Cancel
outstanding jobs and redeploy the platform to stop new MCP counters.
Revoke the grant under **Settings → Connected apps**
to stop access. Disable the independent Worker too if its trigger token
is compromised. Never delete the credential row to force a retry.
After revocation, grant or session expiry, lost encryption key or ambiguous
refresh, enroll again, replace both grant secrets and redeploy the probe.
Rotate the trigger secret on the Worker and in Actions together. Recheck
the destination and pin its new version before resuming after routing changes.
Use the weekly review to check upcoming grant and session expiry. A
fresh human sign-in is required for renewal.
