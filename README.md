# Durablehooks

Webhooks on Durable Objects.

Durablehooks receives webhooks and stores them at the edge: each environment
is one Cloudflare Durable Object with its own SQLite database, so a webhook
is written and acknowledged where it arrives. It is written in
[Effect](https://effect.website) and deployed with
[Alchemy](https://alchemy.run).

> **Status: early.** It receives webhooks, routes them, and delivers each
> one once, on your machine. It does not retry or replay yet. Sign-in, API
> keys and per-environment ingest addresses are built and tested locally,
> but it has not been deployed. `bun run dev` runs with sign-in off, so do
> not put that stack on the internet: its ingest and API endpoints are open
> to anyone who can reach them.

## What works today

- An ingest endpoint that stores any webhook, with its exact bytes.
- Routing from a small TypeScript config file: which source goes to which
  destinations.
- Delivery: each webhook is sent once to every connected destination, byte
  for byte, and the attempt is recorded with its status, timing and the start
  of the response.
- An API for all of it, and `dh`, a command line client of that API.
- The whole stack running on your machine with one command, no Cloudflare
  account needed.

## Try it

You need the Bun build pinned in `package.json`: see
[CONTRIBUTING.md](CONTRIBUTING.md).

```bash
bun install
bun run dev                  # the stack: ingest on 4400, API on 4401
bun e2e/acme.ts              # in a second terminal: something to deliver to
```

In a third terminal, say where webhooks go and watch what happens:

```bash
bun dh apply                 # reads durablehooks.config.ts, prints the URL to send to
bun dh tail                  # each request as it arrives, each delivery as it settles
```

And in a fourth, send some:

```bash
bun dh send stripe           # a small JSON test event
bun dh send stripe -d '{"type":"payment_intent.succeeded"}' -H 'stripe-signature: t=1,v1=abc'
bun dh send github -d @push.json   # a body from a file; -d - reads standard input
```

`dh tail` prints a line for each:

```text
2026-11-28T11:25:49.294Z  -->  req_01M8GYEZ...  POST     /stripe  82B  application/json
2026-11-28T11:25:50.343Z  <--  dlv_01M8GYEZ...  delivered  200  app (http://localhost:3000/hooks/app)  for req_01M8GYEZ...
```

`bun dh requests get <id>` and `bun dh deliveries get <id>` show one in
full: headers, body, and every attempt.

Acme (`e2e/acme.ts`) stands in for the outside world: it receives
deliveries at `/hooks/<name>`, and sends webhooks as Stripe or GitHub would.
It prints how to drive it with `curl` when it starts; see
[e2e/README.md](e2e/README.md).

`dh` talks to the local stack and its local environment unless told
otherwise. The local stack runs with sign-in off. `dh send` posts to the
ingest address like any sender, so `curl` to the URL `dh apply` printed
works as well.

### Against a deployed stack

A deployed stack requires sign-in, and only addresses on its allowlist can
create an account.

`DURABLEHOOKS_DOMAIN=example.com bun alchemy deploy` serves the site at
`example.com`, the API at `api.example.com` and ingest at
`in.example.com`. The domain's zone must be in the Cloudflare account you
deploy to. Without it, each Worker has its `workers.dev` address.

```bash
bun dh login --api-url https://<your API Worker>   # once: signs in in the browser
bun dh apply                 # acts on the environment login selected
bun dh tail                  # watches it
bun dh send stripe --ingest-url https://<your ingest Worker>
bun dh keys create ci        # prints the key's secret, once
bun dh --local requests list # the local stack, for one command
bun dh use local             # the local stack until `bun dh use <environment>`
```

`dh login` opens a page where you sign in, or create your account the first
time, and approve the code the terminal shows. Without a browser, open the
address it prints anywhere. The first login creates a workspace, Personal,
with an environment, production, and selects it; `dh use` chooses another.
After that, commands need no flags, and each one that changes something
says which environment it acted on. `dh logout` ends the session.

A deployed stack sends only to public addresses. `dh apply` refuses
routing with a destination on a loopback, private, link-local or other
reserved address, or at a name such as `localhost` or one under `.local` or
`.internal`; it names each refused destination and why, and changes
nothing. The local stack sends anywhere, `localhost` included. No stack
follows a redirect: a destination that answers with a 3xx has answered,
and the delivery fails.

The API does not yet say where its ingest Worker is, so `dh send` is told
with `--ingest-url` or `DURABLEHOOKS_INGEST_URL`. Given either, `dh apply`
and `dh routing` print whole addresses too.

A program needs only a key: with `DURABLEHOOKS_API_KEY` set, every command
acts in that key's environment.

The config file is the whole of an environment's routing:

```ts
import { defineConfig } from "durablehooks/config";

export default defineConfig({
  destinations: {
    app: { url: "http://localhost:3000/hooks/app", timeoutSeconds: 10 },
  },
  connections: [{ source: "stripe", destination: "app" }],
});
```

A source is the first segment of the path a sender posts to, so nothing else
needs declaring. A destination's `timeoutSeconds` is how long it has to
answer a delivery: a whole number from 1 to 30, and 30 when it is left out.
An attempt that takes longer is recorded as timed out. `dh apply` refuses a
value outside that range and changes nothing.

## Where it is going

Retries and replay, a hosted multi-tenant service with a dashboard, and a
tunnel from hosted environments to your machine. The plan
and the reasoning behind the architecture are in
[docs/definition.md](docs/definition.md).

## Licence

[Apache-2.0](LICENSE)
