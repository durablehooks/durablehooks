<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/web/brand/logo-dark.svg">
    <img src="apps/web/brand/logo.svg" width="278" alt="Durablehooks">
  </picture>
</h1>

[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/durablehooks/durablehooks/badge)](https://scorecard.dev/viewer/?uri=github.com/durablehooks/durablehooks)

**Test webhooks locally. Keep them moving in production.**

Build and test on localhost with the open-source CLI, in your terminal or
with a coding agent. Take the same handler to production with managed
delivery, or [run the open-source stack yourself](SELFHOST.md).

**[durablehooks.com](https://durablehooks.com)** · [Docs](https://durablehooks.com/docs) · [Quickstart](https://durablehooks.com/docs/quickstart)

[Webhook tutorials](https://durablehooks.com/docs/guides) · [Test URL and signature verifier](https://durablehooks.com/tools) · [Set up with an agent](https://durablehooks.com/docs/guides/agents)

## Try a failed delivery

With Node.js 22.18 or later and npm, run

```bash
npx durablehooks@latest demo
```

The demo starts a temporary local handler and sends a signed Polar event.
You need no account, running app or provider credentials.

```text
503  App unavailable. Saved the signed event.
204  App back online. Replayed the event and sent one notification.
204  Replayed again. The app ignored the duplicate.
401  Changed the body. The app rejected the signature.

Demo passed. One notification, no duplicates.
```

[Run the same signature checks on your own handler in GitHub Actions](.github/actions/test-webhook/README.md).
The Action sends a valid event and a tampered one on localhost.

The [Polar to Slack example](examples/polar-slack/README.md) has the
handler code and a simulated Slack outage you can reproduce locally.
[Our GitHub to Slack integration](dogfood/README.md) runs a signed event
through `dh listen`, then exercises automatic retries over HTTP.

## Send customer webhooks

Use the CLI and API from this checkout with the local stack. Replace the
URL with your receiver and load its signing key privately.

```bash
dh subscribe acme http://localhost:3000/events --event invoice.paid --local
dh publish invoice.paid --to acme --id inv_42 -d '{"amount":4200}' --local --json
```

[Verify and recover deliveries](apps/web/content/docs/sending.md) or
[exercise GitHub and Polar Sandbox to Slack offline](dogfood/sending.md).

## Try the CLI

Install `dh` to use it in your own project.

```bash
npm install -g durablehooks
```

From the project directory, choose a provider and your handler's local URL.

```bash
dh dev stripe --to localhost:3000/billing
```

Run the `export STRIPE_WEBHOOK_SECRET=…` line it prints, then start your
app in that shell. In a second terminal in the same project, run

```bash
dh trigger stripe invoice.paid --dev
dh replay latest
dh inspect latest --json
dh dev --stop
```

[Local development](https://durablehooks.com/docs/local-development) covers signatures, failure cases and replay.
[PostHog](examples/posthog/README.md) shows how to use your own event
shape.

## Test webhooks with a coding agent

Ask Codex or Claude Code to **test my Stripe webhook handler and make sure
it handles duplicates**. With `dh` installed, add the
[test-webhooks skill](skills/test-webhooks/SKILL.md) to your project.

```bash
npx skills add durablehooks/durablehooks/skills/test-webhooks
```

Use a test database and disable external actions. The skill sends signed
synthetic events on loopback and checks your app for exactly one business
action. If it can't inspect the effect, it reports that gap. No account,
provider credentials or public tunnel required.

[Agent setup](https://durablehooks.com/docs/guides/agents) includes manual
installation and optional local tools via `dh mcp --dev`. For managed
delivery and setup see the [Durablehooks skill](skills/durablehooks/SKILL.md).

## Investigate deliveries with hosted MCP

Add `https://durablehooks.com/mcp` to a remote MCP client and sign in.
Choose one environment and start with delivery summaries. Ask “Why did
Stripe deliveries fail today?” Each kind of write needs its own permission
and a separate browser approval. [Connect your agent](https://durablehooks.com/docs/cli/providers#hosted-mcp).

## What it does

- **Receive.** Give your provider a webhook URL that keeps accepting events
  during deploys and outages. Durablehooks records each accepted request
  before acknowledging it.
- **Verify.** Have a source check signatures from Stripe, GitHub, Shopify,
  Standard Webhooks and others, and hold back what fails.
- **Deliver.** Route each source to one or more destinations, sign what is
  delivered, and retry failures on a schedule (ten attempts over about a
  day).
- **Inspect and replay.** Find a request, inspect each endpoint's response
  and replay a failed delivery without resending to the other endpoints.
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
