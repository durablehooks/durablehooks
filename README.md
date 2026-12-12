<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/web/brand/logo-dark.svg">
    <img src="apps/web/brand/logo.svg" width="278" alt="Durablehooks">
  </picture>
</h1>

[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/durablehooks/durablehooks/badge)](https://scorecard.dev/viewer/?uri=github.com/durablehooks/durablehooks)

Webhook infrastructure on Cloudflare with an open-source core.

Durablehooks receives the webhooks other services send you, stores every
one, checks the provider's signature, and delivers it to your app, retrying
when it fails. You can see each webhook as it arrived and what happened
when it was sent on.

**[durablehooks.com](https://durablehooks.com)** · [Docs](https://durablehooks.com/docs) · [Quickstart](https://durablehooks.com/docs/quickstart)

## What it does

- **Receive.** Give a provider an address and every webhook posted to it is
  stored, byte for byte, before it is acknowledged, so nothing is lost
  while your app is down.
- **Verify.** Have a source check signatures from Stripe, GitHub, Shopify,
  Standard Webhooks and others, and hold back what fails.
- **Deliver.** Route each source to one or more destinations, sign what is
  delivered, and retry failures on a schedule (ten attempts over about a
  day).
- **Inspect and replay.** Search what arrived, follow each delivery's
  attempts, and send anything again.
- **Develop locally.** `dh listen` delivers to an app on your own machine,
  and `dh trigger` sends signed test events.
- **Config as code.** Routing lives in one TypeScript file in your repo:

```ts
import { defineConfig } from "durablehooks/config";

export default defineConfig({
  sources: {
    stripe: { verify: "stripe" },
  },
  destinations: {
    api: { url: "https://example.com/webhooks/stripe" },
  },
  connections: [{ source: "stripe", destination: "api" }],
});
```

There is a dashboard, an API and a CLI (`dh`) for all of it.

## How it is built

Each environment is its own Cloudflare Durable Object with its own SQLite
database, so a webhook is written where it arrives and environments share
nothing. The service is written in TypeScript with [Effect](https://effect.website)
and deployed with [Alchemy](https://alchemy.run).

[docs/definition.md](docs/definition.md) records the design and the
reasoning behind it, and [the architecture guide](docs/architecture.md) maps the code.

## Running it locally

The full development stack includes the Elastic-licensed cloud components.
For the Apache-only edition, run `bun run selfhost ../durablehooks-core`
and follow [Self-host Durablehooks](SELFHOST.md).

The whole stack runs on your machine with no Cloudflare account. You need
the Bun build pinned in `package.json`.

```bash
bun install
bun run dev    # dashboard at http://localhost:4402/app
```

[CONTRIBUTING.md](CONTRIBUTING.md) covers sending webhooks through it, the
tests, and deploying your own.

## Contributing and security

Contributions are welcome: start with [CONTRIBUTING.md](CONTRIBUTING.md).
To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Licence

The core is [Apache-2.0](LICENSE). The hosted components use the
[Elastic License 2.0](LICENSE-ELASTIC). See [Licensing](LICENSING.md) for
the file boundaries and what each licence permits.
