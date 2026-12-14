# Who may do what

The Apache self-hosted build requires sign-in and verification mail on
deployment. Only a signed-in operator whose email is verified can create
its sole workspace. The API writes the organization and owner together in
one native D1 batch. The fixed unique slug prevents concurrent creates. The sign-in system's direct organization
create and update routes are disabled there. Membership and environment
access follow the same rules as the hosted build.

Sign-in is on unless `DURABLEHOOKS_AUTH=false`, which `bun run dev` and most
tests set. The API, ingest and admin Workers all read that switch.

- **Temporary inboxes.** Outside the tenant API, `POST /v1/guest-inbox`
  requires an explicit creation header and allows ten creations per client
  address per hour. It returns a random 256-bit reader once. Only its SHA-256
  digest names the object and appears in the write-only `POST /try/:digest`
  address on ingest. `GET /v1/guest-inbox` requires the reader as a bearer
  credential even with sign-in off. The private web page at `/inbox` uses an
  HttpOnly cookie scoped to that path, checks the origin on POST and never
  caches or instruments captures. CLI readers are stored per API. Neither
  grants tenant access. Only UTF-8 test bodies, content type and time are
  kept, for at most an hour, with no delivery or replay.
  To keep a browser URL, `POST /inbox/claim` needs that same reader,
  the displayed digest, the matching web origin and a signed-in session.
  A CLI claim without an Origin requires a bearer session and no cookies.
  The CLI must also supply its reader for this API and name the environment.
  The API checks the reader against the address and requires
  `Access.toManageEnvironment` at `POST /v1/guest-inbox/claim`.
  The first claim before expiry binds the address permanently to one
  environment ID. Retrying cannot change it. Reading stops immediately,
  the expiry alarm removes the original test data and future POSTs use
  normal ingest under a distinct source. Deleting the environment leaves
  the address unusable, even if its slug is reused.
- **Test workspaces.** The private web surface at `/inbox/workspace` uses the reader cookie and same-origin POSTs. A bearer reader can submit bounded JSON and a revision to `POST /v1/guest-inbox/sandbox`. The API checks the unclaimed inbox deadline on every operation. Its digest names an isolated EU object. Delivery is limited to internal receivers. No destination URL, provider credential, queue, socket, billing or external request is available. Reset preserves time and quotas.
- **Pairing.** `POST /v1/guest-inbox/pair` with the reader issues a random code for five minutes. The object holds a digest and encrypted reader. Issuing another code replaces the first. Redemption consumes it under the inbox lock, before the web Worker sets the HttpOnly cookie. Claim or expiry ends access. Treat the code as a credential.
- **Saving.** A claim with an explicit revision also checks the selected test configuration. The inbox pins that configuration with its immutable target for retries until expiry. Only environment managers can save or access the permanent configuration, under their signed-in session. The dashboard offer excludes bodies. A separate authenticated test object handles each UTC hour. Only the selected test configuration persists with the environment. It grants no live delivery rights. Captures and signing credentials never transfer.
- **The API.** Every endpoint in the tenant contract but one is behind the `Authentication`
  middleware in `packages/api`, which gives the handler a `Principal`:
  `Anyone` (sign-in
  off), `SignedInUser` (a Better Auth session, as a cookie or a bearer
  token) or `KeyHolder` (an API key, `dh_...`). A handler that touches an
  environment goes through `Access.toEnvironment` first. The rules are in
  `contexts/tenancy/src/application/Access.ts` and nowhere else. The one
  is `GET /v1/sign-in` (`SignInGroup`, added after the middleware), which
  says how this deployment signs people in (`{ mail, passkeys }`) to a
  screen shown before anyone has.
- **Sending.** Event publication and subscription creation both use
  `Access.toEnvironment`. An API key belongs to the publishing application.
  Never give it to an endpoint owner. Recipient identifiers partition
  subscriptions and idempotency within that environment. Only a destination
  signing secret is shared with its receiver. Public ingest cannot name the
  reserved outgoing origin or attach to a recipient endpoint.
- **GitHub routes.** Routing reads and writes require the same environment
  access as other destinations. The API returns the configured repository
  and channel only to that environment. The dispatcher reads the stored
  GitHub verdict, requires successful enforced verification and excludes
  generated tests. It publishes only in the queue message’s own environment.
  Only the internal RPC can attach the parent ID to an outgoing event.
  A customer publish cannot supply this provenance. The dispatcher
  independently verifies the raw GitHub body with the deployment's unique
  webhook secret before reserving a bot receipt. It signs a separate
  approval covering the environment, source, Slack target, parent ID and
  outgoing body. Every post verifies that approval with the current secret,
  even after the incoming request expires.
  Changing a source secret cannot enroll a replacement. Bot receipts are
  isolated from other transformations and application publications.
  Generated test events on the designated source are refused because
  readers can see their signatures. Forwarding preserves original provider
  headers on that source even if routing changes the scheme. The source key
  never signs historical deliveries. Destination signing is unchanged.
  The local sample preview still works.
  The Slack action checks
  the environment, configured channel and repository, recipient, event type
  and derived event ID. Its dedicated bot token stays in the dispatcher.
  Operator notice credentials and settings are separate.
- **Provider connections.** The dashboard, CLI and MCP can request a
  ten-minute approval link for an accessible environment. A session link
  belongs to its user. A key holder can propose a connection but cannot
  authorize it. A signed-in member must review the destination and events.
  Check environment access on the initial request, before sending the user
  to the provider and again before exchanging the code. Bind the callback
  to the user and browser with encrypted state, an HttpOnly cookie and
  PKCE. Reserve a new protected source before registration. The provider
  credential stays in the API Worker. Only the signing secret goes to the
  environment. See [provider setup](provider-connections.md).
- **Signing in.** Better Auth's own endpoints (`/api/auth/*`) and `/device`
  are outside `Authentication`: they are how a caller gets credentials.
  `dh login` is OAuth device authorization (RFC 8628) through Better Auth's
  `deviceAuthorization` plugin: the CLI asks for a code, the person
  approves it in the dashboard, and the CLI is given an ordinary session
  token, which it sends as a bearer token. The address `dh` prints is the
  API's `/device`, which only sends the browser on to the dashboard's
  screen (`apps/web/src/app/pages/device/DevicePage.ts`). The client id
  and both paths are in `packages/api/src/DeviceAuthorization.ts`.
