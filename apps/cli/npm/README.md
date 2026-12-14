# durablehooks

Develop and debug webhooks with [Durablehooks](https://durablehooks.com).
Use `dh` locally, then connect your app to a managed endpoint.

## Try it without an account

With Node.js 22.18 or later, run `npx durablehooks init`. Choose Receive
for a temporary URL to paste into your provider’s test settings. Run
`npx durablehooks inbox --guest` to inspect requests from this machine.
Use test data only. The inbox expires in one hour and accepts up to 20
UTF-8 POST bodies of 32 KiB each.

Choose Send to create a local [customer subscription](https://durablehooks.com/docs/sending)
config. Your existing files and remote routing stay untouched.

For an offline demo after installation, run

```bash
npx durablehooks@latest demo
```

A temporary app returns 503 for a signed Polar event. Replay delivers it
after the app recovers. The app ignores a duplicate and rejects a tampered
request. The demo runs offline after installation and cleans up when it exits.

## Test your handler

In your project, point `dh` at the route you want to test.

```bash
npm install -g durablehooks
dh dev polar --to localhost:3000/webhooks
```

Run the `export` line printed by `dh dev`. Start your app in that shell with
the development key and verify Polar's signature against the raw request body.
From another terminal in the same directory, send an event and check the result.

```bash
dh trigger polar subscription.active --dev
dh inspect latest
```

If the delivery failed, check the app's logs. After fixing the handler,
use `dh replay <dev_id>` with the failed delivery's ID to try it again.
A replay can repeat side effects.

After a successful delivery, run
`dh trigger polar subscription.active --dev --fault tampered`.
Expect a rejection. Run `dh dev polar --stop` when you're done.
[Local development](https://durablehooks.com/docs/local-development)
covers more providers and custom fixtures.

## Test a webhook with Codex or Claude Code

Ask your agent to test a Stripe webhook handler and check that two deliveries
produce exactly one credit. Use synthetic data, a test database and disabled
external actions. The [test-webhooks skill](https://durablehooks.com/docs/guides/agents)
works locally without an account.

```bash
npx skills add durablehooks/durablehooks/skills/test-webhooks
```

For manual installation, copy the package's `skills/test-webhooks` directory
into `.agents/skills/` for Codex or `.claude/skills/` for Claude Code.
The broader `skills/durablehooks` skill covers managed delivery.
Agents can also use `dh mcp --dev` from the project you configured.

## Sign in

```bash
dh login      # opens the dashboard to approve this machine
dh whoami     # who you are, and where commands go
```

A program uses an [API key](https://durablehooks.com/docs/api-keys)
instead: `DURABLEHOOKS_API_KEY`.

## First commands

```bash
dh send hello                   # send a test webhook
dh tail                         # watch requests and deliveries arrive
dh requests list                # what arrived, newest first
dh apply                        # apply durablehooks.config.ts
dh listen                       # deliver to your app on this machine
```

A `durablehooks.config.ts` imports its types from the package:

```ts
import { defineConfig } from "durablehooks/config";

export default defineConfig({
  sources: { stripe: { verify: "stripe" } },
  destinations: {
    app: { url: "http://localhost:3000/webhooks", via: "listen" },
  },
  connections: [{ source: "stripe", destination: "app" }],
});
```

Set the Stripe endpoint secret with `dh secrets set stripe`. Until you set
the secret, Durablehooks holds requests to this source.

## Updates

Once a day at most, `dh` says on standard error when a newer version is
on npm. It never does in CI or when standard error is not a terminal. Set
`DURABLEHOOKS_NO_UPDATE_CHECK=1` to turn it off.

## Docs

- [Webhook tutorials](https://durablehooks.com/docs/guides)
- [Test with a coding agent](https://durablehooks.com/docs/guides/agents)
- [CLI reference](https://durablehooks.com/docs/cli)
- [Quickstart](https://durablehooks.com/docs/quickstart)
- [Developing on your machine](https://durablehooks.com/docs/local-development)
- [Config file](https://durablehooks.com/docs/config-file)

## TypeScript SDK

Install `npm install durablehooks`. Use the SDK on your server. Keep the API key
and environment ID in server configuration. Subscribe each endpoint once at
onboarding, then publish from your application.

```ts
import { createClient } from "durablehooks/sdk";

type Events = { "invoice.paid": { amount: number } };
const client = createClient<Events>({
  apiKey: process.env.DURABLEHOOKS_API_KEY!,
  environmentId: process.env.DURABLEHOOKS_ENVIRONMENT!,
});
await client.subscribe({
  recipient: "acme",
  url: "https://customer.example/webhooks",
  events: ["invoice.paid"],
});
const receipt = await client.publish({
  recipient: "acme",
  type: "invoice.paid",
  id: "inv_42",
  data: { amount: 42 },
});
```

The default endpoint name is `main`. A subscription adds a destination and
refuses replacement. For a self-hosted API supply its HTTPS origin as `baseUrl`.
Persist the ID and payload together. Retry the identical event after a lost
response. The receipt has a request `id`, `duplicate` and `deliveries`.
Zero deliveries means no match. Adding a subscription later does not backfill.
IDs deduplicate per recipient within environment retention. A different
payload conflicts. Catch `DurablehooksError` and inspect `code` and `status`
(0 for local failures). Inspect routing after an ambiguous subscription.
Neither method retries automatically. Both accept an optional second AbortSignal.

Receivers use a separate destination signing secret. Verify before parsing,
validate the payload and commit the returned delivery ID with the business
change to handle retries. Verification accepts timestamps within five minutes.

```ts
import { verifyWebhook } from "durablehooks/sdk";

const body = new Uint8Array(await request.arrayBuffer());
const deliveryId = await verifyWebhook({
  headers: request.headers,
  body,
  secret,
});
```

See the [framework examples](https://github.com/durablehooks/durablehooks/tree/main/examples/sdk)
for Next.js, Hono, Express and Workers.

## Take a local handler to production

1. Before the temporary URL expires, run `dh login` on the same machine and API,
   then `dh inbox --keep -e <environment-id>`. Only future requests enter that
   environment. The original tests become inaccessible and expire on schedule.
2. Run `dh doctor --dev` for local setup. Use `dh fixtures capture <request-id> --name regression -e <id>`
   or `dh fixtures save latest --name regression`. Review the JSON keys under
   `.durablehooks/fixtures/<source>/`, replace masked strings and zeroes with
   synthetic values, then run `dh fixtures test <source> regression` against
   your selected loopback handler. It exits nonzero on rejection. Assert your
   app's side effects separately.
3. In a trusted project, prepare a config with your deployed URLs. Run
   `dh apply -e <id> --preview`. Review the API, environment, changes and
   original file. Paths are hidden. Set required secrets separately with
   `dh secrets set <source> -e <id> --from-env <variable>`. Never copy local
   keys. Preview again and use `dh apply -e <id> --confirm <code>` only after
   approval. Keep the same API and config flags. Preview any intentional
   `--force` separately. This replaces routing. An active development project
   requires this flow for remote writes. Plain apply elsewhere still writes.
4. Run `dh doctor -e <id>` to check routing access and source verification.
   This sends no test requests. Confirm actual delivery with a test event.
