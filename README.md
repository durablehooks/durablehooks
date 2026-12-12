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

## Try a failed delivery

From this checkout with [the pinned Bun version](package.json), run

```sh
bun install --filter durablehooks --frozen-lockfile --ignore-scripts
bun examples/polar-slack/sandbox.js
```

Watch a signed [Polar subscription](examples/polar-slack/README.md) reach a
handler, fail during a simulated Slack outage and succeed on replay. Another
replay produces no second notification. No account or provider keys are needed.

## Try the CLI

With Node.js 22.18 or later, npm and Git, paste this block into a POSIX shell.
It uses the project's pinned Bun to build just the CLI, then installs
`dh` globally. No cloud credentials or local stack are needed.

```bash
(
  set -e
  cd "$(mktemp -d)"
  git clone --depth 1 https://github.com/durablehooks/durablehooks.git .
  npm exec --yes --package="$(node -p 'require("./package.json").packageManager')" -- sh -c 'bun install --filter durablehooks --frozen-lockfile --ignore-scripts && bun run build:dh'
  npm install --global ./apps/cli/dist-npm --install-links
)
dh demo
```

The demo starts a temporary app, replays a signed event after a 503 and
checks duplicate and tampered requests. It leaves your project untouched.

To try your own app, point the CLI at its webhook handler from the project
directory. Adjust the port and path to match your app.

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
shape. Agents can use [the skill](skills/durablehooks/SKILL.md) or
`dh mcp --dev` in the same working directory.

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