- **Passkeys.** Beside the password, never instead of it, through
  `@better-auth/passkey` (`apps/api/src/Passkeys.ts`). Whether a
  deployment has them, and what they are bound to, is one rule
  (`RelyingParty.decide`): `DURABLEHOOKS_DOMAIN` set and both origins under
  it over `https`, the domain; both origins on `localhost`, `localhost`;
  anything else (`workers.dev`, `127.0.0.1`), none, and then the plugin is
  not loaded and its paths are not served. A ceremony is checked against
  exactly the web and admin origins the stack bound. A person signed in on
  the dashboard adds one (`GET /api/auth/passkey/generate-register-options`,
  then `POST /api/auth/passkey/verify-registration`), lists, renames and
  removes theirs (`list-user-passkeys`, `update-passkey`, `delete-passkey`,
  each the caller's own only); anyone signs in with one
  (`generate-authenticate-options`, then `verify-authentication`). A
  passkey is discoverable and verifies its person. Adding one needs a
  session made within the day (Better Auth's `freshAge`) and refuses an
  `Authorization` header, so `dh`'s token cannot become a passkey; with
  mail, adding and using one needs a confirmed address. A passkey's session
  goes through `session.create.before` like every other, so a disabled
  account gets none. Each path but listing is limited per client address.
  `GET /v1/sign-in` says `passkeys`.
- **Mail, and the limits on signing in.** A deployment that sets
  `DURABLEHOOKS_MAIL_FROM` sends account mail through Cloudflare Email
  Sending (`adapters/email`); unset, the API Worker has no `send_email`
  binding and accounts work as they did before there was mail (so turning
  mail off lets an account that never confirmed sign in with its password:
  `docs/definition.md`, Known gaps). With mail,
  `apps/api/src/Auth.ts` turns on Better Auth's `emailOTP` plugin and
  `requireEmailVerification`: sign-up sends a six-digit code and gives no
  session; entering it (`/api/auth/email-otp/verify-email`, with
  `password` beside `email` and `otp`) confirms the address and signs in,
  and the account's password becomes the one given with the code: whoever
  proves the mailbox chooses it, since a sign-up over an existing
  unconfirmed account leaves its credential alone. A missing or
  out-of-length password is a 400 (`PASSWORD_REQUIRED`,
  `PASSWORD_TOO_SHORT`, `PASSWORD_TOO_LONG`) before the code is looked
  at or a try taken; the `before` hook keeps it, `Redacted`, in request
  state, and `beforeEmailVerification` sets it (ending the account's
  sessions if it differs) before the address is marked confirmed, so a
  password that cannot be set leaves the address unconfirmed; signing in unconfirmed is a 403
  (`EMAIL_NOT_VERIFIED`) that sends a code; a reset is
  `/email-otp/request-password-reset` then `/email-otp/reset-password`,
  which ends every session. A code lasts 10 minutes, is void after 3
  wrong tries, is stored encrypted and is the same code while it lasts, so
  asking again never voids one already sent. Every code mail goes through
  `AccountMails`, which sends an address at most one a minute and five an
  hour (the `code_mails` table); held, the answer is unchanged and nothing
  is sent. The mail's hour does not bound guessing, since Better Auth
  stores a new code with new tries when the last is used up whether or
  not its mail goes: `CodeTries` does. Every served path that checks a
  code (`verify-email`, `check-verification-otp`, `reset-password`) first
  takes one of the address's 15 tries an hour (`codeTriesAnHour`, the
  `code_tries` table, counted for any address, with an account or not),
  in a `before` hook in `Auth.ts`; past them it is a 429
  `TOO_MANY_CODE_TRIES` with `Retry-After`, before the code is looked at.
  Better Auth's paths for signing in by code alone, changing an address
  and links instead of codes are not served (`notServed`). Whatever the
  setting, a password sign-in and a sign-up, with mail every code path,
  and with passkeys every passkey path but listing, are limited per
  `cf-connecting-ip` in Better Auth's `rateLimit` table (429 with
  `Retry-After`); every other path is never counted, so reading a session
  writes nothing. The dashboard offers the code, its
  sending again and a reset only where `GET /v1/sign-in` says `mail`
  (`pages/signin/`); a code and a password are `Schema.Redacted` from the
  moment the form is read, and the address may be in the address bar.
  It offers passkeys only where `GET /v1/sign-in` says `passkeys` and the
  browser can use one.
