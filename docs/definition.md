# Durablehooks: project definition

Agreed on 2026-11-26, before the first line of product code. This is the
reference for what Durablehooks is and why it is shaped the way it is. Change
it in the same pull request as any change that contradicts it.

## What it is

Durablehooks is a webhook platform built natively on Cloudflare: it receives
webhooks, stores them, routes them and delivers them. Retries and replay come
next. It runs whole on your own machine for development, and as a hosted
service for real traffic.

It is built first for its author's own use, and is open source under
Apache-2.0.

## Product decisions

| Decision            | Choice                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Direction           | Inbound webhooks first. Outbound sending is designed for and built later.                                                                                                                                                                                                                                                                                                                                                                                  |
| Response to senders | Acknowledge, then forward. A configurable static response per source comes later; passing the destination's real response through does not exist yet.                                                                                                                                                                                                                                                                                                      |
| Delivery guarantee  | No ordering guarantee. Retries mean a receiver can see a webhook more than once.                                                                                                                                                                                                                                                                                                                                                                           |
| User code           | None in v1. Filter rules only.                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Agents              | API-first: every capability is in one API contract, the CLI can print JSON, and an MCP server is derived from the contract later. Agents as destinations are not part of this.                                                                                                                                                                                                                                                                             |
| Tenancy             | Workspaces and environments. A workspace maps to a Better Auth organization. Sign-in and teams are part of the foundation of the hosted service.                                                                                                                                                                                                                                                                                                           |
| Deployment          | One codebase, two modes: self-host with `alchemy deploy` into your own Cloudflare account (one workspace), and the multi-tenant hosted service.                                                                                                                                                                                                                                                                                                            |
| Local               | `bun run dev` runs the whole stack on your machine. Local is the only file-managed environment: `dh apply` makes the config file its routing. Hosted environments are managed in the dashboard and relay to linked local projects.                                                                                                                                                                                                                         |
| Local config file   | A TypeScript file, `durablehooks.config.ts`, kept to the bare minimum: destinations and connections. It is checked by its types while written and by Schema when applied. It grows only when a milestone needs it to.                                                                                                                                                                                                                                      |
| Payload bodies      | Stored in the environment's SQLite, capped at 5 MiB. A scheduled job that moves old data to cold storage is the planned follow-up.                                                                                                                                                                                                                                                                                                                         |
| Licence             | Apache-2.0, everything open.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Sign-in             | Email and password on day one, through Better Auth. More methods are added later.                                                                                                                                                                                                                                                                                                                                                                          |
| Sign-up             | Closed. Only addresses on an allowlist can create an account. The list is deployment configuration, never in the repository.                                                                                                                                                                                                                                                                                                                               |
| CLI sign-in         | `dh login` signs in through the browser with OAuth device authorization (RFC 8628), using Better Auth's own plugin. It prints the address and the code as well as opening the browser, so it works on a machine without one. Programs and CI use API keys.                                                                                                                                                                                                 |
| CLI target          | After `dh login`, plain commands act on the hosted environment it selected, with no flags or exports. `--local` goes to the local stack for one command; `dh use local` or `dh logout` goes back to it. A command that changes something says on stderr which environment and API it acted on.                                                                                                                                                             |
| First login         | An account in no workspace gets a workspace, "Personal", with an environment, "production", and it is selected.                                                                                                                                                                                                                                                                                                                                            |
| `dh signup`         | Removed, with signing in by password in the terminal. Accounts are created on the `/device` page, under the same allowlist.                                                                                                                                                                                                                                                                                                                                |
| Sessions            | Last 30 days, and each day a session is used starts its 30 days again, so a terminal that is used stays signed in.                                                                                                                                                                                                                                                                                                                                         |
| The `/device` page  | Where a person approves `dh login`. One self-contained page served by the API Worker, a stopgap until the dashboard replaces it in milestone 3b.                                                                                                                                                                                                                                                                                                           |
| Ingest address      | `/in/<slug>/<source>`, where the slug is a short random name given to the environment when it is created. An address that names no environment is refused and stores nothing.                                                                                                                                                                                                                                                                              |
| API keys            | A key works in one environment.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Hosted routing      | Read-only in the dashboard at first; `dh apply` with an API key sets it. Editing in the dashboard follows.                                                                                                                                                                                                                                                                                                                                                 |
| Dashboard           | A single-page app served by a Worker, on the same API contract as the CLI. The same app runs against the local stack with sign-in off. Its look is fixed by `docs/mockups/dashboard.html`.                                                                                                                                                                                                                                                                 |
| Public site         | One Worker, `apps/web`, serves the public pages and later the dashboard under `/app`, on one origin. The pages are static HTML built once, with no client framework; their look is fixed by `docs/mockups/marketing.html`.                                                                                                                                                                                                                                 |
| First deploy        | The `workers.dev` addresses of the owner's Cloudflare account, signed in to with `alchemy profile edit --add Cloudflare`.                                                                                                                                                                                                                                                                                                                                  |
| Custom domain       | Optional, set when deploying with `DURABLEHOOKS_DOMAIN`. The site is served at the domain itself, with `www.` redirecting to it; the API, sign-in and `/device` at `api.<domain>`; ingest at `in.<domain>`. Every Worker keeps its `workers.dev` address too. The domain's zone must be in the account being deployed to: Cloudflare attaches a custom domain only from the Worker's own account.                                                          |
| Delivery timeout    | A destination may say how long it has to answer, `timeoutSeconds`: a whole number from 1 to 30, 30 when absent, in the config file and the API alike. A delivery keeps the timeout it was created with, as it keeps its URL. 30 is the ceiling because a claim lasts 90 seconds.                                                                                                                                                                           |
| Destinations        | Public addresses only: reserved IPv4 and IPv6 blocks, `localhost`, names under `.localhost`, `.local`, `.internal` or `.home.arpa`, and one-label names are refused. `DURABLEHOOKS_ALLOW_PRIVATE_DESTINATIONS` opens it: `all`, or `host` and `host:port` exceptions. Unset, as on `prod`, is the default. Checked at apply (422) and before each send. A redirect is never followed, on any stack.                                                        |
| Transient failures  | The control database's adapter sends a statement again after a failure that passes on its own: refused (busy, overloaded) for any statement, outcome unknown (connection lost, database reset) only for a read. Five more tries over about a second, jittered. Better Auth's statements get the same, through the binding it is given. What is left is a 503 with `Retry-After`, never a 500; `dh` asks again on a 503 when the request is safe to repeat. |

