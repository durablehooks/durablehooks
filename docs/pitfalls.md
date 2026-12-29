# Runtime and tooling constraints

Search this reference by subsystem or error. Paths start at the repository root. When a check replaces a warning, keep only the context needed to understand the failure.

## Workers and storage

- **A request never waits on work another request started.** workerd
  ties I/O to the request that began it, and cancels a request left
  waiting on another's as hung, within milliseconds; its sender sees a 500. Anything a Worker keeps for the isolate (built in its outer
  Effect) must not share work in flight: Effect's `Cache`, `Effect.cached`
  and a `Deferred` all make a second caller wait on the first's. Ingest's
  slug cache did this, and under a burst of webhooks most of them failed.
  Keep only finished answers, and let each request that misses do its own
  work, as `CachedOperatorList.ts` and the web Worker's `Kept.ts` do.
  `alchemy dev` and the tests do not enforce this. The
  `workers/no-shared-work` lint refuses the caches; look for a shared
  `Deferred` or fiber in review.
- **Values lose their class across the Worker and object boundary.** Results,
  and any argument that is more than strings and bytes, are sent as the JSON
  form of their Schema (`Schema.toCodecJson`): `EnvironmentCore` and
  `EnvironmentClient` do the encoding and decoding. Errors survive only if
  they are listed in `errors` on the `Environment` class.
- **A failed call to an object fails with Alchemy's `RpcCallError`,** which
  the declared types do not mention. `EnvironmentClient` renames it
  `EnvironmentUnreachable`, so it is visible in the types.
- **An object is reached only through `EnvironmentClient.make`.** It looks
  the object up in the EU jurisdiction (`apps/environment/src/Jurisdiction.ts`),
  where every environment's data is. The unrestricted namespace gives the
  same name a different, empty object, and nothing fails: never call
  `getByName` on it yourself. Local workerd has no jurisdictions, so a
  lookup that skips it still works in `alchemy dev` and every test.
- **`Schema.Record` with a branded or checked key drops entries whose key
  does not match.** It does not fail. Where a bad key must be an error, key
  the record by `Schema.String` and check the keys in a filter, as
  `RoutingDefinition` does.
- **Keep subscriber-aware Environment code during recovery.** Once an
  environment writes routing with subscriber generations, its stored
  definition uses a versioned wrapper. Pre-generation workers cannot read
  that routing, even after the last subscriber is removed. Rolling back
  only that worker can interrupt both receiving and sending in that
  environment. Roll forward with the generation-aware reader, dispatch
  and signing code. Keep the migration history, generation map and
  retired signing keys intact. Removing the wrapper would let old code
  deliver an earlier customer's payload to a replacement URL.
- **`Cloudflare.SqlMigrations` takes a path from the workspace root.** An
  absolute path differs between deploy time and run time, and the object
  starts without its migrations. Use `migrationsFromWorkspaceRoot`.
- **A file in `apps/` runs in two places:** in Bun while the stack is
  planned, and in workerd when a request arrives. The outer `Effect.gen` of a
  Worker or object runs in both; only the inner one has a request.
- **Do not use `Buffer` in code a Worker runs.** The schema's `bytes` column
  type exists for this reason.
- **The local queue drops a message sent before its consumer has
  registered.** A webhook sent before `alchemy dev` prints `Done` is
  delivered by the sweep 30 seconds later, not at once. Tests are safe:
  `deploy` returns after the consumer is registered.
- **SQLite uses a partial index only when it can see the condition, and
  even then may not.** The sweep's queries and a machine's `take` write
  `status = 'pending'` into the SQL: bound as a parameter, the condition
  cannot match the index. And with no statistics, which nothing gathers in
  an environment's database, the planner may prefer another index, so
  those queries, and the lists and counts narrowed to a delivery's state,
  also name their index with `INDEXED BY`
  (`adapters/sqlite/src/DeliveryRepositorySqlite.ts`), and
  `Migrations.test.ts` checks each one's plan. A new index can change the
  plan of a query that does not name its own.
