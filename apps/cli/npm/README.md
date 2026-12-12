# durablehooks

`dh`, the command line for [Durablehooks](https://durablehooks.com):
webhooks received, verified and delivered, from a terminal or a CI job.

Needs Node.js 22.18 or later.

## Install

```bash
npm install -g durablehooks
```

This installs `dh` (and the same command as `durablehooks`).

## Try a local handler

Run `dh demo` to replay a signed Polar event after a simulated outage.
The temporary app sends one notification, ignores a duplicate and rejects
a tampered event. The demo runs offline without an account.

To test your own HTTP handler, start it on port 3000 and run these commands
from your project.

```bash
dh dev demo --to localhost:3000/webhooks
dh trigger --dev --data '{"type":"hello"}'
dh inspect latest --json
dh dev --stop
```

If the handler fails, fix it and run `dh replay latest`. A replay runs the
handler again.

For signed examples, use `dh dev polar --to localhost:3000/webhooks`
and give your handler the development key file it prints. Try
`dh trigger polar subscription.active --dev`. See [Local development](https://durablehooks.com/docs/local-development).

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
  destinations: {
    app: { url: "http://localhost:3000/webhooks", via: "listen" },
  },
  connections: [{ source: "stripe", destination: "app" }],
});
```

## Updates

Once a day at most, `dh` says on standard error when a newer version is
on npm. It never does in CI or when standard error is not a terminal. Set
`DURABLEHOOKS_NO_UPDATE_CHECK=1` to turn it off.

## Docs

- [CLI reference](https://durablehooks.com/docs/cli)
- [Quickstart](https://durablehooks.com/docs/quickstart)
- [Developing on your machine](https://durablehooks.com/docs/local-development)
- [Config file](https://durablehooks.com/docs/config-file)
