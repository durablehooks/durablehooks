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

| Decision             | Choice                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Direction            | Inbound webhooks first. Outbound sending is designed for and built later.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Response to senders  | Acknowledge, then forward. A configurable static response per source comes later; passing the destination's real response through does not exist yet.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Delivery guarantee   | No ordering guarantee. Retries mean a receiver can see a webhook more than once.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| User code            | None in v1. Filter rules only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Agents               | API-first: every capability is in one API contract, the CLI can print JSON, and an MCP server is derived from the contract later. Agents as destinations are not part of this.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Tenancy              | Workspaces and environments. A workspace maps to a Better Auth organization. Sign-in and teams are part of the foundation of the hosted service.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Deployment           | One codebase, two modes: self-host with `alchemy deploy` into your own Cloudflare account (one workspace), and the multi-tenant hosted service.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Local                | `bun run dev` runs the whole stack on your machine. Local is the only file-managed environment: `dh apply` makes the config file its routing. Hosted environments are managed in the dashboard and relay to linked local projects.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Local development    | Against a hosted environment, through a relay, not a tunnel to a laptop's data. A provider cannot post to localhost, so a webhook under development lands in a hosted environment, and `dh listen` holds a connection to that environment's object, which hands its deliveries down to the developer's machine. The data is already hosted, so the dashboard shows local development with nothing special. A second way in, the hosted dashboard reading a machine's own data through a tunnel, was considered and rejected: every read would cross the tunnel, the environment would vanish when the lid closes, and a provider still could not reach it.                                                                                                                                                                                      |
| Local config file    | A TypeScript file, `durablehooks.config.ts`, kept to the bare minimum: destinations and connections. It is checked by its types while written and by Schema when applied. It grows only when a milestone needs it to.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Payload bodies       | Stored in the environment's SQLite, capped at 5 MiB. A scheduled job that moves old data to cold storage is the planned follow-up.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Licence              | Apache-2.0, everything open.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Sign-in              | Email and password for the first version, through Better Auth. More methods are added later.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Passkeys             | Not in the first version. They come once the dashboard is on its own domain: a passkey belongs to the hostname it was made on, so one made on a `workers.dev` address would stop working at the move. Then a person adds one from their account settings and signs in with either it or their password; the password stays as the way back in until sign-in has email.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Sign-up              | Closed. Only an allowed address can create an account: one on the deployment's list (`DURABLEHOOKS_SIGNUP_ALLOWLIST`, never in the repository), which is how the first person gets in, or one an operator added in the control plane, kept in the control database's `sign_up_allowlist`, which needs no deploy. The configured list cannot be changed from the control plane. If the table cannot be read, sign-up fails as unavailable (503), never open. Taking an address back stops it signing up and does nothing to an account already made with it.                                                                                                                                                                                                                                                                                     |
| CLI sign-in          | `dh login` signs in through the browser with OAuth device authorization (RFC 8628), using Better Auth's own plugin. It prints the address and the code as well as opening the browser, so it works on a machine without one. Programs and CI use API keys.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| CLI target           | After `dh login`, plain commands act on the hosted environment it selected, with no flags or exports. `--local` goes to the local stack for one command; `dh use local` or `dh logout` goes back to it. A command that changes something says on stderr which environment and API it acted on.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| First login          | An account in no workspace gets a workspace, "Personal", with an environment, "production", and it is selected.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `dh signup`          | Removed, with signing in by password in the terminal. Accounts are created on the `/device` page, under the same allowlist.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Sessions             | Last 30 days, and each day a session is used starts its 30 days again, so a terminal that is used stays signed in.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| The `/device` page   | Where a person approves `dh login`. It is a screen of the dashboard, `/app/device` on the web Worker's origin. The address `dh` prints is the API's `/device`, which sends whoever opens it on to that screen with the code.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Ingest address       | `/in/<slug>/<source>`, where the slug is a short random name given to the environment when it is created. An address that names no environment is refused and stores nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| API keys             | A key works in one environment.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Hosted routing       | Read-only in the dashboard at first; `dh apply` with an API key sets it. Editing in the dashboard follows.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Dashboard            | A single-page app, `apps/web/src/app`, served by the web Worker under `/app`, on the same API contract as the CLI. The same app runs against the local stack with sign-in off. Its look is fixed by `docs/mockups/dashboard.html`. What narrows a list is in the address, so a link shows the same list. A list is "Live" by asking again every few seconds while it is shown, until an environment can push.                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| One origin           | Everything a browser opens is on the web Worker's origin: the site, the dashboard, and the API and sign-in, which that Worker passes on to the API Worker over a service binding (`/v1`, `/api/auth`). So the session cookie is that origin's own, the dashboard connects to nothing else, and the API needs no CORS. `dh` and programs go on calling the API's own address.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Counts               | An environment counts what it receives and what its deliveries come to in five-minute slots, by source and destination, in the same transaction as the change counted. An overview of an hour, a day or a week reads those rows and never the requests. Response times are sorted into fixed duration buckets, and a percentile is read off them, accurate to one bucket.                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Public site          | Pages in `apps/web/src/site`, written as Effect UI components and rendered to HTML by the web Worker, once per isolate. A browser is sent markup and the shared stylesheet and no script: the pages do not come alive, so there is nothing to hydrate. Their look is fixed by `docs/mockups/marketing.html`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| One web module       | The site and the dashboard are one package, `apps/web`, on one framework, with one component library (`src/ui`), one set of design tokens and one stylesheet. They were two apps on two architectures, a string-templated site and an Effect UI dashboard with a stylesheet each, and every shared thing (the mark, a button, a colour) existed twice and drifted. The site still ships none of the dashboard's code and the dashboard none of the site's: the import rules keep them apart, and only the library is shared.                                                                                                                                                                                                                                                                                                                    |
| Component library    | Presentational components in `apps/web/src/ui`, one file each. The ones with behaviour (button, input, menu, select, tabs, alert dialog) are `@effect/ui-kit`'s headless components with a look, taken from effectcn, which publishes them to be copied and owned as shadcn/ui does for React. Adopted, not rebuilt: the kit gets keyboard, focus and placement right, and effectcn's token names are shadcn's, so the design lint understands them. effectcn has no CLI and covers no cards, tables or badges, so the rest (card, table, badge, status, stat, chart, page frame and the like) is written here to the same conventions. effectcn states no licence beyond "copy it and own it"; `NOTICE` records where the files came from.                                                                                                     |
| Styling              | Tailwind CSS v4, built by Bun with `bun-plugin-tailwind`, no Vite. Its palette is switched off and replaced by the tokens of `styles/tokens.css`, which carry the mockups' values under shadcn's names, with a dark value for each. `@shadcn/lint` runs inside `bun lint` and fails on a raw colour, an arbitrary value, an unknown class or a class built at run time; a rule of our own requires every class to be written through `cn(...)`, which is where that linter reads them, since it does not read Effect UI's `.class()`.                                                                                                                                                                                                                                                                                                           |
| Dashboard devtools   | Effect UI's devtools, in development only. `bun run dev` builds the dashboard with their panel, and `bun run devtools` runs their MCP server, so a person and an agent read the same message log, Models and query results of the running app. An agent may act on a screen only when the server is started with `dispatch` (`bun run devtools:dispatch`), since what it sends runs for real. Nothing of them is deployed: the switch (`DURABLEHOOKS_DEVTOOLS`) is refused outside `alchemy dev`, and the bundle and content security policy are the production ones without it. A secret is `Schema.Redacted` wherever the log would carry it, so the devtools show a placeholder.                                                                                                                                                             |
| First deploy         | The `workers.dev` addresses of the owner's Cloudflare account, signed in to with `alchemy profile edit --add Cloudflare`. `prod`'s Workers are named `www`, `api`, `in` and `admin`, from the stage, so it is served at `www.durablehooks.workers.dev`, `api.`, `in.` and `admin.` until it has a domain. Every other stage keeps the names Alchemy derives, so stages in one account never collide.                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Custom domain        | Optional, set when deploying with `DURABLEHOOKS_DOMAIN`. The site is served at the domain itself, with `www.` redirecting to it; the API, sign-in and `/device` at `api.<domain>`; ingest at `in.<domain>`; the control plane at `admin.<domain>`. Every Worker keeps its `workers.dev` address too. The domain's zone must be in the account being deployed to: Cloudflare attaches a custom domain only from the Worker's own account.                                                                                                                                                                                                                                                                                                                                                                                                        |
| Worker addresses     | Never stated by hand. The stack (`alchemy.run.ts`) gives the API Worker the web Worker's `url` (the one origin sign-in trusts, and where `/device` sends people) and the ingest Worker's, as bindings of the `url` Alchemy reports: the custom domain when there is one, else `workers.dev`, else the local server. The API says where ingest is (`GET /v1/addresses`), and `dh` and the dashboard both ask it, so a hosted `dh send` needs no flag and every address shown to post to is whole. The API Worker's own address, Better Auth's base URL, is `Cloudflare.Worker.URL`. The web Worker binds the API Worker too, a cycle Alchemy resolves by pre-creating both. A request's own headers are never asked where anything is.                                                                                                           |
| Delivery timeout     | A destination may say how long it has to answer, `timeoutSeconds`: a whole number from 1 to 30, 30 when absent, in the config file and the API alike. A delivery keeps the timeout it was created with, as it keeps its URL. 30 is the ceiling because a claim lasts 90 seconds.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Via `dh listen`      | A destination may say `via: "listen"` in the config file: the machine running `dh listen` sends to its URL, from where it is, instead of the dispatcher. Such a delivery waits, pending, for up to an hour after it was created for a machine to take it, and then fails as `Unreachable`. The machine sends only to itself unless started with `--allow-host`, because anyone with access to the environment can change its routing. The design is in `docs/relay.md`.                                                                                                                                                                                                                                                                                                                                                                         |
| Transient failures   | The control database's adapter sends a statement again after a failure that passes on its own: refused (busy, overloaded) for any statement, outcome unknown (connection lost, database reset) only for a read. Five more tries over about a second, jittered. Better Auth's statements get the same, through the binding it is given. What is left is a 503 with `Retry-After`, never a 500; `dh` asks again on a 503 when the request is safe to repeat.                                                                                                                                                                                                                                                                                                                                                                                      |
| Control plane        | Whoever runs the hosted service works in its own Worker, `apps/admin`, on its own origin (`admin.<domain>`, `admin` on `workers.dev`), with its own `HttpApi` (`AdminApi`) and its own binding to the control database. Its API is not in the public API Worker, which tenants reach, and the web Worker's forwarder cannot reach it, so a fault in either cannot expose it, and its cookie belongs to its origin alone. It passes only sign-in, sign-out and the session on to the API Worker, and reads the session from the `Cookie` header only, so a bearer token does nothing there, and a browser never sends it another origin's cookie. A request that changes something must carry its own origin. It serves no pages yet.                                                                                                            |
| Operators            | From deployment configuration only: `DURABLEHOOKS_OPERATORS`, addresses separated by commas, read like the sign-up allowlist. An operator is whoever holds the account with a listed address; nothing in the database or a screen can make anyone one, and the list is checked on every request. Unset means nobody. A sign-in on the admin origin for any other address is answered as a wrong password and never passed on, so the door says nothing about who is an operator.                                                                                                                                                                                                                                                                                                                                                                |
| Operator log         | Every action in the control plane, and every sign-in to it, is a row in the control database's `operator_log`: when, which operator, what was done and to what (a kind and an identifier), the reason given, and how it ended. An action is recorded before it is done and ended after; D1 cannot make them one write, so a failure of the first stops the action, and a failure of the second leaves its row `started`. An operator is never shown a tenant's webhook bodies or headers, and none goes in the log.                                                                                                                                                                                                                                                                                                                             |
| Disabling an account | By refusing new sessions and ending old ones. The control plane writes the account to `disabled_accounts`, then deletes its sessions, in that order, so a sign-in between the two is ended by the second. Better Auth refuses a new session to a disabled account in its `session.create.before` hook, which a password sign-in and `dh login`'s device flow both go through, with a 403 (`ACCOUNT_DISABLED`). Better Auth caches no session in a cookie here, so a deleted one stops working with the next request, and no request path checks per request. An API key is untouched: keys belong to environments, not people. An operator's account (any address on the list) cannot be disabled from the control plane. A reason is required to disable or enable.                                                                            |
| What operators see   | The owner's decision, not a default: never a tenant's webhook bodies or headers. Of an environment's data, only identifiers, times, a source's name, a delivery's status and number of attempts, the last attempt's response status, duration and kind of failure, its counts over a window, whether a machine is listening (not which, nor whose), and of a destination only the host of its URL, never its path or query, which can be credentials. The admin contract has its own Schemas for these, and the admin Worker copies each field into them from what the environment's object answers; the public API's types are not passed through. Of a person, their account, workspaces and sessions (when made and ending, and the user agent), never a session's token; of a key, what its owners see in a list, never its secret or hash. |