## Architecture

**State lives at the edge, one database per environment.** Each environment
is one Durable Object whose SQLite holds that environment's config, requests,
deliveries and attempts. A sender's webhook is written in the object that
owns it and acknowledged from there, with no round trip to a central
database.

| Piece              | Role                                                                                                                                                                                                                                                       |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Environment object | One per environment. Owns the environment's database. Everything that reads or writes the environment's data goes through it.                                                                                                                              |
| Ingest Worker      | The public endpoint. Finds the environment from the address in the URL, hands the request to its object, answers once it is stored.                                                                                                                        |
| API Worker         | Serves the management API contract and sign-in. Checks who is asking, then asks environment objects for webhook data and the control database for everything else.                                                                                         |
| Control database   | One D1 database. Holds accounts, sessions, workspaces and members (Better Auth's tables), the directory of environments, and API keys. The API Worker reads and writes it; the ingest Worker reads the directory to find the environment an address names. |
| Dispatch queue     | Carries one message per delivery from an environment to the dispatcher.                                                                                                                                                                                    |
| Dispatcher Worker  | Takes deliveries off the queue, sends each one, and reports the attempt back to the environment. Objects decide and record; they never send HTTP themselves, because an invocation may hold only six outgoing connections.                                 |
| R2 (later)         | Cold storage for old payloads.                                                                                                                                                                                                                             |

Tenancy follows from this. Creating a workspace writes rows to the control
plane; an environment's object comes into existence the first time it is
called. Another tenant's rows are not in the database being queried.

### Code shape

A domain-driven core behind a thin hexagonal boundary, in native Effect. A
port is an Effect service; an adapter is a Layer.

```
apps/        thin deployables: wiring only
contexts/    bounded contexts: pure domain and use cases
adapters/    implementations of the contexts' ports
packages/    shared primitives and contracts
```

Dependencies point inward: apps depend on adapters, adapters on contexts,
contexts on `packages/kernel`. Two guards enforce it: isolated installs (a
package can import only what it declares) and a lint rule on import paths.

### Rules that keep the scale exits open

These hold from the first table onward.

1. **An aggregate boundary is a shard boundary.** A request and the
   deliveries routing gives it are written together, because they are born
   together and would move together. After that, each delivery changes on
   its own, with its change-log rows.
2. **Identifiers are global and sort by time,** and every row carries its
   environment (and its workspace, once workspaces exist).
3. **Every list query is indexed, paged and bounded.** Reads share the
   object's one thread with ingest.
4. **Every database keeps a change log,** written in the same transaction as
   the change. Queues, analytics or another store can be attached to it later
   without touching the core. A dispatcher's claim on a delivery is the one
   write that is not logged: it is a lock, and it ends in an attempt, which
   is.
5. **Schema changes only add.** Each database migrates itself when it is next
   opened; there is no moment when all of them can be changed at once.
6. **Ingest, dispatch and scheduling sit behind ports.**

### Known limits, and the way out of each

| Limit                                                   | Way out                                                              |
| ------------------------------------------------------- | -------------------------------------------------------------------- |
| 10 GB of storage per object                             | Retention, then history rolled into one object per time period.      |
| About 1,000 requests a second per object, on one thread | A queue in front of ingest, then splitting an environment by source. |
| Six outgoing connections per invocation                 | Queue consumers send; objects never do.                              |
| An object stays where it was first called               | A location hint when the environment is created.                     |
| No SQL across environments                              | A feed from the change logs into an analytics store.                 |

## Stack

| Piece                      | Choice                                                                                                                                                                                                          |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Language and runtime       | Effect 4, on Workers and Durable Objects                                                                                                                                                                        |
| Infrastructure and deploys | Alchemy v2, for infrastructure only. Not `@alchemy.run/domain`.                                                                                                                                                 |
| Persistence                | Drizzle on Durable Object SQLite; D1 for the control plane                                                                                                                                                      |
| Sign-in                    | Better Auth                                                                                                                                                                                                     |
| Dashboard                  | Effect UI: `@effect/ui` and `@effect/ui-kit` from the `Effect-TS/ui` repository. They are experimental and not on npm, so they are installed from that repository's pkg.pr.new snapshots, pinned to one commit. |
| Tooling                    | Bun alone: workspaces, `bun check`, `bun lint`, `bun fmt`, `bun test`                                                                                                                                           |

Two choices were considered and rejected: `@alchemy.run/domain` (an
event-sourced framework, too opinionated about read data for a production
service) and Postgres as the primary store (every write would leave the
edge).

## Observability

- OTLP is the primary exporter. Cloudflare's native tracer cannot continue a
  trace from an incoming parent, which this design needs.
- Trace context is carried by hand across queues and stored rows: it is saved
  on a delivery and sent in every message.
- One trace per attempt, linked to the ingest trace.
- The product's delivery views are rendered from the environment's own
  tables, never from a tracing vendor.

## Milestones

Each ends in something that runs.

1. **Receive a webhook, end to end, locally.** Done.
2. **Forward and record.** Done: a config file states the routing, a
   received webhook becomes one delivery per connected destination, the
   dispatcher sends each once, and the attempt is recorded.
3. Hosted shell, in two halves.
   - **3a, a private hosted deploy.** Built, not yet deployed: sign-in with
     closed sign-up, workspaces, the directory of environments, API keys
     scoped to one environment, every API endpoint behind authentication,
     ingest by slug, the CLI commands for all of it, and `dh login` through
     the browser.
   - 3b, the dashboard: the screens in `docs/mockups/dashboard.html`, on
     Effect UI, running against the hosted API and against the local stack.
4. Hosted ingest and delivery: retries with backoff, and replay. The sweep
   that re-queues deliveries left pending is done, ahead of the rest: an
   environment wakes itself with its object's alarm, and retries will use
   the same wake-up.
5. Dashboard with live deliveries.
6. Cloud link and tunnel.
7. Trace views, then outbound.

## Known gaps

- **A delivery can be sent twice.** Delivery is at least once. A dispatcher
  that sends and then stops before reporting leaves the delivery pending,
  and the sweep queues it again when its claim lapses, 90 seconds later.
  Destinations can tell a repeat by the `x-durablehooks-delivery-id` header.
- **A lost message costs 30 seconds.** A pending delivery is queued again 30
  seconds after it was created, then at doubling intervals up to 15
  minutes. The local queue simulator drops a message sent before the
  dispatcher has registered, so this delay can be seen on a webhook sent in
  the first seconds of `bun run dev`.
- **The local stack is open.** `bun run dev` runs with sign-in off: every
  request may do everything, and any well-formed environment identifier
  creates an environment on first use. A stack must never be deployed that
  way.
- **Only `prod` is deployed, and only from `main`.** A merge deploys it once
  the tests pass, with its state in Cloudflare's state store. There is no
  staging stage and no preview per pull request, so a fault the local
  simulators cannot show (a binding, a migration path, D1 or the queue
  behaving as they do on Cloudflare) is first seen in `prod`.
- **Sign-in is not atomic on D1.** Better Auth writes a sign-up's user and
  its session as separate statements, so a sign-up whose session could not
  be written answers 503 and leaves the account made: trying again says it
  exists, and signing in works. Its sign-out reports success even when the
  session could not be deleted, and its session list and revoke endpoints
  answer a failed statement with 500. Retries make each of these rare; none
  is ours to fix without changing Better Auth.
- **The control database has no change log,** unlike an environment's. D1
  cannot hold a transaction open, so a change and its log row would need a
  batch.
- **A CLI session can do whatever its person can.** The token `dh login`
  keeps in `credentials.json` (readable only by its owner) is an ordinary
  session, valid for 30 days from when it was last used. `dh logout` ends it
  on the server.
- **Sign-in has no email.** Addresses are not verified and a password cannot
  be reset, which is acceptable only while sign-up is an allowlist.
- **Nothing limits sign-in attempts across isolates,** and the API sends no
  CORS headers yet. Both are needed before a browser dashboard and before
  sign-up opens.
- **A new environment can take ten seconds to accept webhooks** in an
  isolate that was asked for its slug before it existed, because misses are
  remembered that long.
- **No telemetry exporter is wired.** Use cases and adapters are named spans,
  and a delivery carries `traceparent` to its destination, but traces are not
  exported anywhere yet.
- **The API does not say where its ingest is.** `dh send` and the
  addresses `dh apply` and `dh routing` print know the local stack's ingest,
  and a hosted one's only from `--ingest-url` (or
  `DURABLEHOOKS_INGEST_URL`). The API should give the ingest base URL, so a
  signed-in `dh` needs nothing more.
