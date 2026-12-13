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

Agents can use `dh mcp --dev` from that project. The package also includes
`skills/durablehooks/SKILL.md`. Copy that folder into your agent's skills directory.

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