## Architecture

**State lives at the edge, one database per environment.** Each environment
is one Durable Object whose SQLite holds that environment's config, requests,
deliveries and attempts. A sender's webhook is written in the object that
owns it and acknowledged from there, with no round trip to a central
database.

| Piece              | Role                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Environment object | One per environment. Owns the environment's database. Everything that reads or writes the environment's data goes through it.                                                                                                                                                                                                                                                                                                                                                       |
| Ingest Worker      | The public endpoint. Finds the environment from the address in the URL, hands the request to its object, answers once it is stored.                                                                                                                                                                                                                                                                                                                                                 |
| Web Worker         | The one origin a browser opens: the public site, which it renders; the dashboard's one document; the stylesheet and script, as static files; and the API's and sign-in's paths, which it passes on to the API Worker.                                                                                                                                                                                                                                                               |
| API Worker         | Serves the management API contract and sign-in. Checks who is asking, then asks environment objects for webhook data and the control database for everything else.                                                                                                                                                                                                                                                                                                                  |
| Admin Worker       | The control plane, for whoever runs the hosted service, on its own origin. Serves the admin API to operators, passes their sign-in on to the API Worker, and keeps the operator log in the control database. Reads accounts and the directory from the control database, asks environment objects for their counts and newest deliveries, and narrows what they answer to what an operator may see.                                                                                 |
| Control database   | One D1 database. Holds accounts, sessions, workspaces and members (Better Auth's tables), the directory of environments, API keys, the operator log, the addresses operators allowed to sign up and the accounts they disabled. The API Worker reads and writes it; the ingest Worker reads the directory to find the environment an address names; the admin Worker writes and reads the operator log, who may sign up and which accounts are disabled, and reads everything else. |
| Dispatch queue     | Carries one message per delivery from an environment to the dispatcher.                                                                                                                                                                                                                                                                                                                                                                                                             |
| Dispatcher Worker  | Takes deliveries off the queue, sends each one, and reports the attempt back to the environment. Objects decide and record; they never send HTTP themselves, because an invocation may hold only six outgoing connections.                                                                                                                                                                                                                                                          |
| R2 (later)         | Cold storage for old payloads.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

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

| Piece                      | Choice                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Language and runtime       | Effect 4, on Workers and Durable Objects                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Infrastructure and deploys | Alchemy v2, for infrastructure only. Not `@alchemy.run/domain`.                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Persistence                | Drizzle on Durable Object SQLite; D1 for the control plane                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Sign-in                    | Better Auth                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Site and dashboard         | Effect UI: `@effect/ui` and the headless `@effect/ui-kit` from the `Effect-TS/ui` repository. The dashboard is bundled for the browser by `bun build`; the site is rendered in the Worker. Both packages are experimental and not on npm, so they are installed from that repository's pkg.pr.new snapshot of one commit, pinned in the workspace catalog. They move fast, and the pin is the newest commit when it is set: that pace is accepted. Tailwind CSS v4 for styles, `@shadcn/lint` for the design rules. |
| Tooling                    | Bun alone: workspaces, `bun check`, `bun lint`, `bun fmt`, `bun test`                                                                                                                                                                                                                                                                                                                                                                                                                                               |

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
   - **3b, the dashboard.** Built, not yet deployed: the screens in
     `docs/mockups/dashboard.html`, on Effect UI, running against the hosted
     API and against the local stack. Overview, requests, a request with
     its deliveries and attempts, deliveries, connections (read-only),
     settings with members, API keys and environments, sign-in and sign-up,
     and approving `dh login`. Behind it, lists narrowed by source, state
     and time, a request's deliveries, and an environment's counts, in the
     API and `dh` alike. Left for the milestones they belong to: replay,
     push in place of asking again, the linked machine in the environment
     menu, and a trace link. Not built: inviting a member (sign-in has no
     email), sign-in with GitHub or Google, editing routing, and search by
     path or header. The site and the dashboard were then made one
     module, `apps/web`, on one component library and one stylesheet (see
     "One web module").
4. **The link.** Built, not yet deployed: a hosted environment relays to a
   developer's machine through `dh listen` (see "Local development"), over
   a hibernatable WebSocket to the environment's object, through the API
   Worker. A destination says `via: "listen"`; the machine asks for the
   oldest delivery waiting for it, sends it with the dispatcher's own
   sender, and reports the attempt; `dh listener` says who is listening.
   Moved ahead of retries, because it is how a webhook under development
   reaches localhost at all. Left for later: the linked machine in the
   dashboard and in the list of environments, which needs the directory to
   record it.
5. Hosted ingest and delivery: retries with backoff, and replay. The sweep
   that re-queues deliveries left pending is done, ahead of the rest: an
   environment wakes itself with its object's alarm, and retries will use
   the same wake-up.
6. Dashboard with live deliveries: pushed, over the connection the link
   gave the environment object.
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
- **An operator is whoever holds the account with a listed address.**
  Addresses are not verified, so the list is only as strong as sign-up:
  acceptable only while sign-up is an allowlist, and an operator's address
  must never be one that someone else could sign up with.
- **Sign-in to the control plane is not rate-limited either,** and a
  wrong password for an operator's address takes the time Better Auth's
  hashing takes, while any other address is answered at once. The answers
  are identical; their timing is not.
- **A disabled person's workspaces carry on.** Disabling stops the person
  signing in, nothing else: their environments keep receiving and
  delivering webhooks, and their API keys keep working until revoked one
  by one. Suspending an environment is the next slice.
- **A sign-in can slip past a disable.** If its check runs just before the
  account's row is written and its session is stored just after the
  sessions are deleted, that one session survives. Disabling again ends it.
- **Last active is accurate to a day.** It is when the newest session was
  last brought up to date, which Better Auth does at most once a day, and
  it is empty once a person's sessions are ended.
- **Nothing stands in front of the admin Worker.** Cloudflare Access is
  the intended next layer, so that only the operators' own devices reach
  the origin at all. It is not set up.
- **An operator's cookie is not extended by the admin API.** The admin
  Worker reads the session for each request and keeps none of the cookies
  that reading returns, so a session used only through the admin API ends
  30 days after sign-in in the browser, however often it is used. A page
  that asks `/api/auth/get-session` itself is given the new cookie.
- **Nothing limits sign-in attempts across isolates.** It is needed before
  sign-up opens. The API sends no CORS headers and needs none: the
  dashboard calls it through its own origin.
- **The dashboard's lists are not pushed.** A screen asks again every five
  seconds while it is open, so a new webhook can take that long to show.
- **Counts begin with the migration that added them.** Requests stored
  before it are counted without a source, their deliveries without response
  times, and none of them can be listed by source.
- **A combined filter can read more rows than it shows.** Each list filter
  has an index of its own. Two at once use one index and check the other
  row by row, which is slow only when few rows match both.
- **The stylesheet and the dashboard's script are not named by their
  content.** The browser asks whether its copy is current on every load,
  and is told quickly, but it does ask. Being static files, they are also
  served without the security headers the Worker puts on a page.
- **The site is rendered in each isolate, not at build time.** The first
  request an isolate serves pays for it, a few milliseconds. `Render.ts`
  is the only module that would change if a build wrote the pages
  instead.
- **effectcn states no licence.** Its components are published to be
  copied and owned, and six files here began as its, but its site names no
  licence. `NOTICE` says where they came from.
- **Effect UI is experimental and moves fast.** The pin is one commit, and
  each bump may change its API. All of the dashboard's reads and writes go
  through the typed API client, so only its views depend on the framework.
- **A new environment can take ten seconds to accept webhooks** in an
  isolate that was asked for its slug before it existed, because misses are
  remembered that long.
- **No telemetry exporter is wired.** Use cases and adapters are named spans,
  and a delivery carries `traceparent` to its destination, but traces are not
  exported anywhere yet.
- **`dh tail` asks rather than listens.** It polls the list endpoints, once
  a second by default, and follows each delivery it saw pending with a call
  of its own until it settles. A stream from the environment's object (the
  same one milestone 5's dashboard needs) would replace both.
- **A destination can be any URL,** including private addresses. That is
  right for local development and must be restricted before hosting. When
  it is, a refused `localhost` URL is the moment to suggest `via: "listen"`.
- **A delivery through `dh listen` can be sent twice,** as through the
  dispatcher and for the same reasons; and a `Job` lost on the way down
  costs 90 seconds, the length of its claim.
- **A machine is believed.** The environment records the outcome a
  listener reports, as it records the dispatcher's. It stamps the
  attempt's time itself, and takes only outcomes for deliveries that go
  `via: "listen"`.
- **An open relay socket outlives a revoked credential** by up to an hour,
  the most a socket lives before its machine connects again and is checked
  again.
- **Presence can be up to 75 seconds stale** after a machine vanishes
  without closing, and offline says nothing about when it left.
- **The relay is unproven on Cloudflare.** Everything about it ran in the
  local runtime (workerd), which agreed with Cloudflare's documentation;
  only `prod` will show eviction, a deploy with sockets open, and frames of
  several megabytes there.

## Open questions

- How a packaged `dh` hosts a local environment without a checkout of this
  repository: the same Workers through an embedded local runtime, or a plain
  process on a SQLite file. Local development runs on `alchemy dev` until
  packaging gets a milestone of its own.
- Which providers get the first presets.
