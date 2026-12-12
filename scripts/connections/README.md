# Offline connection proof

For browser approval, run `bun run connections:e2e`. See [provider setup and verification](../../docs/provider-connections.md).

Run from the repository root after the usual frozen install.

```sh
bun run connections:poc
bun run connections:poc --list
bun run connections:poc polar subscription.canceled
bun run connections:poc github pull_request
bun test scripts/connections
```

Each run creates a disposable local environment. Distilled builds the real
endpoint creation request and decodes the reply. An in-memory HTTP client
checks the path, synthetic credentials, version, event, address and settings.
Polar issues a Standard Webhooks key. GitHub receives a freshly generated
secret and omits it from its reply. Both return the key to the same setup
flow through their respective adapters.

The simulated provider signs a small synthetic event using its own view of
the key. The environment harness runs Durablehooks verification, routing,
SQLite and dispatch. An altered copy must be held with zero deliveries.
The destination returns 503 once and then 202. The test clock advances to
the retry, and both attempts must carry the original bytes.

## SDK updates

Run `bun run connections:refresh` after changing the pinned Distilled
packages. Review the diff in [catalogue.json](../../packages/api/src/catalogue.json). The
generator reads the SDK's TypeScript declarations, including GitHub's
quoted event keys. A test regenerates the catalogue in memory and checks
it against the committed copy. An unsupported declaration stops refresh.

An SDK event name alone says little about whether a given account or
repository can subscribe. The shared [provider catalogue](../../packages/api/src/Providers.ts) limits GitHub to repository events and picks defaults for both providers. The Polar defaults follow our eight billing events. The API header and webhook payload version are both pinned
to `2026-10`. The GitHub simulator checks the API version the SDK supplies.

The dashboard, CLI and MCP share that catalogue. Add provider settings there,
implement its remote request in [ProviderHooks](../../apps/api/src/ProviderHooks.ts),
and register a simulated account in [Proof.ts](./Proof.ts). Give the simulator
an independent request check and signer. The same test runs for every default
event using the production route reservation and secret installation.

The simulator uses no network or live billing. It cannot prove account permissions
or conformance of live payloads. Remote changes after creation are made at the
provider. Reconcile uncertain writes manually to avoid duplicate subscriptions.