- **Invitations.** Only with mail; the dashboard's screens are in
  "Inside the dashboard". A member whose role lets them
  (`WorkspaceRole`: an owner or an admin; this deployment has the
  organization plugin's three default roles and no others) invites an
  address with a role no higher than their own, at
  `POST /v1/workspaces/<id>/invitations`; lists, sends again and revokes
  beside it. The person invited reads, accepts and declines at
  `/v1/invitations/<id>`. These are the API's own endpoints
  (`InvitationsGroup`, `Invitations`), which decide with `Access`
  (`toInvite`, `toManageInvitations`) and then call the organization
  plugin's server API as the person asking: `ApiWorker.ts` passes it the
  request's own headers (`asCaller`), so the plugin's checks run a second
  time, as that person. The plugin's own invitation endpoints are served
  on no deployment (`invitationPaths` in `Auth.ts`). An invitation lasts 7
  days; inviting an address again revokes its pending one and makes
  another; sending again keeps the identifier and gives it 7 days. One rule
  holds for all three: only someone who may give a pending invitation's
  role may replace, send again or revoke it. To anyone else it is not
  listed, and sending it again or revoking it is `InvitationNotFound`;
  inviting its address is `Forbidden` before anything is written
  (`Access.toInvite`, given the roles of what it would replace, from
  `InvitationRepository.pendingFor`), and the dashboard draws no Send
  again or Revoke on such a row. Replacing revokes exactly the invitations
  it checked, by identifier, through the plugin as the caller, and then
  asks for the new one; the plugin replaces nothing itself
  (`cancelPendingInvitationsOnReInvite: false`) and refuses while another
  is pending, so one made between the read and the write stands and the
  invite is `InvitedMeanwhile` (409). An invitation's role never changes
  once made, which is what makes revoking by identifier sound. Sending
  again is the one write to an invitation that does not go through the
  plugin, which resends only by address (and with nothing pending makes a
  new one): `InvitationRepositoryD1.sendAgain` gives the row checked a new
  expiry in one conditional statement, only while its identifier,
  workspace, `pending` status and role still match; no row written is
  `InvitationNotFound`, with nothing changed or mailed. Nothing else about
  an invitation is written directly. An address `EmailAddress` takes and
  the plugin refuses (`INVALID_EMAIL`, such as two dots in a row) is
  `AddressNotInvitable` (400, `field: "email"`), not a store failure;
  `EmailAddress` stays as loose as it is, since the operators' sign-up
  list shares it. Only
  the account with the invited address, confirmed, may read or answer
  one: anyone else is answered `InvitationNotFound` exactly as for an
  identifier that never was, and an unconfirmed account
  `AddressNotConfirmed` whatever it asks, so an identifier is safe to
  guess at. The mail (`WorkspaceInvitation`) has one link,
  `<web origin>/app/invitations/<id>?email=<address>`, from the web origin
  the stack bound (`WebOrigin.ts`). An address is mailed at most three
  invitations an hour, from anyone (`InvitationMails`, the
  `invitation_mails` table, counted apart from codes so an invitation
  never holds back the code that follows); a held one is `InvitedRecently`
  before anything changes. One client address sends at most ten a minute
  (`ClientLimits`, the `client_counts` table), since the sign-in system's
  limits cover only its own paths. With mail off every invitation
  endpoint answers 404 `MailOff`. An address with a pending invitation
  may sign up (`InvitedAddresses`).
- **The dashboard.** A browser never calls the API Worker's address. It
  calls the web Worker's, which passes `/v1` and `/api/auth` on over a
  service binding (`apps/web/src/worker/Forwarded.ts`), so the session cookie
  belongs to the dashboard's own origin. A WebSocket upgrade on those paths
  (the relay's) is passed on too, as the raw request, so the API Worker's
  101 and its socket come back whole. The dashboard asks who is looking
  first (`GetViewer`): `Local` when sign-in is off, and otherwise a person
  or nobody, and someone signed out is shown the way in at whatever address
  they opened. While it shows an environment it holds that environment's
  watcher socket (`services/Watcher.ts`, docs/relay.md, section 1), on its
  own origin with the scheme made `ws`/`wss`: the browser sends the
  session cookie, the API Worker lets it in only from the dashboard's
  `Origin`, and script holds no credential for it. With a PostHog
  project's token set, the web Worker also passes `POST /ember/e/` (and
  `/ember/i/v0/e/`) on to PostHog's ingest host
  (`apps/web/src/worker/AnalyticsProxy.ts`) with the body, its type and
  nothing else: never the session cookie, `Authorization` or the caller's
  address. A body is read no further than a megabyte, whatever length it
  declared, and the answer is a status alone: PostHog's body and its type
  are never served from the dashboard's origin. Without a token the path
  is answered as any unknown path.
- **Hourly analytics.** Only the hosted admin Worker reads the server
  totals for export. Web and API can enqueue a fixed label. These queue
  messages carry no visitor ID. The admin Worker sends a new request to
  the configured PostHog regional capture host with redirects disabled.
  Only the hour, metric, count, synthetic IDs and capture settings leave.
  There is no public export route. See [PostHog](growth/README.md#posthog).
- **The relay.** `dh listen` upgrades
  `/v1/environments/<id>/relay` on the API Worker, beside the `HttpApi`
  router, with the credential every command sends, as a bearer token. A
  watcher (`dh tail`, the dashboard) upgrades the same path with `events`
  in the query; the dashboard's goes through the web Worker and carries its
  session cookie, since a browser cannot set a header on a WebSocket. The
  API Worker resolves the principal exactly as `Authentication` does (one
  piece of code, `apps/api/src/Principals.ts`), refuses a credential that
  is not in an `Authorization` header (a cookie) unless the `Origin` is the
  dashboard's (the web origin alone, never the admin origin's:
  `apps/api/src/TrustedOrigins.ts`), checks `Access.toEnvironment`, and passes the upgrade to the object
  with the principal in a header it sets itself
  (`apps/environment/src/PrincipalHeader.ts`, a contract between our own
  Workers, not the client's), replacing any the caller sent. A refusal is
  a 401 or 403 with the API's own error body and never wakes the object. A
  socket lives at most an hour, so access is checked again within one.
  When the object accepts a listener's socket (a 101 for a `Connect`
  query, never a watcher's), the API Worker records the machine's name and
  the time on the environment's row in the directory
  (`Environments.recordMachine`) before passing the 101 on, bounded, and
  logs and passes over a control database that cannot answer: the upgrade
  never fails for it. When the directory had no machine for the
  environment, it is the first ever linked, and the API Worker puts
  `MachineLinked` on the notices queue (which environment, never which
  machine; docs/notices.md). Every answer that carries an environment carries it
  as `machine` ("linked from a machine"). It is never cleared; whether the
  machine is online is the object's `presence`. A watcher is told when
  that changes (`ListenerChanged`, from `fetch` and `webSocketClose` in
  `RelaySockets.ts`), never told what it changed to.
- **Saved views.** `SavedViewsGroup` (`GET` and `POST
/v1/environments/<id>/views`, `PATCH` and `DELETE` on
  `/views/<viewId>`), behind `Authentication`, served from the control
  database by the API Worker, never the admin API. `Access.toOwnViews`
  says whose views a caller manages: a person's own, once they may reach
  the environment, and never another member's (a view of anyone else's is
  `SavedViewNotFound`, as one that never was); with sign-in off the
  stack's developer's, as `local`; a key is `Forbidden`. A name and a
  search are checked after access (`InvalidSavedView`, 400); the 51st is
  `TooManySavedViews` (409), refused by the insert itself.
- **A plan's limits, and what a workspace used.** Only with billing on
  (`DURABLEHOOKS_BILLING`, docs/billing.md); off, none of this refuses
  anything. The API Worker holds a workspace to its plan before the use
  case runs, after `Access` has said the caller may do the thing at all
  (`PlanLimits.ts`, the rule in `contexts/billing`'s `Limits.ts`, the
  counts tenancy's `WorkspaceSizes`), refusing with `PlanLimitReached`
  (403: the limit, the plan, its number, and a message `dh` prints as it
  is): a third environment on Free (a member's local one never counted
  or refused); an invitation where members and pending invitations make
  three (not counting one it replaces), and accepting one where the
  members already do; a third Free workspace a person owns, also in the
  organization plugin's `beforeCreateOrganization` (`Auth.ts`), so its own
  route is held too; routing applied with a destination given more
  retries than the plan's (Free 9; a connection gives none, so connecting
  asks nothing of the plan). A workspace already past a limit keeps what
  it has. `GET /v1/workspaces/<id>/usage` (`UsageGroup`) answers the plan,
  the period, the billable deliveries used in it from the ledger, the
  state and each environment's share, to a member or a key of one of its
  environments (`Access.toWorkspaceUsage`); with billing off,
  `{ billing: false }`.
- **A local environment.** `POST /v1/workspaces/<id>/environments/local`
  answers the caller's own local environment in that workspace, making it
  the first time (`Environments.local`, behind `Access.toWorkspace`): only
  a person, only their own, and asked twice at once it is still one (a
  unique index on `workspace_id` and `local_to`, and an insert that does
  nothing on conflict). `GET /v1/addresses` also says the API's own
  address (`api`), which the dashboard prints in `dh login --api-url`.
- **The CLI's target.** Which API, credential and environment a command
  uses is decided in one pure function, `apps/cli/src/Target.ts`, from flags,
  environment variables and the file `dh` keeps (`Credentials.ts`). Change
  the order there, and in its table of tests, not in a command. Told
  nothing, with nothing remembered, `dh` goes to the hosted API
  (`Dh.hostedApiUrl`, `https://api.durablehooks.com`); `--local` and
  `dh use local` (kept as `current: "local"`) mean the dev stack. Where
  ingest is, `dh` is never told: it asks the API it talks to
  (`GET /v1/addresses`), as the dashboard does (`GetAddresses`).
- **Ingest.** The address in `/in/<address>/<source>` is an environment's
  slug, looked up in the directory on every webhook: nothing is cached
  yet. With sign-in off it is `local` or an environment identifier, and
  nothing is looked up.
- **The control plane.** Whoever runs the hosted service works in the
  admin Worker (`apps/admin`), on an origin of its own, and only there:
  its API (`packages/api/src/AdminApi.ts`) is a separate `HttpApi` that
  the public API Worker never serves, under paths the web Worker's
  forwarder passes on only to the API Worker, which does not have them.
  An operator is an ordinary account whose address is on the operators'
  list (`contexts/tenancy/src/application/Operators.ts`, read through the
  `OperatorList` port), checked on every request; nothing stored makes
  anyone one. The list is a secret, `DURABLEHOOKS_OPERATORS`, in the
  account's Secrets Store, which whoever runs the service sets by running
  the bootstrap stack (`bootstrap/`) with the whole list, checked first
  (`OperatorListValue`). The Durablehooks stack never sets it on a deployed
  stage: it looks it up and binds it, read-only, to the admin and API
  Workers (`adapters/secrets-store/src/OperatorListSecret.ts`), and a
  deploy that cannot find it stops. The two stacks take its name from one
  module (`OperatorListSecretName.ts`). Under `alchemy dev` and the tests
  the stack makes it in the simulator from the `DURABLEHOOKS_OPERATORS`
  variable instead, so the same binding and code run. A Worker keeps what it read for 30
  seconds (`CachedOperatorList.ts`), so a change applies within that with
  no deploy; a list that cannot be read lets nobody in, as a 503.
  Cloudflare never shows a secret back, so the control plane's Operators
  screen (`pages/operators/OperatorsPage.ts`, `GET /v1/operators`,
  `People.operators`) shows the list as the Worker reads it, marked
  `Read-only`, each address beside its account (`No account` until it has one); it is never changed from there. Operators sign in on the admin origin, so its cookie is
  its own: it passes exactly sign-in, sign-out, the session and the two
  calls of a passkey sign-in on to the API Worker (`apps/admin/src/SignIn.ts`),
  answers a sign-in for any other address as a wrong password without
  passing it on, reads a passkey sign-in's answer before passing it on
  (an account that is not an operator's has the session it made ended,
  gets no cookie, and is answered as a passkey that could not be
  verified; an operator's is logged as `operator.passkey-sign-in` before
  the cookie is handed over), says with no credential whether passkeys
  are offered (`GET /v1/operator-sign-in`, `OperatorSignInGroup`, from the
  API Worker's own `GET /v1/sign-in`), and resolves the
  caller by asking the API Worker for the session the `Cookie` header
  carries, never an `Authorization` header, so `dh`'s bearer token does not
  work there. A request that changes something must carry its own origin
  (`SameOrigin.ts`). Everything an operator does goes through
  `OperatorLog.record`, which writes the action before doing it; sign-ins
  are recorded too. Once one has ended, the log tells its listener
  (`OperatorLogListener`), which the admin Worker fills with
  `OperatorNotices.ts`: whoever runs the service is told in Slack what was
  done, to what, why and how it ended (docs/notices.md, "The operator
  audit"), and nothing it does can change the action's result. With
  sign-in off it refuses everything. Its use cases
  are in `contexts/tenancy` (`SignUpAllowlist`, `People`,
  `TenantDirectory`, `Find`), each taking the `Operator`, so none can run without
  one; reads are not logged, changes are, with a dotted action name
  (`person.disable`) and a target. The log is read narrowed, if asked, to
  an operator, an action, an outcome or a target (`GET /v1/log`), which is
  a thing's history. `Find` (`GET /v1/directory/find`) takes whatever an
  operator pasted, read by `FindQuery.read` (`contexts/tenancy/src/domain`),
  which the control plane's app runs too, to refuse an API key's secret
  before sending it; the Worker looks nothing up for one, and puts the
  text in no span. An environment's own data it gets from
  the object, as the API Worker does, and copies into the admin contract's
  own Schemas field by field (`apps/admin/src/OperatorView.ts`): an operator
  is never shown a webhook's body or headers, nor any of a destination's URL
  but its host, nor a destination's name (the object's counts by
  destination are added up by host, from the object's routing), nor which
  machine listens (only whether one does). Of a source
  (`GET /v1/directory/environments/:id/sources`, `OperatorSources`), how it
  verifies and in which mode, whether it has a secret, its day's counts
  and how many are held now: never a secret, its last four or who set it,
  a check's steps, its last failure or the destinations it is sent to.
  Operators set, reveal, roll and check nothing of a tenant's secrets, so
  the log has no action for any of that. What they do to secrets is
  re-encrypt every environment's under the secrets key's sealing version
  (`SecretsKeyRotation`, `GET /v1/secrets-key` and
  `POST /v1/secrets-key/reseal`, through the `EnvironmentStore` port's
  `secretsKeys` and `resealSecrets`): it changes no secret, and each page
  of the walk (25 environments, five at once, in the order of their
  identifiers) is logged as `secrets-key.reseal` with the reason and no
  target. Of it they are shown versions, fingerprints, counts and
  environment identifiers: never a key, a secret, its name or last four.
  Never
  pass a public API type through to `AdminApi`. The directory's record
  reaches an operator as `EnvironmentEntry` (`domain/EnvironmentEntry.ts`), copied
  field by field from tenancy's `Environment` by `entryOf`, so a field added
  to `Environment`, such as its `machine`, reaches the control plane only
  if it is added there too.
  Usage it reads from the ledger (`UsageReads`), under
  `/v1/directory/usage`, apart from the directory's endpoints so the
  directory still answers when the ledger does not: the Overview (every
  tenant's totals and the window before's, a series, who was active, the
  directory's sizes from `TenantDirectory.sizes` and `People.count`, the
  busiest and most failing workspaces, the largest environments against
  the 10 GB an object may hold, and reports that could not be recorded),
  workspaces ranked by any meter or listed by id, one workspace with each
  of its environments, and one environment. `apps/admin/src/UsageView.ts`
  copies each into the admin contract's own Schemas: counts by meter name,
  identifiers, times, and names and slugs from the directory
  (`TenantDirectory.lookUp`), `null` where it no longer has them; of a
  report that could not be recorded, when, which environment and why,
  never the message it carried.
  [Growth](growth/README.md) at `/v1/directory/usage/growth` uses the same
  operator middleware. Membership and plan checks stay in the control
  database. Only aggregate counts, times, estimated revenue and an exclusion
  flag reach the browser. No workspace or environment ID is returned.
  An operator suspends, resumes and deletes an environment through
  `TenantDirectory`, which reaches the object through the
  `EnvironmentStore` port (the admin Worker implements it on
  `EnvironmentClient`). Suspending and resuming write the object first and
  the directory's copy (`environments.suspended_at`) after; the object is
  the truth, and the operator's view reads it. Deleting goes the other way:
  the keys, every person's saved views of it and the directory row, then
  `purge` on the object. Every step of
  each is harmless to repeat, so a failed action is put right by running it
  again; a delete for a row already gone purges again and succeeds.
  The control plane's app (`apps/web/src/admin`) is served by the admin
  Worker too: its built files are that Worker's static assets
  (`apps/web/dist-admin`, never the web Worker's `dist`), and every other
  `GET` that is not `/v1`, `/api/auth` or `/assets` gets its one document
  (`apps/admin/src/AdminShell.ts`), under a policy as strict as the
  dashboard's that is never loosened for the devtools, sent `no-store` and
  `noindex`. The app asks `GET /v1/operator` first: 401 shows the way in at
  whatever address was opened, 403 the way out.
- **The canary.** A canary is a customer of the service that knows what it
  sent, so it can say whether the service did right by each event
  (`packages/api/src/Canary.ts`). Ours is Acme (`acme/`), in another
  Cloudflare account, so everything it does to the service it does over
  the public internet with an environment's API key, as any customer
  does: it asks the API where ingest is, applies the routing its
  scenarios need, sends, receives at its own public `/hooks/<receiver>`,
  and reads requests, deliveries and attempts back. It has no other way
  in and is given none. It sends nothing on its own: a run
  (`POST /runs` of `CanaryApi`) sends one event of each scenario asked
  for, or of every one, and its cron only checks what was sent, making no
  fetch to the service when nothing is open. Its receivers take an
  arrival only with the event's token beside the event's name
  (`x-acme-token`, an HMAC only Acme can make): a name is no secret, and
  without the token anybody could record arrivals. What Acme itself failed
  to do is never reported as the service's doing: an event whose send it
  did not record is judged on what arrived, or forgotten at its deadline,
  and never sent again (ingest does not deduplicate); an event's name has
  a random suffix, so none is made twice, and only the run whose insert
  made an event sends it. A
  check's verdict is saved only over the event as that check read it (a
  revision every arrival advances, in the arrival's own statement, by a
  trigger); `wrong` is for good, and an arrival for an event already
  `right` opens it again. A replay is asked for only by the check whose
  write claimed it, and never again once it may have reached the service.
  Two scenarios hold the service to signatures (`verified`, `forged`),
  each with a source of its own that verifies as Stripe, with a secret
  Acme derives from its own and sets through the API, and checks Acme
  wrote from the docs: every attempt of a verified webhook carries a fresh
  Stripe signature and a valid one of ours; a forged one is answered 401
  and never arrives; a run lists it among what it sent all the same. A
  service that is behind (it refuses routing with `sources`, drops it, or
  has no secret endpoints) is not sent those two: a run sends the rest of
  what it was asked for and says why it left them out (one asked only for
  them sends nothing, `CanaryCannotSend` with that sentence), their report
  line says why, and every other scenario runs as ever, so a canary ahead
  of the service is never wrong about it.
  Its report
  (`CanaryApi`) is behind a bearer token of its own. The admin Worker
  reads that report server-side (`packages/api/src/CanaryClient.ts`), with a
  client derived from `CanaryApi`, sending the token and nothing of the
  operator's request, each read bounded to 10 seconds, and serves it to
  operators as `CanaryGroup`; the browser never reaches the canary, so the
  control plane's policy is unchanged. Reads are not logged, as no read
  is. An operator runs the canary the same way (`POST /v1/canary/runs`,
  the canary's own `CanaryRunRequest` and `CanaryRun`): the admin Worker
  calls the canary's `POST /runs` inside `OperatorLog.record`, as
  `canary.run` with the scenarios asked for as its target (`*` for every
  one) and no reason, since a run only sends webhooks into the canary's
  own environment; with no canary nothing is attempted or recorded. A run
  is bounded to 60 seconds outside the log's row, so one cut short is
  recorded `interrupted`, and it is never sent again: ingest does not
  deduplicate. The canary's refusals pass through as they are
  (`CanaryUnknownScenario` 400, `CanaryCannotSend` 503), and a canary
  from before runs, which answers 404, is `CanaryUnreadable`
  `unsupported`. Where the canary is and its token are two settings of the admin
  Worker, `DURABLEHOOKS_CANARY_URL` and `DURABLEHOOKS_CANARY_TOKEN`: both
  or neither, and an `https` origin (plain `http` only to `localhost` or
  `127.0.0.1`, since the token goes with every request). Neither is no canary:
  `{ report: null }`, and `CanaryNotConfigured` for its events and runs. A
  canary that cannot be read is `CanaryUnreadable` (502: `unreachable`,
  `refused`, `unreadable` or `unsupported`), which says nothing about the
  service. The notifier reads the same report with the same client and
  settings every five minutes, and says in the alerts channel when the
  canary has stopped checking (by `mayHaveStopped`, the Canary screen's
  own rule: when it last checked, alone, since a canary nobody has run
  has sent nothing and is not stopped) or cannot be read
  (docs/notices.md, "The checks"). What the canary finds wrong with the
  service it says in Slack itself, with code of its own and the
  `ACME_SLACK_WEBHOOK_URL` its bootstrap gives its deploy: the service
  out of reach and back (from the calls its runs and ticks made, never
  from a tick that made none), events wrong, a scenario right again,
  each on a change of state, kept in its ledger so it is told once
  (`acme/src/application/Telling.ts`; docs/notices.md, "Acme's own"). It
  is outside the service, so it can say the service is down when the
  notifier cannot.
- **Slack's channels.** Which Slack channels notices go to is chosen by an
  operator in the control plane (`SettingsGroup` in
  `packages/api/src/AdminApi.ts`, `GET` and `PUT /v1/settings/slack`),
  never a setting of the stack: the bootstrap gives CI only the app's bot
  token, `DURABLEHOOKS_SLACK_BOT_TOKEN`, which the stack binds to the
  notifier (it posts) and the admin Worker (it lists, never posts). The
  read asks Slack each time (`auth.test` for the workspace and bot,
  `conversations.list` for the channels, through the `SlackWorkspace`
  port, `adapters/slack/src/SlackWorkspaceApi.ts`) and is not logged.
  To turn off Deploys alone, the submitted revision and all other IDs
  must match the saved choice, including nulls. The server keeps the
  saved destinations without asking Slack to list them. Every other save
  requires Slack to list each selected channel and confirm membership
  (`check` in `contexts/notices/src/domain/SlackChannels.ts`). A refusal
  returns 400 and records nothing. Both paths write to `notice_channels` inside
  `OperatorLog.record`, as `slack.channels` with the reason the operator
  gave and the target `slack`/`channels`, labelled with the revision and names
  chosen (`apps/admin/src/SlackSettingsView.ts`). Each successful revision
  keeps all four destinations. A failed confirmation does not undo the
  saved choice or its log entry. The Slack confirmation omits both the
  channel names and the reason, which can name private channels. The
  cutover migration prevents older workers from reading or rewriting
  the old route. A stale replacement fails with 409 and
  leaves the current audience unchanged.
  With no token, the read says `NotSet` and a choice is `SlackNotSet`
  (409). The notifier reads the choice through a 30-second cache of
  finished answers (`CachedChannelChoices.ts`), and reads it past the
  cache for deploys and the notice of a choice.
  Nothing is posted while nothing is chosen.
  A deploy notice can reply to or edit a start only in the configured
  Deploys channel. The queue accepts no commands to edit a message in a
  previous channel. Each post and edit checks the route independently.
  Disabling Deploys suppresses writes from the next check onward.
  A request that passed its check before a save can still finish.
- **Secrets.** An environment's secrets are a source's (the provider's,
  which its webhooks are checked with) and a destination's (ours, which
  every delivery to it is signed with). Whoever may reach the environment
  (`Access.toEnvironment`), an API key included, may set, roll and remove
  a source's, and reveal and roll a destination's: `dh secrets set`
  belongs in CI, and the canary needs a destination's. A provider's secret
  is never shown back to anyone, only its last four; a destination's can
  always be revealed, and is made the first time it is needed. Every
  answer under a secret's path is `no-store` (`apps/api/src/NoStore.ts`).
  Each is kept in the environment's own database, encrypted with
  AES-256-GCM under a key derived (HKDF) from the secrets key's sealing
  version and the environment's identifier, bound to where it is stored
  (`adapters/secrets-store/src/AeadCipher.ts`), and opened with the version
  its row names. The secrets key has versions, listed in the keyring
  (`adapters/secrets-store/src/SecretsKeyring.ts`), each a Secrets Store
  secret the bootstrap makes (`DURABLEHOOKS_SECRETS_KEY`,
  `DURABLEHOOKS_SECRETS_KEY_<n>`); only the environment Worker binds them,
  read-only, and secrets are encrypted and decrypted only inside the
  object, which re-encrypts its own under the sealing version
  (`resealSecrets`) for a rotation. No key ever leaves the object: what it
  says of one is a fingerprint (`secretsKeys`). Rotating it is the control
  plane's: its Secrets key screen shows each bound version's fingerprint
  and walks every environment's `resealSecrets` (docs/signatures.md, "The
  secrets key's life"). The config file never holds a secret.
  An environment's alert webhook (docs/definition.md, "Alerts") is a
  secret too, a Slack incoming webhook's address being its credential: set
  by whoever may reach the environment (`PUT /v1/environments/<id>/alerts`,
  `Redacted` from the payload on, and refused unless public on a deployed
  stage, as a destination is), kept in the same database encrypted on the
  same keys (`AlertsCipher.ts`, with additional data of its own, so it
  never opens as a secret nor a secret as it), re-encrypted by
  `resealSecrets` with them, never answered by the API (its host and last
  four only, every answer under `/alerts` `no-store`), and decrypted only
  in the object, for the alerter, on a call nothing logs or spans
  (`alertWebhook`), which posts to it with no span recording it.
- **Who may sign up, and who may sign in.** Better Auth asks
  `SignInPolicy` (`contexts/tenancy`) from two hooks in
  `apps/api/src/Auth.ts`. Sign-up: an address on
  `DURABLEHOOKS_SIGNUP_ALLOWLIST` (optional; the hosted service does not
  set it), one an operator added (`sign_up_allowlist`), one with a pending
  invitation to a workspace (only with mail), or an operator's
  own, which is how the first operator gets in. A deployment may open
  sign-up to anyone (`DURABLEHOOKS_SIGNUP_OPEN=true`, `SignUpOpen` in
  `contexts/tenancy`, read in `apps/api/src/OpenSignUp.ts`): off unless
  set, a value other than `true` or `false` stops the deploy, and `true`
  stops it too where there is no mail, since a code to the mailbox is
  then the only proof of an address. Open, an address nothing above allows
  may sign up as well, asked last, so a store or operators' list that
  cannot answer is still a 503 and never a yes. It goes through the same
  hooks, limits and confirmation, grants no operator (that is only the
  operators' list) and lets no disabled account in. Nothing at run time
  changes it: no endpoint, no control plane switch; the admin Worker only
  reads it, for `GET /v1/sign-up/mail`'s `open`, which the Sign-up screen
  shows. `prod`'s deploy step passes `vars.DURABLEHOOKS_SIGNUP_OPEN`,
  `false` when none reaches it (`.github/workflows/deploy.yml`). It is set
  only as the `production` environment's variable and closed by setting
  that to `false`: GitHub would otherwise fall back to a repository or
  organization variable of the name, which could open it unseen
  (CONTRIBUTING.md, "Opening sign-up"). Without mail the API no longer
  requires a confirmed address, so accounts left unconfirmed by open
  sign-up are disabled before mail is ever turned off.
  With mail, an operator
  adding an address also mails it a link to the dashboard's sign-up
  (`SignUpInvitation`, `<web origin>/app/sign-up?email=<address>`; the
  admin Worker is bound the sender and, by the stack, the web origin,
  `DashboardOrigin.ts`), logged as `sign-up.invite` inside the
  `sign-up.allow`; a mail that did not go leaves the address added, says
  so in the answer (`mail`) and fails that row of the log. The operator
  can send it again (`POST /v1/sign-up/addresses/invite`,
  `sign-up.invite-again`), within the same three an hour. The control
  plane's Sign-up asks `GET /v1/sign-up/mail` (`SignUpMailing`) whether
  mail is sent, says whether an address's mail went, and offers "Send the
  mail again" only then. With mail, a sign-up is
  also asked in a `before` hook, so one that may not is a 403 rather than
  Better Auth's answer for an address that has an account (the next note
  of the traps). A new session: any account
  an operator has not disabled (`disabled_accounts`). Disabling writes that
  row, then deletes the account's sessions; with no session cached in a
  cookie, nothing else is checked per request. A database or an operators'
  list that cannot answer is a 503 from the hook, never a yes. A new
  account and a new workspace are announced (docs/notices.md): `Auth.ts`
  sends `SignedUp`, with which of the four let the address in
  (`SignInPolicy.admission`: `listed`, `added`, `invited` or `operator`),
  or, for `open`, `admission` null and `open: true`, a field of its own so
  a notifier deployed before it still decodes the notice,
  from `user.create.after`, in the background (with mail, waited for, as
  Better Auth's other background work is there),
  and `WorkspaceCreated` from the organization plugin's
  `afterCreateOrganization`, on the notices queue. Neither can fail or
  hold up what it announces.
- **The control database** is one D1 database. Better Auth owns its tables
  (users, sessions, organizations, members, device codes) and migrates them
  when the stack deploys, among them `verification` (codes, encrypted)
  and `rateLimit` (the limits' counts). Ours (`environments`, `api_keys`,
  `operator_log`, `sign_up_allowlist`, `disabled_accounts`, `code_mails`,
  `code_tries`, `invitation_mails`, `client_counts`, `saved_views`,
  `workspace_plans`) are in `adapters/d1`;
  `environments` also keeps the machine each was last listened to from
  (`machine_name`, `machine_connected_at`) and the member it is local to
  (`local_to`). A
  workspace is a Better Auth organization: it is created through Better
  Auth, and membership is read from its `member` table. The admin Worker
  binds it too, for the operator log and its use cases, and reads Better
  Auth's `user`, `session`, `organization`, `member` and `invitation`
  tables through `authTables.ts`; it deletes `session` rows to sign a person out, and
  never reads a session's token.

## Hosted closure

A POST to `/v1/workspaces/:workspaceId/close` requires the dashboard origin
and a cookie session created within 15 minutes. API keys, bearer sessions,
open access and self-hosted installations cannot use it. The signed-in
person must be the only member and an owner. The literal confirmation
is `DELETE WORKSPACE` or, to remove the account and its final workspace,
`DELETE ACCOUNT`. No caller can supply another account ID.

Check the local plan and reservation, then ask Polar about a linked
customer. Missing provider access or an inconclusive response blocks
closure. A native D1 batch checks ownership, invitations, memberships
and plan revision again. A successful claim fences future environment
and plan inserts, queues the environment IDs and revokes directory access,
API keys and saved views. Account deletion also removes device codes and
uses the auth database's cascades for sessions, credentials and passkeys.

Meter moves up to 25 oldest jobs to the back of the queue every five
minutes before attempting them, so failures cannot block later jobs. It attributes
usage, purges each object and records its final reports before removing
the job. A failed step leaves the job for another sweep. Until purge,
previously scheduled deliveries can still run. Billing, usage, audit and
provider records follow their own retention. The closure fence retains
only a workspace ID and random request ID.

A kept inbox URL points directly to an environment ID. With sign-in on,
ingress checks that ID before reading the upload. For both ordinary and
kept URLs the object checks the original ID again after reading the body
and verifying the signature, just before admitting the request for storage.
An absent row returns 404 and a failed lookup returns 503.

EnvironmentHost uses a private Directory Worker with no public route.
The host can check an environment ID for existence but has no Control
database binding. The host records the ID from the API-authorized relay
path on upgrade. It checks when a listener asks for work and again after
signing, before persisting the claim. A refusal consumes no lease or
legacy handoff. It checks before opening a watcher socket or reading the
cursor for its greeting, then again before each page of changes and each
listener announcement. Each check costs a service call and a directory read,
with a one-second timeout. Runtime heartbeats need no read.

A missing ID or row closes the socket. An outage also closes watchers
and blocks new claims. A listener can still settle an existing matching
claim during an outage so that a completed HTTP call is not repeated
solely because its acknowledgement was lost. No new job is sent on
that authority. Missing and superseded reports receive only their submitted
IDs in `Forgotten`, so the listener can discard them and finish its other
reports. An explicit revocation overrides this exception.

The final directory read is the admission point. Control, object storage
and socket sends do not share a transaction. An operation that passes
its final check before closure can finish afterwards. A lookup before
the upload or before selecting a job is insufficient on its own.

### Enabling hosted closure

The stack deploys in one operation. Neither deployment nor migration
approves closure. The Control database starts with an empty
`closure_readiness` table. Leave it empty until an operator has verified
all of the following in the target stage.

- Check the active Worker versions and bindings. Ingest must consult the
  directory. EnvironmentHost must reach the private Directory service
  for claimed inboxes, watchers and listeners. Directory must read the
  same Control database as the API and have no public route.
- Check that Meter has the five-minute trigger, can read the purge queue
  and can call the compatible EnvironmentHost. Verify a successful sweep.
- Exercise revocation, final usage and purge with synthetic fixtures in an
  isolated stage running the same versions. Never delete customer data as
  a readiness test.

Only after verification, record approval in that stage's Control database.

```sql
INSERT INTO closure_readiness (protocol, verified_at)
VALUES ('closure-v1', CURRENT_TIMESTAMP) ON CONFLICT(protocol) DO NOTHING;
```

Reload Settings and check that `GET /v1/sign-in` reports `closure: true`.
That flag only controls visibility. The API checks approval on submission
and again in the revocation transaction. Use a new protocol identifier
for incompatible changes so an earlier approval cannot carry over.

### Rolling back hosted closure

Before rolling back any of these Workers, pause new closures in Control.

```sql
DELETE FROM closure_readiness WHERE protocol = 'closure-v1';
```

Verify that `GET /v1/sign-in` omits `closure`. An already open Settings
page cannot submit a new closure after approval is withdrawn.
Keep the directory checks and purge-capable Meter running.
The previous Meter does not consume `pending_purges`. If it was restored,
restore the compatible consumer and checks immediately. Inspect the
Control database with this read-only query after each five-minute sweep.

```sql
SELECT count(*) AS remaining FROM pending_purges;
```

With new closures disabled, verify the count reaches zero before reverting
the drain. Investigate persistent jobs in Meter's purge error logs and
restore the failing dependency. Leave the migration, fences and jobs
intact. Reverting the API cannot undo revocations, erase retained payloads
or recall deliveries made during a gap.

## Hosted MCP

The dashboard forwards `/mcp`, its OAuth endpoints and discovery documents
to the API Worker. They are registered only with sign-in and a configured
web origin. Public clients register exact HTTPS callbacks or HTTP loopback
callbacks. Check the displayed callback origin because client names are
self-declared. The authorization code lasts two minutes and needs S256 PKCE.
Token exchanges are conditional D1 writes. The access token lasts at most
15 minutes. Refresh rotates the token and reuse revokes the family.

A grant binds one client, signing session, user, resource and environment
for an hour, day or 30 days. The MCP resource accepts only its own bearer
tokens. The ordinary tenant API does not accept them. Each call checks
the signing session and current environment membership. A grant cannot
switch environments. Only requested scopes are offered and all writes
start unchecked. The server filters tool discovery and enforces scopes
on calls. Read tools return allowlisted fields, excluding raw content,
addresses, headers and credentials. Treat event metadata as untrusted.

A confirmed write creates a ten-minute proposal, with an encrypted input
and summary. The random link key stays out of the database. Keep review
links private. The matching user must open it in a signed-in browser and
submit the same-origin form. The server rechecks the grant, access and
scope. Only the first conditional claim can execute. Execution checks the
routing version, including at the environment object for reviewed mutations.
A provider connection still needs the separate provider handoff.
Actual delivery follows the platform's usual dispatch-time routing rules.
Bulk replay binds exact delivery IDs and can partially succeed. An
interrupted operation is never automatically retried.

Settings links to `/mcp/apps` for the user's grants, revocation and recent
activity. Activity lists names, tool, time, environment and status. It
omits arguments and results. An operation result is available to its grant
during the original ten-minute window. A later tool call prunes audit rows
30 days after that window. Environment deletion cascades to grants and
operations. No local CLI history is imported.

### Distribution and measurement

The public skill lives in `skills/test-webhooks` and in the CLI package.
Use the repository subpath for skills.sh installation. Direct file copies
avoid installer analytics. The root `server.json` describes the hosted
server for the official MCP Registry. Publish it separately only after
the public discovery documents, OAuth redirect and authenticated tool list
work on the advertised origin. Update its version on subsequent releases.

Use aggregate guide referrals, directory installs and npm downloads as
discovery signals. Keep the Connected apps audit history separate from
product analytics. Never join hosted activity to local projects or collect
offline test counts, payloads or keys. Exercise the packaged skill in CI for
local quality evidence.

The API checks the authorized environment against two deployment allowlists
before recording [internal MCP counts](growth/README.md#internal-hosted-mcp-investigations).
Customer investigations are excluded. Synthetic probe counts remain
separate from human activity. The optional `report_investigation_outcome`
tool is available only for enrolled human environments. It uses the
existing read grant and changes no tenant data. The agent must ask the
operator for permission for each submission. The server requires
`consent: true` and accepts only fixed choices. This is an assertion by
the caller, distinct from browser approval for a tenant write. No report
arguments enter the activity log or analytics queue.
