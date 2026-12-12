# Polar and GitHub connections

## Local verification

Run `bun run connections:e2e` from the repository root. The browser runner
downloads its pinned Chromium on first use. The tests use isolated local
stacks and need no account, hosted service or real credentials.

- [OAuth journeys](../e2e/journeys/hosted/provider-oauth.e2e.ts) exercise
  the CLI approval link, signed-out prompt, GitHub state mismatch and Polar
  denial, then complete dashboard approval for both providers. A refused
  attempt must leave no route or hook.
- [Acme](../e2e/acme/ProviderConsent.ts) stands in for the provider. It
  checks the scope, redirect URI, PKCE verifier, single-use authorization
  code and webhook POST. It signs using the key it received or issued.
  The real ingest Worker must reject a changed body and deliver the
  original once, marked verified. Acme also plays the receiving app.
- [Manual journeys](../e2e/journeys/hosted/connections.e2e.ts) cover
  the fallback and signed examples. The [MCP test](../apps/cli/test/Program.test.ts)
  calls the stdio tool with a stand-in management API.
- `bun run connections:poc` checks the pinned Distilled clients offline,
  including API versions, redaction, signature handling and a delivery retry.
  [Refresh the event catalogue](../scripts/connections/README.md#sdk-updates)
  when updating the SDKs.

## Recover an interrupted registration

Durablehooks reserves a protected source before contacting the provider. It
saves the signing key only if routing still has that version and nobody has
installed a key for the source. This includes changes to unrelated routes.
An interrupted setup can leave a webhook at the provider. Check there first
to avoid creating a duplicate.

1. Disable the hook. Check the source, destination and sender against the
   approved connection before restoring routing.
2. If the original key is available, set it on the source and recheck held
   requests. Otherwise reset the key at the provider and set the same new
   key in Durablehooks. Re-enable the hook and verify a fresh event.
3. A new key cannot verify deliveries signed with the lost key. Use the
   provider’s delivery history to redeliver those events with the new key.
   If redelivery is unavailable, reconcile them against the provider’s records.

## Provision the hosted clients

The [connections stack](../bootstrap/connections.run.ts) uses the existing
`durablehooks` Alchemy profile, Cloudflare state backend and GitHub
`production` environment. Run it once from an operator laptop after account
bootstrap. It is separate from deployment, billing and operator setup.
A local test needs none of those credentials.

```sh
bun test bootstrap/test/ConnectionApps.test.ts
```

The test runs a real Alchemy plan and two applies with in-memory state, a
fake Polar registration server and a substitute for GitHub Actions secrets.
The following commands target the **real accounts**. The first previews
the changes and the second applies them.

```sh
bun run bootstrap:connections:plan
bun run bootstrap:connections
```

### Polar

No Polar account token is needed. The [registration resource](../bootstrap/src/PolarOAuth.ts)
uses [Polar's dynamic registration endpoint](https://github.com/polarsource/polar/blob/main/server/polar/oauth2/endpoints/oauth2.py)
to create separate production and sandbox clients. It sets the callback,
authorization code flow and webhook permission. The consent request limits
access to one organization. It never touches the billing webhook.

The management tokens remain in protected bootstrap state. Only the client
IDs and client secrets go to the corresponding GitHub environment secrets,
`DURABLEHOOKS_CONNECTION_POLAR` and `DURABLEHOOKS_CONNECTION_POLAR_SANDBOX`.
Later applies check the saved IDs, callbacks, authentication method and scope.
A missing or changed client fails the run. After a lost initial response or
lost state, check with Polar before retrying. Registration is a create
operation and another POST may create a duplicate.

### GitHub

An owner must [register the OAuth App](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app)
once. Use `https://durablehooks.com` as the homepage and
`https://durablehooks.com/v1/connections/oauth/github/callback` as the
authorization callback. A [GitHub App manifest](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest)
creates a GitHub App with an installation and different permissions.

Supply `DURABLEHOOKS_GITHUB_CLIENT_ID` and `DURABLEHOOKS_GITHUB_CLIENT_SECRET`
from the operator's shell or password manager for the plan and apply.
The stack refuses values from root `.env` files. It writes the pair to
`DURABLEHOOKS_CONNECTION_GITHUB`. Omit both on subsequent runs to keep
the existing secret. Supply both again to rotate it.

The next normal production deployment reads the managed secrets. Check
`dh providers` in the target environment for available browser approvals.

## Self-hosted or existing clients

On a signed-in HTTPS stack, use dedicated confidential clients for each
enabled provider and stage. Use the dashboard origin for callbacks. Keep
billing credentials separate.

| Client                                                                                                    | Permission                                                                                                | Callback at the dashboard origin               |
| --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| [GitHub OAuth App](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps) | [`write:repo_hook`](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps) | `/v1/connections/oauth/github/callback`        |
| [Polar production](https://api.polar.sh/.well-known/openid-configuration)                                 | `webhooks:write`                                                                                          | `/v1/connections/oauth/polar/callback`         |
| [Polar sandbox](https://sandbox-api.polar.sh/.well-known/openid-configuration)                            | `webhooks:write`                                                                                          | `/v1/connections/oauth/polar-sandbox/callback` |

Set the deployment secret `DURABLEHOOKS_CONNECTION_OAUTH` to a JSON object.
An entry here overrides its corresponding managed credential. Omit any client
that is unavailable. The dashboard offers manual setup when
none are configured. Never supply real credentials to Acme.

```json
{
  "github": { "id": "<client id>", "secret": "<client secret>" },
  "polar": { "id": "<client id>", "secret": "<client secret>" },
  "polar-sandbox": { "id": "<client id>", "secret": "<client secret>" }
}
```

The mock cannot catch a misconfigured real client, provider policy changes
or an organization blocking an app. To check a configured stage, use a
disposable repository or Polar sandbox organization and a test receiver.
Connect, verify the registered URL and events in the provider console, then
push a commit or trigger a selected subscription event at the provider.
Check the verified request and its delivery in Durablehooks. A sample sent
from the dashboard only checks the local signing and delivery path. Remove
the test hook at the provider and revoke the grant when finished.