- **`dh tail` asks rather than listens.** It polls the list endpoints, once
  a second by default, and follows each delivery it saw pending with a call
  of its own until it settles. A stream from the environment's object (the
  same one milestone 5's dashboard needs) would replace both.
- **A destination is checked by its URL alone.** A stack sends only to
  public addresses unless `DURABLEHOOKS_ALLOW_PRIVATE_DESTINATIONS` says
  otherwise, checked when routing is applied and again before each send, and
  redirects are never followed. What stays open:
  - A name that resolves to a private address. A Worker cannot resolve a
    name before `fetch`, so only literal addresses and reserved names are
    refused. On Cloudflare the dispatcher runs on Cloudflare's network,
    where a private address leads to nothing of ours and there is no
    metadata service. Cloudflare documents that a Worker's outbound sockets
    cannot reach `localhost` or private addresses, and that a subrequest to
    a Cloudflare-owned address is refused (error 1024), but documents no
    such rule for `fetch` to a private address. A stack hosted anywhere else,
    such as workerd on a private network, has only the literal check.
  - A destination at one of our own public addresses, such as an
    environment's own ingest address, which would loop. It is not checked.
  - Any port is allowed.
  - Routing stored before the restriction is not checked again when a stack
    is deployed. A private destination already stored stays in the routing,
    and each delivery to it is refused when it would be sent.

## Open questions

- How a packaged `dh` hosts a local environment without a checkout of this
  repository: the same Workers through an embedded local runtime, or a plain
  process on a SQLite file. Local development runs on `alchemy dev` until
  packaging gets a milestone of its own.
- Which providers get the first presets.