- **A statement on a Durable Object's SQLite binds at most 100 values.**
  Past that workerd refuses it (`too many SQL variables`), and Bun's SQLite
  would not: a multi-row insert binds a value per column of every row (a
  delivery's is 20), an `IN (...)` list one per item. Write many rows with
  `BoundParameters.insertAll` (`adapters/sqlite/src/BoundParameters.ts`),
  inside the transaction you hold, and split a list with
  `BoundParameters.chunks`. `BunDatabase` refuses past the same limit, so
  a unit test given the most a use case allows catches a statement that
  would fail deployed. D1 has the same limit: a read by a list there sends
  the list as one JSON value (the next note).
- **D1 has no transactions and no `db.batch` in this Drizzle build.** Every
  method of a control-database repository is one statement. Do not call
  `db.transaction` there: it dies at runtime. The ledger
  (`LedgerRepositoryD1.ts`) writes a batch in several statements, each
  harmless to repeat, and passes a list as one JSON value read with
  `json_each`, never as a value per row, so no statement binds more than
  100; its tests' database refuses one that does (`usageSupport.ts`). The
  control database's reads by a list (`findMany`, `listByWorkspaces`) send
  theirs the same way.
- **The control database sends a statement again after a transient
  failure,** below Drizzle and Better Auth alike (`adapters/d1/src/RetryingD1.ts`).
  Which failures count, and which allow a write to be repeated, is decided
  in `TransientFailure.ts` and nowhere else; anything it does not recognise
  fails at once. A 503 from the API or ingest carries `Retry-After`, and
  `dh` asks again on a 503 only when the request is safe to repeat
  (`apps/cli/src/Unavailable.ts`). So the API answers 503 only when asking
  again could help (`apps/api/src/Unavailable.ts`): an object it could not
  reach, or a `PersistenceError` that `TransientFailure.isUnavailable`
  finds the control database behind. Any other store failure is a 500.

## Deployment and configuration

- **The cloud sends only to public addresses, except on a local stack.**
  `DURABLEHOOKS_DESTINATIONS` is `public` unless it says `any`, read in the
  outer Effect of the API Worker (which refuses such routing at apply and
  at connect, `InvalidDestination`) and the dispatcher (which refuses it again at
  send, for routing stored before). `bun run dev`, `test/integration/Lanes.ts`
  (`defaults`) and `e2e/support/LocalStack.ts` set `any`, since their receivers are on
  `localhost`, and `alchemy.run.ts` refuses `any` on a deployed stage. A
  new way to start a local stack must set it too, or its deliveries to
  `localhost` are refused. A destination `via: "listen"` is never checked
  by the cloud: `dh listen` decides for itself (`SendTo.ts`), and
  `adapters/http`, which it shares, knows nothing of the rule. Never
  follow a redirect in the sender: its target is not checked.
- **Billing is off unless a stack says so, and Free's allowance moves
  only locally.** `DURABLEHOOKS_BILLING` is off by default, and off with
  sign-in off whatever it says; read in the meter's outer Effect through
  `contexts/billing/src/domain/BillingSettings.ts`, where any other Worker
  that enforces a plan reads it too, never on its own.
  The API Worker and the sign-in system's hook in `Auth.ts` read it the
  same way. Off, the meter tells every environment the terms of no plan,
  the API refuses nothing for a plan and its usage endpoint answers
  `{ billing: false }`, so only `billing.test.ts` sees anything refused. `DURABLEHOOKS_FREE_ALLOWANCE`
  gives Free a smaller allowance so a test passes it with a handful of
  webhooks; `alchemy.run.ts` refuses it on a deployed stage.
- **A custom domain needs its zone in the account being deployed to.**
  `DURABLEHOOKS_DOMAIN` gives each Worker its hostname (the site at the
  domain, `api.`, `in.`). Leave it unset for local work and tests, and for
  any deploy to an account that does not hold the domain's zone: unset,
  Alchemy leaves custom domains alone.
- **A `Config` a Worker needs must be read in its outer Effect,** where the
  Worker is constructed. Alchemy binds what is read there to the deployed
  Worker. One read only inside `fetch` is never bound and comes back as its
  default.
- **Every `Config` a Worker reads in its outer Effect is bound as a
  secret,** whatever its constructor: Alchemy uploads each as
  `secret_text`. So a plain address read that way
  (`DURABLEHOOKS_CANARY_URL`) is not shown back in the Cloudflare
  dashboard either. Read a secret as `Config.Redacted` all the same, so it
  stays redacted while the Worker runs.
- **The canary and the control plane are deployed apart,** by two
  workflows into two accounts, so one can be ahead of the other. The
  contract between them (`packages/api/src/Canary.ts`) only ever grows: a
  field is never removed, renamed or given another meaning, and a new one
  is optional or nullable for its reader. What a report says is in
  sentences the canary writes, so a new scenario or check needs no change
  to the control plane. A report this control plane cannot decode is
  `CanaryUnreadable`, never a broken screen.

## Clocks, canaries and notices

- **A test that moves a `TestClock` must not wait on WebCrypto.** A digest
  or an HMAC there is made on real threads, in real time, so the clock can
  step while one is being made, and what the test sees then depends on the
  machine. `CryptoAtOnce` (`packages/testing`, and Acme's own in
  `acme/test/support.ts`) gives the same answers at once; give a new
  clock-driven test that hashes, signs or encrypts the same. Every use case
  of the signatures context hashes.
- **An integration file that wants a canary says so.** `Stack.make` takes
  `canary: { url, token }` and deploys its lane's stack with the two
  settings from it; the lane's other files must ask for the same, or the
  run stops (the `canary` lane is that file's alone). Every other file's
  stack has no canary. Slack
  is the same: `slack: { token, apiUrl }`, a stand-in for its Web API on
  this machine (`notices.test.ts`, which chooses the channels as an
  operator does, through the admin API), and every other file's notifier
  posts nothing.
- **A notice never fails, or holds up, what it announces.** A producer
  sends through `Notices`, which logs and drops what it cannot queue
  within a second. In a Better Auth hook, outside any fiber, hand the send
  to Better Auth's `runInBackground` when the hook is given a context
  (Alchemy keeps the request alive for it with `waitUntil`), as
  `user.create.after` does; a hook given none, as the organization
  plugin's are, waits for the bounded send. A notice carries no tenant's
  data (docs/notices.md, "Privacy"): never a webhook's body or headers, a
  key, a token, a destination's URL or name, or a query string.
- **Only the notifier and the admin Worker hold the Slack app's token.**
  The notifier posts with it; the admin Worker only asks Slack which
  workspace the app is in and which channels it can see, for the
  control plane's Settings, and never posts. CI does not hold it beyond
  passing it to the deploy: a deploy's own line goes through the notices
  queue. It is the app's
  credential: it is read as `Redacted`, sent only in the `Authorization`
  header, the HTTP client's own span (which would record the request) and
  trace propagation are off for those requests (`SlackApi.makeCall`, which
  both use), and no error, log or check's message repeats it. Its API
  address can be changed only to this machine, for the tests' stand-in.
  Acme keeps an incoming webhook of its own and never this token.
- **The notifier's cron triggers run on their own under `alchemy dev`
  and the tests.** The local runtime starts a timer for each expression,
  so its five-minute job may run in the middle of any integration file. A
  test of what a job says runs the job itself, through the runtime's
  route for it (`/cdn-cgi/handler/scheduled?cron=...` on `notifierUrl`),
  and waits for the post: it never counts on its run being the only one.
  No job has an operator behind it: a check reads repositories and
  `UsageReads`, never a control plane use case, and never makes up an
  `Operator` to get past one.
- **A Worker is never its own Tail Worker.** Every Worker but the
  notifier spreads `ErrorTail.props` into its props, so Cloudflare hands
  its traces to the notifier's `tail()`; the notifier must not, or it
  would be invoked by its own invocations without end. A new Worker
  spreads it too, and gets a name in `alchemy.run.ts`'s
  `NotifierWorkerNames.bind`, so its errors are told. Every one of its
  invocations then also invokes the notifier, so `Tail.ts` reads the
  trace and returns, with no I/O, for any invocation that is not an
  error. What our Workers log at error level is told to whoever runs the
  service: log a destination's failure, a 4xx, or anything a tenant did
  wrong at warning or below, never `logError`.

## Authentication and middleware

- **`HttpApi.middleware` covers only groups added before it.** Add new
  groups above `.middleware(Authentication)` in `packages/api/src/Api.ts`,
  or they are served without it. The one group below it, `SignInGroup`,
  is there on purpose, and `packages/api/test/Api.test.ts` names it as the
  only endpoint anyone may call.
- **Better Auth swallows whatever a mail callback throws.** It calls
  `sendVerificationOTP` through `runInBackgroundOrAwait`, which logs and
  drops a failure, and Alchemy's `BetterAuth` hands that work to the end of
  the request unless told otherwise. So with mail on, `Auth.ts` gives Better
  Auth no background handler (it then waits for the mail), the callback
  marks the request in Better Auth's request state (`mailFailed`) when the
  mail could not be sent, and the `after` hook turns the mark into a 503
  (`MAIL_NOT_SENT`) on signing up and signing in (`mailPaths`). Asking for
  a code again or for a reset answers the same for an address with no
  account, which is sent nothing, so there a mail that could not be sent
  is only logged: a 503 would say the address has an account. Throwing
  from the callback does nothing.
- **With addresses to confirm, Better Auth turns a refused sign-up into a
  success.** `requireEmailVerification` makes sign-up answer an address
  that has an account as if it were new, and it answers a 403 from the
  `user.create.before` hook the same way, so "Sign-up is closed" would
  become a 200 with no session and no mail. `Auth.ts` asks the policy in a
  `before` hook first.
- **The local simulator gives every request `cf-connecting-ip:
127.0.0.1`.** Its entry Worker sets it when a request has none, so every
  request a local stack or a test makes has one. The limits count no
  loopback address for that reason; a test that means to be limited sends
  the header itself, with an address such as `203.0.113.7`.
- **Local mail is a file, and a test moves the clock in the database.**
  Under `alchemy dev` and the tests, a sent mail's text is written to
  `.alchemy/local/email/text/` (`test/integration/Mailbox.ts` reads it,
  `run.ts` removes what a run wrote). The stack runs on the real
  clock, so `accounts-mail.test.ts` expires a code, or ages an address's
  last code mail, by writing to the stage's control database file with
  `bun:sqlite` (`invitations.test.ts` expires an invitation the same way).
  Every mail names its address in its first line, with a space on either
  side: that is how a test finds a stage's mail, so a new kind must too.
- **Better Auth's `disabledPaths` closes its router, not its server API.**
  The organization plugin's invitation paths are disabled on every
  deployment, and the API Worker still calls `auth.api.createInvitation`
  and the rest. Its rate limits count only requests through the router,
  so an endpoint of ours that calls the server API is limited by us
  (`ClientLimits`). Its other organization paths (a member's role,
  removing a member, leaving, deleting a workspace) are still served by
  its own rules: see `docs/definition.md`, Known gaps.
- **An invitation is written as the person whose request it is.** The
  sign-in system's invitation calls need a session, so `ApiWorker.ts`
  gives `InvitationRepositoryD1` functions that read the request being
  answered from the fiber (`asCaller`) and pass its headers on. Called
  anywhere but in a handler they die: never call `Invitations`' writes
  from a queue, an alarm or a test of the Worker without a request.
- **Better Auth's tables are never in our migrations.** Its migrate step
  creates them when the stack deploys, from the options in
  `apps/api/src/Auth.ts`, and runs again whenever a plugin or field changes
  them: adding `deviceAuthorization` created `deviceCode` that way. Do not
  write a Drizzle migration for one.

## Browser, docs and sessions

- **The dashboard runs under a content security policy**
  (`apps/web/src/worker/AppShell.ts`). Scripts and stylesheets come from
  its own origin only, it may connect only to its own origin, and its one
  font is Geist from Google Fonts. An inline script, a `<style>` element,
  an image or a request to anywhere else is blocked. `style` attributes
  are allowed, for the chart's bars and for where the kit places a menu.
  The public site's default policy (`worker/Site.ts`) blocks scripts and
  inline styles. The homepage and `/start` add `script-src 'self'` for
  `/assets/quickstart.js`, which copies the agent prompts offline. Docs
  pages allow their own script and add `connect-src 'self'` to fetch the
  search index. With the devtools on (`apps/web/src/DevTools.ts`),
  the dashboard's policy also allows inline stylesheets, for their panel's
  frame, and connections to their server on `127.0.0.1:4774`. Only
  `alchemy dev` serves that policy: `alchemy.run.ts` refuses
  `DURABLEHOOKS_DEVTOOLS` anywhere else. Product analytics changes nothing
  of it: the PostHog SDK is bundled into the dashboard's own script (the
  `no-external` build, which loads no code from anywhere), and sends to
  `/ember` on the dashboard's own origin, which the web Worker passes on.
  Never add PostHog's hosts to the policy, never take a part of the SDK
  that loads a script (session replay, surveys, its exception
  autocapture, remote configuration, feature flags), and never set an
  option that turns one on.
- **Browser analytics is opt-in.** Use fixed labels in `ProductEvents.ts`
  and `siteAnalytics.ts`. Dashboard properties pass through the allowlist in
  `apps/web/src/app/domain/Analytics.ts`. Never send a user ID, address,
  raw error, Model, props, Command arguments, message fields or query
  results. Keep autocapture and session recording off. Test the event
  names, outcomes and exclusions for new events.
- **The linter reads classes only inside `cn(...)`.** A class passed
  straight to `.class("...")`, or handed to a component as text
  (`Card(h, { class: "mt-2" })`), would escape the design rules, so both
  are errors too (`web/classes-through-cn`, in `apps/web/lint/plugin.js`).
  Write `{ class: cn("mt-2") }`.
- **A scene shows a screen's own markup, not a child component's.** A
  `Filter` or a `CopyButton` inside a screen is not drawn in that screen's
  `HtmlScene`: say what the child reported with `s.childEmit(Filter, key,
FilterEvents.Picked({ value }))`, and test the child in a scene of its
  own.
- **An optional slot of a view function needs a default of `never`.**
  `<C extends View.Input<Msg, unknown> = never>`: left out, an omitted
  slot widens the screen's requirements to `unknown`, and the error
  appears far away, where the app is mounted.
- **The web Worker's bundle keeps Effect UI's side effects**
  (`build.pure` in `worker/WebWorker.ts`). Alchemy marks top-level calls
  in `@effect/*` as removable, and Effect UI registers how a document's
  head is put together with one. Without it the site renders with no
  title, description or language, and nothing fails: an integration test
  checks for them.
- **A passkey's relying party ID is for good.** Every passkey is bound to
  the ID it was made for, and voided by any change to it: a different
  `DURABLEHOOKS_DOMAIN`, or the dashboard or control plane served outside
  it. Decide it only in `RelyingParty.ts`, and never give an ID to an
  address that will move (`workers.dev`). The plugin's table is migrated
  even where passkeys are off: Better Auth's migration is planned from the
  options built while the stack is planned, when the origins are unknown
  (`Planning`), so the plugin is loaded then for its table alone.
- **Better Auth rate-limits `GET /api/auth/device`** to five calls per code
  lifetime when it runs in production. The dashboard asks once per code
  (`ReviewCode`, never stale); do not poll it.
- **The docs' manifest is generated, not committed.** `Build.ts` writes
  `apps/web/generated/docs-manifest.json`, and `src/generated.d.ts` types
  it as `unknown`, so a checkout typechecks before its first build. It is
  imported only when the pages are rendered (`DocsManifest.load`), never
  when a module loads: `alchemy.run.ts` imports the web Worker before it
  has run the build, so an import at the top of a file stops a fresh
  checkout's first deploy. `bun test` writes it in its preload
  (`apps/web/test/preload.ts`); a script that renders the site some other
  way must run `buildDocs()` first.
- **The docs kit's stylesheet comes last in `main.css`.** It adds colours
  to the theme, and Tailwind's palette reset above it would remove them if
  it came after. Its classes are linted against `packages/docs-kit/host.css`,
  the theme a host promises it, not against ours.
- **The stylesheet and the dashboard's script are built when the stack
  starts.** `alchemy.run.ts` runs `apps/web/src/Build.ts` before it plans
  the web Worker, whose static assets are `apps/web/dist`, and the admin
  Worker, whose static assets are `apps/web/dist-admin` (the control
  plane's `admin.js` and `admin.css`). Never put a file for the control
  plane in `dist/`: the public origin serves all of it, and
  `apps/web/test/Build.test.ts` checks that nothing of the control plane
  is there. A running
  `bun run dev` does not build again when the source changes: run
  `bun run --filter @durablehooks/web dev` beside it (it builds with the
  devtools, as `bun run dev` does), and reload without
  the cache (the local asset server keeps answering "not modified" for a
  file it has served before). The site's pages are part of the Worker, so
  a change to one needs the stack restarted.
- **Locally, a cookie reaches every port of `localhost`.** Cookies are not
  kept apart by port, so a session made on the local web origin (4402) is
  also sent to the local admin origin (4403): a tenant signed in to the
  dashboard who opens the control plane is shown "This account is not an
  operator", not the way in. Deployed, the origins are different hosts and
  this cannot happen.
- **The control plane's document is written by hand.** The admin Worker
  cannot import `apps/web/src/Head.ts`, so `apps/admin/src/AdminShell.ts`
  has its own copy of the font, the icon and the meta tags, and names the
  built files `Build.ts` writes. Change one, and change the other.
- **A Worker another Worker binds to is declared as a tag, apart from its
  implementation,** as `ApiWorker` and `EnvironmentHost` are. Imported
  whole, a Worker's code is bundled into the importer and run there.
- **The web Worker passes requests on under its own address,** not the API
  Worker's. A service binding ignores the address for routing, and Better
  Auth compares it with the `Origin` header and sets its cookie for the
  host it sees. Change that and sign-in from the dashboard fails with
  "Invalid origin".
- **What a browser's passkey sheet answers stays in one Command.** It is
  not a password, but it signs in for a few minutes, so it goes from the
  browser service (`services/WebAuthn.ts`, in each app) straight into the
  request inside the Command that asked for the challenge
  (`SignInWithPasskey`, `AddPasskey`), and never into a message, a Model or
  a prop, where the devtools would show it. A test gives the service a
  stand-in; only the journeys see a real sheet, in Chrome with a virtual
  authenticator (`Chrome.Page.addAuthenticator`), which belongs to that one
  Chrome: a journey that needs a passkey is one browser throughout, and
  signs out of the dashboard before it opens the control plane, since
  locally its cookie reaches every port.
- **A form in the dashboard is not controlled.** Its fields are read from
  the `submit` event's `entries`, so a scene test cannot type into one:
  test what a submission does with a `Story` and the form's message.
- **A view's array of children nests one level only.** A helper that
  returns an array (several dialogs) put inside another array the view
  returns fails to type-check far from the cause: spread it
  (`...dialogs(environment)`).
- **A count shown beside a label needs a space of its own,** or a screen
  reader hears "Failed40". Give the space as a child, not as CSS.
- **A dashboard query does not poll on its own.** What happens in an
  environment is pushed (`services/Watcher.ts`): `EnvironmentPage` turns
  it into `ReadAgain`, which invalidates `DeliveriesTag`, `RoutingTag` or
  `VerificationTag`, and while the socket is down the watcher asks every
  five seconds the same way. A query of an environment's data carries the
  tag of what it reads and `refetchInterval: WatchRules.safetyRead`, a
  minute, as a safety net. Give it a five-second interval and it polls
  even while the page says **Live**; give it no tag and nothing pushed
  ever reaches it. A request's own timeline (`GetTimeline`) is not
  under `DeliveriesTag`: a change names the request it is about,
  and only that request's entry is read again (`requestOwn`, and
  `RequestTag` for a change that cannot say whose, or a read about more
  than `WatchRules.requestsNamedAtMost`). Nothing of an environment is read
  before its watcher's stream has begun: `EnvironmentPage` holds its
  screens, its count and the sidebar's presence until the watcher says
  `Ready` (at most `WatchRules.holdMillis`), marks everything stale while
  nothing shows it (`OpenScreens`), and then shows them, so each query is
  read once and no row written in between is missed. Their first reads
  count as a read under way for up to a second (`AwaitFirstReads`), so a
  change pushed meanwhile waits rather than restarting them. A new query a
  screen reads before that would need the first stream's gap read again.
  Only presence (`GetPresence`) polls, because it is not in the change log:
  `ListenerChanged` reads the shown environment's at once (`ReadAgain`
  with `presence`, which also reads the list of environments, where the
  directory's record of the machine is), and the half-minute poll stays
  for a machine that vanishes without closing, which nothing announces.
- **`local` names three things; keep them apart.** `dh --local` and
  `dh use local` mean the local stack (`alchemy dev`, sign-in off). A
  member's local environment is a hosted environment whose name is
  `local`: `dh` reaches it by its slug (`dh use <slug>`), never by that
  name, which `dh use` takes for the stack, and which many members share.
  And `EnvironmentId.local` is the stack's default environment. The
  dashboard tells a local environment by `localTo`, never by its name.
- **Every command the dashboard prints to connect a machine is in
  `domain/Local.ts`,** and each
  must be one `dh` runs today, flags where it takes them. Change a flag in
  `apps/cli` and change it there, in its table of tests, and in the
  journey, which runs exactly what the page shows.
- **A new frame to watchers must be one old clients skip.** `dh tail` and
  the dashboard ignore a frame they cannot decode (`Tail.ts`,
  `services/Watcher.ts`); keep it so, and add the case to both
  `TailRules.onFrame` and `WatchRules.onFrame`, or the protocol's version
  has to change.
- **A list that opens a row beside it leaves the open row out of its
  read.** The open row is in the list's search (`request`, `event`), so a
  query whose args spread the search would be a new entry, and the list
  read again, every time a row opens, moves or closes. Give the list's
  query the search without it (`listArgs`), and test it with the scene's
  `queryInfo`.
- **Invalidating a query restarts a read of it in flight.** The cache
  interrupts the fetch and starts another, so a tag invalidated more often
  than its reads take is never read to the end. `EnvironmentPage` asks for
  one `ReadAgain` at a time for that reason: it is issued with
  `Command.afterRefetch`, and what is asked for meanwhile waits for
  `FinishedReading` (`WatchRules.ask`, `landed`). Do not run `ReadAgain`
  past that, and in a story end its wait with `loaded` on a query of the
  page's own that it invalidated. A command on a screen of an environment
  goes round it the other way, by invalidating what it changed after the
  watcher's read of the same change began: so such a command takes
  `pushed` (`WatchRules.pushes` of the page's `freshness`) and
  invalidates nothing while it is true (`unlessPushed` in
  `queries/tags.ts`), since the change is pushed and read in turn. Give
  a new one the same.
- **"Live" is said only while the socket is up.** `EnvironmentPage`
  draws it in the bar over the Overview and over a list's newest page
  (`saysFreshness`), with `Freshness` (`components/Parts.ts`), never with
  `Live` from `#ui/status` directly; an older page of a list says
  nothing, since nothing changes it. Screens still get the `freshness`
  prop, for `pushed`. A journey that waits for "Live" before it sends a webhook
  proves the push: then nothing else would show it within a minute.

## Addresses, CLI and operator actions

- **A Worker that must name another's address is given it by the stack.**
  `alchemy.run.ts` binds the web Worker's `url` into the API Worker
  (`apps/api/src/WebOrigin.ts`: trusted origin, where `/device` sends
  people), the admin Worker's (`apps/api/src/AdminOrigin.ts`: trusted
  origin for operators' sign-in) and the ingest Worker's too
  (`apps/api/src/IngestOrigin.ts`:
  what `GET /v1/addresses` answers, the one source clients have for it),
  and the admin Worker's into the notifier too
  (`apps/notifier/src/ControlPlane.ts`: the control plane's Log, which a
  notice of an operator's action links to), as plain-text bindings of the `url` Alchemy reports: the custom domain,
  else `workers.dev`, else the local server. Its own address a Worker gets
  from `Cloudflare.Worker.URL`, as Better Auth's base URL does in
  `apps/api/src/Auth.ts`.
  Never build an address from the domain or a port, and never read one
  from a request: the web Worker binds the API Worker, and Alchemy resolves
  that cycle by pre-creating both. The value is read from the Worker's
  environment, so it is unknown while the stack is planned; code that
  needs it must cope with its absence there.
- **`dh` finds the local stack by `DURABLEHOOKS_DEV_API_PORT`,** the
  variable the stack is started with; where its ingest is, the local API
  says. The hosted integration test points it at a stand-in server, and
  the end-to-end tests at the run's own stack, so `--local` never reaches a
  stack someone else is running.
- **A `dh` told nothing goes to the real hosted service.** A test that
  runs `dh` sets `DURABLEHOOKS_HOSTED_API_URL`, which moves it: to the
  run's hosted stack for a stranger's `dh` (`hosted` in `e2e/support/Dh.ts`),
  and otherwise to an address where nothing answers, after writing what
  `dh use local` leaves, as a developer here has run it once. In this
  repository, run `bun dh use local` once before `bun dh` against
  `bun run dev`.
- **A `dh` command that changes something says where on stderr.** Stdout is
  only the result, so `--json` output stays exactly the API's encoding. Keep
  it that way in a new command.
- **The admin API's paths must be none of the public API's.** The web
  Worker passes every `/v1` path on to the API Worker, and the tests check
  that the public API and the web origin answer the admin API's paths as
  any unknown one. A control-plane endpoint named like a public one
  (`/v1/workspaces`) would be answered by the public API instead.
- **An operator's action goes through `OperatorLog.record`,** never
  straight to a repository. It writes the action before running it, and a
  failure to write stops the action. D1 cannot make the two one write, so
  a row that stays `started` means the end could not be recorded. Going
  through it is also what tells whoever runs the service (the log's
  listener, docs/notices.md): an action written some other way is in
  neither the Log nor Slack.
- **A Better Auth hook runs outside any fiber.** `databaseHooks` are
  promises, called from inside Better Auth's handler, so an Effect asked
  there is run with `Effect.runPromise`. A statement on the control
  database needs nothing from the request but a scope (Alchemy's D1 client
  is built once per scope), so `Auth.ts` runs each question in
  `Effect.scoped` and turns any failure into a thrown `APIError` 503:
  any other error there becomes a 500, or on sign-up a 422.
- **Better Auth writes its dates as ISO text on SQLite.** Declare them as
  `text` in `authTables.ts` and decode them with `StoredDate`; they sort
  correctly as text. `adapters/d1/test/support.ts` creates Better Auth's
  tables as it does on SQLite, for the tests: never in our migrations.

## Integration settings

- **An integration file's settings are its lane's, never `process.env`**
  (Conventions, "Tests"). A file whose stack must differ from the others'
  (sign-in, mail, a canary, `DURABLEHOOKS_DESTINATIONS=public`, a stack
  deployed again with another setting, `Stack.redeploy`) gets a lane of
  its own. The `tests/no-env-writes` lint refuses a file that writes
  `process.env`, since what it writes reaches the files of its lane that
  run after it: a one-second
  `DURABLEHOOKS_USAGE_FLUSH_SECONDS` left set once woke the relay file's
  object every second, and its eviction test failed on CI alone.
- **A stack under test runs every wait near zero; a deployed one never
  does.** The default retry waits add up to 24 hours, usage is flushed
  every five minutes, a queue's batch is gathered for seconds, `dh login`
  asks every two seconds and an address is mailed one code a minute, and
  the stacks under test run in real time. So every integration stack
  (`Lanes.defaults`, which a lane overrides in its settings) and every
  end-to-end stack (`e2e/support/LocalStack.ts`, which exports
  `attemptsUntilFailed`) is started with
  `DURABLEHOOKS_RETRY_SECONDS=0.02,0.02`,
  `DURABLEHOOKS_USAGE_FLUSH_SECONDS=0.05` (both seconds, decimals allowed,
  `SecondsFromString` in `packages/kernel`, read by
  `apps/environment/src/Schedules.ts`), `DURABLEHOOKS_QUEUE_BATCH_WAIT=0
millis` (every queue consumer's, `adapters/notices-queue`'s
  `QueueBatchWait.ts`), `DURABLEHOOKS_DEVICE_POLL_SECONDS=0` and
  `DURABLEHOOKS_CODE_MAIL_INTERVAL=0 millis` (`apps/api/src/SignInWaits.ts`).
  `alchemy.run.ts` refuses the last three on a deployed stage, and the
  first two under a second. A destination that must fail at its first
  failed attempt says `retries: 0` in routing. A `Retry-After` lengthens a
  wait past the setting, up to 24 hours, and asks at least a second: a
  test's receiver that answers one asks for that wait, so keep it to `1`.
  A timing rule is proven in a unit test with the `TestClock` (give the
  layer its waits, `testLayerWith` in `adapters/sqlite/test/support.ts`);
  a stack under test proves only the wiring, waiting for what happens
  (`tests/no-waiting` refuses a sleep there, and `Budget.ts` gives an
  integration test three seconds). A file that must see a real wait sets
  it in its lane, as the `mail` lane sets the minute between codes.

## Deliveries, alarms and sockets

- **A failed delivery is `pending` until its retries run out.** "Failed"
  after one attempt is true only of a delivery a machine sends, or with no
  retries configured. A pending delivery may have attempts behind it:
  read `readyAt` and `attemptCount`, not the status alone, to say what it
  is doing (`app/domain/DeliveryState.ts` does this for the dashboard).
- **A delivery's `url` and `timeoutSeconds` are not fixed.** They follow
  the destination in routing each time the delivery is handed out. Where
  an old attempt went is on the attempt (`Attempt.url`), not the delivery.
- **Emptying an object's storage does not stop its migrations.**
  `Drizzle.DurableObject` applies whatever the history table
  (`__alchemy_migrations`) lacks each time an instance is constructed, and
  `storage.deleteAll()` drops that table with the rest. An emptied object
  that is constructed again recreates every table, empty, and goes on as a
  new environment. So a purge writes a marker after emptying storage, and
  the instance reads it before it opens the database: one that finds it
  opens nothing and refuses everything. Do not restart an object with
  `state.abort` to get there sooner: a reset breaks the stubs other
  Workers hold, and their next calls fail as unreachable. And
  `deleteAll()` does not close sockets: close them first.
- **An error an object fails with crosses as plain data.** Alchemy sends a
  failure as `{ _tag, ...fields }` by structured clone, so a field that is a
  class instance (a `DateTime`) fails the call with a `DataCloneError`,
  which arrives as `RpcCallError`. Give an error in `errors` only strings,
  numbers and plain values.
- **An object has one alarm, and four askers.** Never use the alarm
  outside `apps/environment/src/Alarm.ts`: it alone takes the
  `AlarmStore` port, and `EnvironmentLive.ts`, which fills that port, is
  the only other code that calls `setAlarm`, `getAlarm` or `deleteAlarm`.
  A second caller would move another's wake-up. The sweep asks through
  `Wakeup`, usage through `UsageWakeup`, alerts through `AlertsWakeup`
  and retention through `RetentionWakeup`; each has its own time, kept
  in storage, and the alarm is the earliest. A pause takes back only the
  sweep's, a purge all. When it fires the sweep runs every time, and the
  usage report, held alerts and retention's pruning only once their own
  time has come. Another asker gets a time of
  its own there (`AlarmTimes.ts`), never a call of its own. The relay sets
  none: everything it must do later is a pending delivery's `dueAt`, which
  the sweep already wakes for, and a watcher's old socket is closed when
  `publish` next comes across it. Alchemy's `makeCallback` and `scheduleEvent`
  keep their jobs on the same native alarm, so they are out too.
- **The object's runtime handlers are not checked by the types.** `fetch`,
  `alarm` and the `webSocket*` handlers are returned beside the calls of
  `EnvironmentRpc`, and only those are checked: a misspelt handler, or a
  frame no case handles, compiles and is never called. Every path you add
  to one needs a test that reaches it, on the object in Bun
  (`apps/environment/test/Listening.test.ts` and its neighbours), and each
  handler is reached once through the real runtime
  (`test/integration/relay.test.ts`).
- **`state.getWebSockets` lists sockets that are dead or closing.** A
  replaced socket stays listed for a while, and a closed laptop's stays
  open on the server until the network gives up. Pick the listener's
  socket only through `listener` in `RelaySockets.ts`: presence, the
  nudge, the takeover and who may `Take` all go through it. Watchers go
  through `watchers` in `WatcherSockets.ts` the same way.
- **The heartbeat is the runtime's auto-response,** a text `ping` answered
  `pong` without waking the object. Alchemy's RPC-over-WebSocket transport
  insists on owning that pair, so it cannot share the environment object
  with the relay.
- **An upgrade through the web Worker is not forwarded like a request.**
  Its forwarder re-sends a request through an HTTP client, which turns a
  101 into an ordinary response and loses the socket. So an upgrade on a
  forwarded path goes to the service binding raw (`passUpgrade` in
  `WebWorker.ts`, through Alchemy's `fromCloudflareFetcher`). Keep it so if
  you change the forwarder. `dh` is still given the API Worker's own
  address (`api.<domain>`).
- **Every call of the environment object that writes to the change log is
  followed by `publish`,** which sends watchers the rows written since
  each was last sent any (`published` in `EnvironmentCore.ts`). Nothing in
  the contexts announces a write: a new call, alarm path or socket frame
  that can write must be wrapped too, or watchers see its rows only when
  something else writes. `publish` never fails the call it follows.
- **A watcher's socket is never a listener's.** It is tagged `watcher`,
  and everything about listeners reads only sockets tagged `listener`.
  `webSocketMessage` in `EnvironmentCore.ts` sends a watcher's frames to
  `WatcherSockets.ts` by its tag; a watcher may send only `ping`.

## Deployment and local processes

- **CI deploys `prod` with a token that can do only what the stack does
  today.** A new kind of Cloudflare resource or binding (an R2 bucket, a KV
  namespace, a custom domain) needs its permission added to that token
  before the merge, or the deploy after it fails with a 403, possibly
  after applying the rest. No test catches this: the tests run in local
  simulators, and pull requests never see the token. The permissions are
  the bootstrap stack's, in `bootstrap/src/CiDeployToken.ts`: add the new
  one there in the same change, say in the pull request that the
  bootstrap must run before it merges, and have whoever runs the service
  run it (`bun run bootstrap`, which updates the token in place).
- **`DURABLEHOOKS_OPERATORS` is a variable only locally.** On a deployed
  stage it is a Secrets Store secret the stack looks up, and setting the
  variable there does nothing. Never read it through `Config` in a
  Worker's code: Alchemy would bind what it read as plain text, under the
  name the secret is bound with. `OperatorListSecret.ts` reads it past
  that, for the local secret only. A deploy to an account without the
  secret stops and says to run the bootstrap, which makes it.
- **Two `alchemy dev` processes must not share a stage.** They share state
  and the environments' SQLite files. If a dev stack is already running in
  this checkout (check who holds port 4400 before starting one), give yours
  its own: `DURABLEHOOKS_DEV_INGEST_PORT=4600 DURABLEHOOKS_DEV_API_PORT=4601
DURABLEHOOKS_DEV_WEB_PORT=4602 DURABLEHOOKS_DEV_ADMIN_PORT=4603
bun alchemy dev --stage dev_<name>`.
- **Stop a dev stack by its own process tree.** Other projects on the same
  machine may be running `alchemy dev` too, and so may a person in this one:
  never `pkill` by a pattern, and never stop a process you did not start.
- **The integration lanes run at once, and share the machine.** Each lane
  is a `bun test` process with a stage, ports and a stack of its own, and
  its files run one after another on that stack (`test/integration/run.ts`).
  At most a lane for every six cores runs at a time (`--concurrency`): a
  lane is a dozen workerd processes, and CPU-bound tests slow when lanes
  contend. Lanes share two things. The folder the simulator writes mail
  to: an address no other run uses (`Lanes.person`) keeps a lane's mail
  its own, and `run.ts` removes what the run wrote once every lane has
  ended. And the
  Workers' bundles (`test/support/BundleCache.ts`): a stack started with
  the cache never follows an edit, which is why `bun run dev` and
  `e2e:up` leave it off. Each lane removes what its stage left in
  `.alchemy/` when it ends (`preload.ts`), and only what it created.
- **The end-to-end tests clean up after themselves, and after runs that
  could not.** Each stack gets a stage `e2e_<random>` and free ports; on any
  ending its process tree is stopped and its files in `.alchemy/` removed.
  A run killed outright leaves entries in `.alchemy/e2e/`, which the next run
  (or `bun run e2e:reap`) uses to finish the job. `bun run e2e:up` keeps
  the stacks up between runs; stop it with Ctrl-C or `bun run e2e:down`,
  never by killing its processes one by one.
- **The devtools server keeps a session after its page has gone.** Read
  tools still answer for a closed tab, and the newest connected session is
  the default, so pass `session` when two pages are open. The server reads
  `apps/web/src/DevTools.ts` when it starts: restart it after a change
  there.

## Signatures, secrets and usage

- **A signature's timestamp is read against when the webhook arrived,**
  never the clock. `Pattern.verify` is given the arrival (`receivedAt`),
  so checking a held webhook again a week later reads it as it arrived.
  Pass the arrival in anything new that checks.
- **A preset is data, and nothing branches on a provider.** A preset file
  holds no function (the registry's test walks each one), and the object,
  the API, `dh` and the dashboard run any scheme through `Scheme.ts`
  without asking which provider or pattern it is. A provider that seems to
  need code of its own needs a pattern ("Add a pattern").
- **The service never shows the signature it expected,** and nothing
  signs a body and hands the signature back. Either would sign any body
  for whoever can read a request. A check's steps carry a secret's last
  four and never a signature; a test event's answer carries no headers.
- **A secret is `Redacted` from end to end.** In a form it is read on
  submit as `Schema.Redacted`, in the API's payloads and answers it is
  `Redacted`, and in `dh` from the moment it is read. Between the API
  Worker and the object it crosses as text (`SetSourceSecretWire`,
  `RevealedSecretWire`), on a call nothing logs or traces: never log,
  span or put in an error anything of such a call's arguments or answer.
  A provider's secret is never read back at all.
- **A delivery is signed, then claimed.** Other calls to the object are
  taken to run while WebCrypto is waited on, so a hand-out reads the
  delivery, signs, and claims it with a write that applies only over the
  delivery as it was read (`saveIfUnchanged`); a hand-out that lost
  finds nothing, and a machine's `Take` reads the next. Never claim first
  and sign after: its release is one more write that can fail.
- **A delivery that cannot be signed is not sent, and not claimed.** A
  secrets key or a secret that cannot be read fails the hand-out with
  `SigningUnavailable` and writes nothing: the dispatcher hands its
  message back, the sweep offers it again. Never send one unsigned.
- **A sender's `x-durablehooks-*` headers are dropped**
  (`ForwardedHeaders.ts`), so `x-durablehooks-verified` and
  `x-durablehooks-test` can only be ours. A new header of ours goes under
  that prefix.
- **We never replace or remove a header the sender sent, except to make
  fresh a signature we verified.** Ours goes on a delivery under
  `webhook-*` only when the sender sent none of those three, or all three
  as Standard Webhooks writes them (then beside its signature, over its id
  and time). Any other `webhook-*` of the sender's (a provider's own
  `webhook-signature` in hex) goes as sent, and that delivery carries no
  signature of ours (`DeliveryHeaders.ts`, docs/definition.md, "Known
  gaps"). A verified request's id is the one its scheme read at receive,
  used as it is at hand-out.
- **A secret set or rolled with nothing kept is the only one.** Every
  other secret of its name, previous ones an earlier roll kept included,
  is deleted in the same transaction (`SecretRepositorySqlite.ts`), so a
  leaked one stops at once.
- **The secrets key is a Secrets Store secret per keyring line, which
  the bootstrap makes, once.** Its kept key (`bootstrap/src/KeptKey.ts`)
  generates it and the bootstrap's state keeps it; a sealing or reading
  one is protected and never adopted, `--adopt` included, except in a
  restore, since a new key loses every secret stored under it. Only the
  environment Worker binds them. `DURABLEHOOKS_SECRETS_KEY` (and `_<n>`)
  is a variable only locally, read past the Worker's own configuration
  as the operators' list is (`SecretsKeySecret.ts`); unset, a local stack
  uses a development key per version everyone can read. A deploy to an
  account without a key stops and says to run the bootstrap.
- **The keyring changes only as its comment says.** A version's number is
  never used again; a new one is added `reading` and the bootstrap run
  before the deploy that binds it; a line is deleted only after a run of
  the bootstrap saw it `retiring`, and only once every environment was
  resealed (`resealSecrets`). `DURABLEHOOKS_SECRETS_KEYRING` overrides it
  on a local stack only, for tests; `alchemy.run.ts` refuses it anywhere
  else. A key is printed only by `bun run bootstrap:key`, never logged,
  spanned or put in an error: say a version and its fingerprint.
- **Locally each Secrets Store secret is in a store of its own.** The
  simulator seeds its secrets at once, and two written into one store
  fail on its file's lock (`SQLITE_BUSY`). A new account secret declared
  through `AccountSecret.ts` gives its own `localStore`.
- **`HttpApi` answers a payload its Schema refuses with an empty 400.** A
  check whose message matters is made in the handler, after access: the
  apply endpoint takes the routing context's plain Schema, and the API
  Worker checks each source's `verify` with `SourcesVerify.refusedVerify`
  (`InvalidVerify`, naming the source); the object checks again. The
  connect endpoint takes plain strings, read by `Connections.read` in
  `packages/api` (`InvalidConnection`, `InvalidDestination`).
- **A Schema drops a key it does not know, silently.** A misspelt key in
  routing would be a setting not applied (`verfiy`: a source that does not
  verify). So a source keeps its unknown keys (`Source` in
  `RoutingDefinition.ts`) and `refusedVerify` refuses them by name, and a
  key inside `verify` no form takes, on the server and in `dh apply`;
  `dh apply` also refuses any unknown key anywhere in the config file
  (`unknownKeys`). Routing in force is read leniently, as stored. A new
  key beside `verify` goes in `sourceFields`, or it is refused.
- **The sources' overview lists at most fifty sources routing does not
  name,** the busiest first, and says how many more (`unlisted`): anybody
  can post to any well-formed source name, and each listed source is two
  reads in the object that also serves ingest (`seenSourcesCap`).
- **A held request has no delivery,** so it is also listed under
  `deliveries=none`, the Webhooks screen's **Captured** filter included,
  though its row says "Held" there. Narrowed by both, the list is the
  held ones.
- **A secret set for a source is checked against the scheme routing has
  then.** One a later `verify` cannot use is passed over when a webhook is
  checked, and with none left the verdict is `NoSecret`, not a defect.
- **Verdict counts begin with their migration,** as the other counts do:
  the day's verified, failed and held, and `requests_rejected`, have no
  backfill.
- **A test event's request and deliveries are on no usage meter; its
  attempts are.** They are real sends to a real destination. A released
  request is counted on `requests`, and its deliveries on `deliveries`
  and `billable`, when it is released; its `requests_rejected` stays.
- **On a source's screen, what comes and goes is keyed.** An element added
  or removed before a component's position draws the component anew, and
  what a person just did in it (a test event's result) is gone. The
  source screen's banner, address and columns carry keys for that reason
  (`SourcePage.ts`); keep them, and key anything new that comes and goes.
- **Every command the dashboard prints about signatures is in
  `domain/SignatureCommands.ts`,** and about routing (`dh apply`, the
  lines **Add to config** gives, as `dh apply` prints them when the file
  is behind) in `domain/RoutingCommands.ts`, as those of
  connecting a machine are in `domain/Local.ts`, each one `dh` runs today,
  in a table of tests.
  Change a flag in `apps/cli` and change it there.
- **The docs show the dashboard's snippets word for word.**
  `apps/web/content/docs/signed-deliveries.md` has each of
  `domain/VerifySnippets.ts`'s, and a test in `apps/web/test/site` fails
  when they part. Change both.
- **Acme's verifying scenarios are not sent to a service that is behind.**
  Acme and the service are deployed apart: against a service that refuses
  `sources`, drops it, or has no secret endpoints, a run leaves `verified`
  and `forged` out and says why, and so does the report, never judging
  them wrong.

## Account ownership

- **A second code to one address within a minute is not sent, and nothing
  says so.** Signing up and then asking for a reset at once leaves the
  reset's mail unsent, and the sign-up's code is no use to it: a code
  that confirms an address is refused where a reset's is asked for
  (`/email-otp/reset-password`), so the reset waits a minute and asks
  again. "Send the code again"
  on the way in therefore never promises a mail (`WayIn.sentAgain`), and a
  journey that needs a second mail within the minute asks again until it
  comes, as the page tells a person to (`hosted/sign-in-page`).
- **The way in never moves an address it does not own.** A person signed
  out at `/device?user_code=...` who signs up is asked for the code on the
  same address, so `dh login`'s approval follows. A step pushed onto the
  history there would lose where they were going: add a step to
  `SignInPage.ts`'s `stepAt` and `addressOf`, never a `Router.push` of
  your own from a step.
