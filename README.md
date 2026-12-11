# Durablehooks

Webhooks on Durable Objects.

Durablehooks receives webhooks and stores them at the edge: each environment
is one Cloudflare Durable Object with its own SQLite database, so a webhook
is written and acknowledged where it arrives. It is written in
[Effect](https://effect.website) and deployed with
[Alchemy](https://alchemy.run).

> **Status: early.** It receives webhooks, routes them, delivers them,
> retries the ones that fail and replays any of them on request. Sign-in,
> API keys and per-environment ingest addresses are built and tested
> locally, but it has not been deployed. `bun run dev` runs with sign-in off, so do
> not put that stack on the internet: its ingest and API endpoints are open
> to anyone who can reach them.

## What works today

- An ingest endpoint that stores any webhook, with its exact bytes.
- Routing from a small TypeScript config file: which source goes to which
  destinations.
- Delivery: each webhook is sent to every connected destination, byte for
  byte, and every attempt is recorded with its status, timing and the start
  of the response.
- Retries: a delivery that fails is tried again after 30 seconds, then at
  growing waits, ten attempts in all over about a day. A retry goes to the
  destination's URL as routing has it then, so fixing a URL fixes the
  deliveries still waiting.
- Replay: any delivery can be attempted again by hand, as another attempt
  of the same delivery; so can every failed one at once, or a whole
  request, which also reaches destinations connected since it arrived.
- Signatures: a source can verify its provider's signature (Stripe,
  GitHub, Shopify, Standard Webhooks, Svix, GitLab, or an HMAC, token or
  basic authentication written out), holding back what fails until it is
  checked again with the right secret; every delivery is signed with its
  destination's own secret (unless its sender sent `webhook-*` headers of
  its own that are not a whole Standard Webhooks set: those go as sent),
  and a verified provider signature is made fresh at every attempt. `dh trigger` sends a signed test event.
- `dh listen`: a hosted environment hands the deliveries of destinations
  that say `via: "listen"` to your machine, which sends them to the app you
  are developing and reports back.
- An API for all of it, and `dh`, a command line client of that API.
- A dashboard on the same API: what an environment received and delivered,
  every request with its body and what became of each delivery, its
  connections, and for a hosted stack its workspaces, API keys and members.
- The whole stack running on your machine with one command, no Cloudflare
  account needed.

## Try it

You need the Bun build pinned in `package.json`: see
[CONTRIBUTING.md](CONTRIBUTING.md).

```bash
bun install
bun run dev                  # the stack: ingest on 4400, API on 4401,
                             # the dashboard at http://localhost:4402/app
bun e2e/acme.ts              # in a second terminal: something to deliver to
```

In a third terminal, say where webhooks go and watch what happens:

```bash
bun dh use local             # once: dh goes to the hosted service unless told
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
full: headers, body, and every attempt. A delivery that failed and will be
retried gets a line in `dh tail` for each failed attempt, saying when the
next one is. To send something again:

```bash
bun dh deliveries replay <id>        # one delivery, whatever became of it
bun dh deliveries replay --failed    # every failed one; --destination and --since narrow it
bun dh requests replay <id>          # a request, to wherever routing sends its source now
```

A receiver can tell attempts apart: each carries
`x-durablehooks-delivery-id`, the same for every attempt of a delivery, and
`x-durablehooks-attempt`, its number.

Acme (`e2e/acme.ts`) stands in for the outside world: it receives
deliveries at `/hooks/<name>`, and sends webhooks as Stripe or GitHub would.
It prints how to drive it with `curl` when it starts; see
[e2e/README.md](e2e/README.md).

After `dh use local`, `dh` talks to the local stack and its local
environment; told nothing, it goes to the hosted service. The local stack
runs with sign-in off. `dh send` posts to the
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
bun dh send stripe           # posts to where the API says ingest is
bun dh keys create ci        # prints the key's secret, once
bun dh --local requests list # the local stack, for one command
bun dh use local             # the local stack until `bun dh use <environment>`
bun dh listen                # sends this environment's via: "listen" deliveries
                             # to your machine, until Ctrl-C
```

`dh login` opens a page where you sign in, or create your account the first
time, and approve the code the terminal shows. Without a browser, open the
address it prints anywhere. The first login creates a workspace, Personal,
with an environment, production, and selects it; `dh use` chooses another.
After that, commands need no flags, and each one that changes something
says which environment it acted on. `dh logout` ends the session.

The API says where its ingest Worker is served, so `dh send` needs no
address of ingest's, and `dh apply`, `dh routing` and `dh use` print whole
addresses to post to.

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

A destination with `via: "listen"` is sent by the machine running
`dh listen`, from there, so its `url` is an address on that machine:

```ts
app: { url: "http://localhost:3000/webhooks/stripe", via: "listen" },
```

`dh listen` prints a line for each delivery once the environment has
recorded it (`--json` for the outcome it reported). A webhook sent while
nobody is listening waits up to an hour for a machine, then fails as
unreachable. `dh listen` sends only to its own machine (`localhost`,
`127.0.0.0/8`, `[::1]`) unless started with `--allow-host <host>`: the URL
comes from routing anyone in the environment can change. Give `dh` the API
Worker's address, not the site's: the relay's socket is not passed on by the
web Worker.

## Where it is going

The dashboard pushed live over the relay's socket, then trace views and
outbound webhooks.
The plan and the reasoning behind the architecture are in
[docs/definition.md](docs/definition.md); the relay's design is in
[docs/relay.md](docs/relay.md).

## Licence

[Apache-2.0](LICENSE)
