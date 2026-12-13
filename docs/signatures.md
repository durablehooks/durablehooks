# Signatures

The design, written on 2026-11-30, and what was built from it on
2026-12-01. It answers a gap
[definition.md](definition.md) named, "A late retry can fail a receiver's
signature check", with the way out it named: verify the sender's signature
at ingest and sign deliveries ourselves. It is also the first slice of
outbound, which needs the same secrets, signing and rotation.

**What is built.** All seven slices of the build plan, not yet deployed.

- **The signatures context**, `contexts/signatures`: the domain's three
  layers (`domain/Pattern.ts` and `domain/patterns/` (`Hmac`, `Token`,
  `Basic`); `domain/presets/`, seven of them, and `domain/Presets.ts`, the
  registry; `Scheme.ts`, a source's scheme ready to run) and what they
  run on (`Check.ts`, `FailureReason.ts`, `SigningSecret.ts`,
  `KeyLabel.ts`, `Rolling.ts`, `OurSignature.ts`, `DeliveryHeaders.ts`,
  `Fault.ts`, `SecretRecord.ts`, `SecretSummary.ts`, `SecretEvent.ts`); and
  its use cases (`application/Secrets.ts` on the `SecretRepository` and
  `Cipher` ports, `Verification.ts`, `Signing.ts`, `TestEvents.ts`).
  Checked by `bun test contexts/signatures`, each preset against its
  provider's published example.
- **The delivery context** keeps a verdict (`domain/Verification.ts`),
  holds what failed under `enforce` (`Requests.receive`), checks held
  requests again (`application/Rechecks.ts`), counts verdicts
  (`SourceVerdicts.ts`), and asks for a delivery's signing headers as it
  hands it out (`DeliverySigning`, `SigningUnavailable`).
- **Storage**, `adapters/sqlite`: the `secrets` table
  (`SecretRepositorySqlite.ts`), the verdict's columns and indexes on
  `requests` (`RequestRepositorySqlite.ts`), the verdict counts
  (`StatsRows.ts`) and the `requests_rejected` meter (`MeterRows.ts`), in
  four migrations. Checked by `adapters/sqlite/test` (`Secrets`,
  `Verification`, `Verdicts`, `VerdictCounts`, `Signing`, `CheckAgain`,
  `CheckAgainSigned`, `TestEvents`, `Migrations`).
- **The key**, `adapters/secrets-store`: `SecretsKeySecret.ts` (the
  binding), `AccountSecret.ts` (looked up when deployed, made in the
  simulator locally, shared with the operators' list), `CachedSecretsKey.ts`,
  `SecretsKeyValue.ts`, and `AeadCipher.ts`, the `Cipher`. The bootstrap
  makes it (`bootstrap/src/SecretsKey.ts`).
- **The object** (`apps/environment/src/EnvironmentCore.ts`) joins
  routing, delivery and signatures at receive, at hand-out, when a held
  request is checked again, for a test event and for the sources'
  overview. **The API**: `packages/api` (`Api.ts`'s `SecretsGroup` and
  `SourcesGroup`, `Sources.ts`, `SourcesVerify.ts`, `Verdicts.ts`,
  `CheckAgain.ts`, `TestEvents.ts`), served by `apps/api` (with
  `NoStore.ts` and `SetBy.ts`). **Ingest** answers a held webhook 401.
- **Test events**, `packages/fixtures`.
- **`dh`**: `dh verify`, `dh secrets`, `dh trigger`, `dh requests
verify`, and what `dh apply`, `dh routing`, `dh send`, `dh tail`, `dh
requests`, `dh activity` and `dh listen` say.
- **The dashboard**: a source's screen, the Verification card, the
  Requests filter, the destination's signing secret, "Verify in your
  code", the Overview's Held figure. **The control plane**: an
  environment's Verification section, held webhooks in its usage
  figures, and the Secrets key screen (the keys in use by fingerprint,
  and re-encrypting every environment). **The canary**: the `verified` and `forged` scenarios.
- **The docs**: `/docs/verifying-signatures` and
  `/docs/signed-deliveries`, and the pages they touch.

Checked on the object in Bun by `apps/environment/test/Secrets.test.ts`,
`Verifying.test.ts` (verifying, the sources' overview),
`CheckingAgain.test.ts` and `TestEvents.test.ts`; through the stack by
`test/integration/signatures.test.ts` (what the API refuses, `no-store`,
one environment's secrets not another's, ingest's 401),
`apps/environment/test/Signing.test.ts` (a retry's signatures made fresh),
`apps/environment/test/Taking.test.ts` (a machine's `Take` signed), `hosted.test.ts` (who may),
`apps/environment/test/Usage.test.ts` and `usage.test.ts` (the meter), `admin-tenants.test.ts` (what an
operator sees), `secrets-key.test.ts` (a rotation, as an operator does it and
without the walk); from
outside by the journeys
`e2e/journeys/local/verification.test.ts`, `listen.test.ts` and
`dashboard-signatures.e2e.ts`; and by `bun test acme`.

Every claim about how Cloudflare, Alchemy or Effect behaves that has not
been run carries **[untested]**.

**Before this is deployed,** run the bootstrap (`bun run bootstrap`, with
the operators as they are): it makes the secrets key, and a deploy of
`prod` to an account without the key stops and says so. Then take the
key's offline copy (`bun run bootstrap:key`; "The secrets key's life",
below). The key's path on a real account has never been run
**[untested]**: the bootstrap's kept key was applied on Alchemy's engine
with state in memory, its Secrets Store secret was checked against
Alchemy's source, and everything else ran in the local simulator.

## What was decided

| Decision                   | Choice                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where a secret is set      | From the dashboard or `dh`. The config file names how a source is verified and never holds a secret, since it is committed.                                                                                                                                                                                                                                                                                                                                                                  |
| A webhook that fails       | Under `enforce`: stored, marked failed, given no delivery, and the sender is answered 401. It can be checked again once the secret is right, and then it is delivered. Nothing is lost to a wrong secret.                                                                                                                                                                                                                                                                                    |
| Presets                    | Seven, each a file of data: Stripe, GitHub, Shopify, Polar, Standard Webhooks and Svix (we implement the format for signing anyway; they cover Clerk and Resend) and GitLab (the first on `token`), and any HMAC, token or basic authentication written out in the config file. Polar shares the Standard Webhooks scheme and adds subscription examples.                                                                                                                                    |
| How a destination verifies | Both ways. Every delivery carries a Durablehooks signature in the Standard Webhooks format, with a secret per destination (but for a sender's own `webhook-*` that are not a whole set: "Our signature", below). For a webhook that was verified, a provider signature that carries a timestamp is also made again, fresh, with the source's own secret, at every attempt, so the app's existing check keeps working; one that failed under `report` goes with its signature as it was sent. |
| How secrets are kept       | In the environment's own database, each encrypted (AES-256-GCM) under a key derived from the secrets key in Cloudflare's Secrets Store that the bootstrap stack makes, in versions, so it can be rotated. The data stays with its environment, and no database holds a readable secret.                                                                                                                                                                                                      |
| Switching a live source    | A source verifies in `enforce` (hold back what fails) or `report` (record the verdict, deliver anyway), so verification can be turned on without holding back live traffic by mistake.                                                                                                                                                                                                                                                                                                       |
| Who may manage secrets     | Mine, open to change: whoever may change the environment's routing (`Access.toEnvironment`), a key included, since `dh secrets set` belongs in CI and the canary needs a destination's secret. A key can already read every payload and reroute it.                                                                                                                                                                                                                                          |
| Can a secret be read back  | Mine: a provider's secret never through the API (only its last four characters, as Cloudflare does); a destination's signing secret always (as Stripe does), since `dh listen` prints it. One exception is in the nature of two patterns: a `token` or `basic` source's secret is the header its sender sends, so it is in every stored request from that source, and goes on to the destination with it.                                                                                    |
| Billing a rejected webhook | Not decided. It is counted apart (`requests_rejected`) so billing can leave it out.                                                                                                                                                                                                                                                                                                                                                                                                          |
| Adding a provider          | One file of data. A provider is a preset: a named filling-in of a pattern. Verifying, making a signature fresh, `dh verify`, `dh trigger`, the config file's types and the dashboard all read one list of presets, and none names a provider.                                                                                                                                                                                                                                                |
| Patterns to begin with     | Three, so the interface is proven by more than one. `hmac` (every preset above but GitLab), `token` (a shared token in a header, as GitLab sends) and `basic`. Hookdeck and Convoy both offer those three.                                                                                                                                                                                                                                                                                   |
| A timestamp's tolerance    | Checked: five minutes either way, as the providers' own libraries allow, changed per source with `toleranceSeconds`. Hookdeck does not check it at all for Standard Webhooks.                                                                                                                                                                                                                                                                                                                |
| Our signature              | On every delivery, with no switch to turn it off: it adds three headers a handler that does not check them ignores, and a switch can be added later without breaking anything, where one shipped now could never be taken away. Never over a sender's own `webhook-*` headers that are not Standard Webhooks': those go as sent, without ours.                                                                                                                                               |
| Replaying a held request   | Refused, and told to check it again: a replay never goes round verification.                                                                                                                                                                                                                                                                                                                                                                                                                 |
| A test event               | Mine, open to change: marked as one (`requests.test`) and shown as one, and every delivery of it carries `x-durablehooks-test: true`. Its request is counted on no meter (`requests`, `request_bytes`, `requests_rejected`); the attempts made delivering it are real sends, and are counted as any. The activity counts include it: it happened.                                                                                                                                            |

## What a person does

The measure is Stripe's: `stripe listen` prints the secret, `stripe
trigger` sends a real signed event, and a failed check says why. The
public pages say it for a person
(`apps/web/content/docs/verifying-signatures.md`, `signed-deliveries.md`);
this is what `dh` prints.

**Turning verification on.**

```ts
// durablehooks.config.ts
export default defineConfig({
  sources: {
    stripe: { verify: "stripe" },
    github: { verify: { as: "github", mode: "report" } },
  },
  destinations: {
    app: { url: "http://localhost:3000/webhooks", via: "listen" },
  },
  connections: [{ source: "stripe", destination: "app" }],
});
```

```
$ dh apply
→ acme-prod (env_01J...) at https://api.durablehooks.dev
Routing v4, applied 2026-12-01T12:00:00.000Z

https://in.durablehooks.dev/in/k3x9/stripe
  -> app (http://localhost:3000/webhooks, via dh listen)

Sources
  stripe  verifies as stripe
  github  verifies as github, report mode
Warning: github has no secret; its webhooks will fail verification (report mode). Set one: dh secrets set github
Warning: stripe has no secret; its webhooks will be held. Set one: dh secrets set stripe

$ dh secrets set stripe
Stripe signing secret (whsec_...): ········
→ acme-prod (env_01J...) at https://api.durablehooks.dev
Set stripe's secret, ending 9f2c
```

The warnings, one line each, are on stderr. The secret is prompted for without echo, or
read with `--from-env NAME` or from standard input (`-`). It is never an
argument, so it is never in a shell's history. `dh secrets set` takes a
secret for a source routing does not verify, and says on stderr what to
add to the config file.

**Sending a real-looking, signed event.**

```
$ dh trigger stripe payment_intent.succeeded
Received    req_01J...  verified (stripe)
Deliveries  dlv_01J...

$ dh trigger stripe --list
payment_intent.succeeded       A payment of $20.00 succeeded
checkout.session.completed     A Checkout session was paid for and completed
...

$ dh trigger stripe invoice.paid --fault stale
Received    req_01J...  held
Reason      Signed 10 minutes before it arrived; 5 minutes allowed.
            Stripe signs every attempt when it sends it, so a webhook sent again
            from a saved copy carries its old time.
Fault       stale (as asked)
```

The reason is said in the words, and with the hint, that `dh send` uses
for a held webhook, so the two say the same things. A source that
verifies as a preset with fixtures is offered that provider's events, and
naming none lists them; any other is offered none unless `--as
<provider>` chooses whose, and with neither `dh trigger <source>` sends
the small sample `dh send` sends. `-d` replaces the body and `-H` adds
headers, as `dh send` takes them. A test event held when no fault was
asked for exits 1, as a held `dh send` does; one held by the fault asked
for exits 0.

The service signs the event with the source's own secret, so the whole
path runs with nothing set up at the provider. `--fault` (`tampered`,
`stale`, `unsigned`, `wrong-secret`) makes one that fails, to see what a
failure looks like and what alerting does with it.

**Developing against it locally.**

```
$ dh listen
Listening to acme-dev (env_01J...) at https://api.durablehooks.dev as kais-mbp. Ctrl-C to stop.
  app  http://localhost:3000/webhooks
       Signing secret: whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw   (webhook-signature, Standard Webhooks)
       stripe: deliveries carry a fresh Stripe-Signature for your Stripe secret
dlv_01J...  delivered     41ms  http://localhost:3000/webhooks  200  text/plain  verified
```

Each delivery's line ends with `verified` or `failed verification` when
its source verified it, read from the job's own `x-durablehooks-verified`,
so no call is made. The secret is printed whole, on stderr, read through
the reveal endpoint; under `--json` it is not printed, and the line names
`dh secrets reveal --destination app` instead, as it does when the reveal
is refused or fails. Listening never waits on either: they are read in
a fiber of their own once the first connection is up, and printed when
they have been, so connecting and every delivery go on meanwhile. A source that
verifies with no secret adds that every webhook from it fails, and how to
set one.

The app's existing `stripe.webhooks.constructEvent` passes with the Stripe
secret it already has, on the first attempt and on a replay next week. An
app that would rather trust one secret for everything verifies ours with
any Standard Webhooks library. Only ours shows the delivery came through
Durablehooks; a handler may check either or both.

**Finding out why one failed.**

```
$ dh send stripe -d @event.json -H "stripe-signature: t=1,v1=abc"
→ https://in.durablehooks.dev/in/k3x9/stripe
Held        req_01J... (401)
Reason      No signature matched the secret ending 9f2c.
            Each Stripe endpoint has its own secret, test mode and live mode
            differ, and `stripe listen` signs with a secret of its own.
Fix the secret, then check again: dh requests verify req_01J...

$ dh verify --as stripe --secret-env STRIPE_WEBHOOK_SECRET \
    -H "stripe-signature: t=...,v1=..." -d @event.json --at 2026-12-01T12:00:00Z
```

`dh verify` runs the service's own check on the machine, with no service,
and prints each step; `--at` is when the webhook arrived, now when left
out. It takes a preset's name, not a pattern written out. After the
secret is fixed:

```
$ dh requests verify --failed --source stripe
→ acme-prod (env_01J...) at https://api.durablehooks.dev
Checked 50 again: 50 verified and queued
50 deliveries queued. Responses: dh deliveries list
```

`dh requests verify <id>` checks one and says what came of it (verified
and queued, with its deliveries and `dh requests deliveries <id>` for
their responses, or sent nowhere where no connection sends its source;
released, and why; still held, with the reason, its hint and the command
that sets the secret; or not held, with nothing done). Queued, never
delivered: checking again makes the deliveries, and the destination's
answer comes after. `--failed` goes batch after batch until none is
left, then says the line above, with how many are still held and the
reason most of them failed for. A test event still held failed as it
was made to: it is counted apart, never leads that reason and never asks
for a secret. Either exits 1 while a request from the sender it checked
is still held. `dh send`, `dh requests get` and a refused replay name the
command wherever they say a request is held.

**Rolling a secret.** `dh secrets roll stripe --keep 24h` takes the new
one and accepts the old for a day. `dh secrets roll --destination app
--keep 24h` makes a new signing secret, and deliveries carry both
signatures until the old one ends.

## The dashboard

- **Requests.** A badge beside the path for a verdict that failed and
  was delivered anyway: **Failed, delivered** under report mode (a
  verified one, the usual, is not marked), and **Test** for a test event.
  A held row says **Held** once, in its Deliveries column, never "Not
  routed", and has no badge beside its path. The
  filter is **Verification** (Any, Verified, Failed, Not checked), the
  API's own three, in the address as `verification`.
- **A request.** A **Verification** card: the verdict as a sentence
  (`domain/Verdict.ts`), then the check's steps under "Checked as" and
  the provider (its mark, its title, and a line that says it is the
  built-in preset, or configured in routing, and what it reads: "Preset ·
  HMAC signature in stripe-signature · within 5 minutes"), each passed or
  not: the header found, read, the timestamp
  within its tolerance (signed, arrived, the difference, allowed), the
  signature matched (which secret, by its last four, current or
  previous). On a failure, the reason in the signatures context's own
  sentence, the preset's hint apart, and "What to do". **Set secret**
  leads to the source's screen, and is offered only for the two reasons a
  secret puts right (`NoSecret`, `NoMatch`). **Check again** is offered
  only while the request is held; what it did is said in the endpoint's
  four outcomes until the page is left. A held request has no Replay
  button. Its timeline's Verify row says "Held" (in report mode "Failed,
  delivered"), and where its deliveries would be, its Deliver row
  "Skipped". For the two reasons a secret puts right, **Test a secret**: a
  secret pasted there is checked in the browser, with the signatures
  context's own check, against the request's body and headers and its
  arrival, under the scheme routing gives the source now (else the one it
  was checked as, if a preset), and is sent nowhere; it says "This secret
  verifies this request." or the reason, with the steps. One that passes,
  on a held request, once routing is read, is offered **Set as <source>'s
  secret and check again**, which tries it again, sets it with the one it
  replaces still accepted for a day (as a roll keeps one: one request
  passing says nothing of other senders) and checks the request again
  (`pages/requests/TrySecret.ts`). Under it, folded as
  "Use the terminal instead", the commands: `dh requests verify <id>`,
  and `dh verify --as <preset> --secret-env <SOURCE>_SECRET --at
<arrival> -H ... -d @body.json`, and a link to the CLI's docs.
- **Connections** leads with "Where webhooks go", a map of the last day
  (`domain/RoutingMap.ts`, drawn with `#ui/route-map`): each source
  routing names (its provider's mark and what it received), each
  destination (its health by the Overview's rule,
  `domain/DestinationHealth.ts`, delivered of what was owed and its last
  answer), and a line per connection, red and dashed to a destination
  that needs a person; a few sources only seen, faint. The map offers
  nothing to do: each fact is said once on the screen, and the tables
  under it say only what it does not, beside what acts on it. The head
  says where routing comes from and the version applied. Then Sources and
  Destinations as tables, whose two kinds of secret are said apart: a
  source's is its provider's ("Stripe signing secret ending a2ed"), a
  destination's is ours (its column is "Signing secret", in the
  Destinations table alone). A source's row: its provider's mark, its
  ingest address, its standing (`SourceSetup.standing`, "Held 2" with how
  many) and report mode, its secret's state (last four; or with none, by
  its mode: "Every webhook held", or "fails, delivered anyway" under
  `report`, `SourceSetup.secretState`), and what puts it right, **Add to
  config** for one only seen (the line for `connections` and `dh apply`,
  `domain/RoutingCommands.ts`). A destination's row: its address, how it
  is reached when not as usual (`via dh listen`, a timeout of its own),
  and its signing secret (**Reveal**, **Roll**). Sources only seen, past the
  fifty busiest, are said in one line under the table. "Verify in your
  code" is one card under the destinations, folded until it is opened,
  with Node.js, Python, Go and Ruby on the Standard Webhooks project's own
  libraries, and the HMAC by hand in Node (`domain/VerifySnippets.ts`,
  which the public docs show word for word), what a delivery carries
  (ours, never in place of a sender's own `webhook-*`;
  `x-durablehooks-verified` where a source verifies; a provider's
  signature made fresh; `x-durablehooks-test` on a test event's), and a
  link to that docs page; the variable is `DURABLEHOOKS_SIGNING_SECRET`,
  never the secret.
- **A source** (`/env/:id/sources/:source`, under the Connections tab):
  Connections and Overview show the policy (**Enforced** or **Report
  only**), never inferring a verified provider from test-inclusive counts.
  The detail page reads the sender's newest request with `origin=sender`
  (`queries/SourceEvents.ts`), filtered before pagination so test events
  cannot push it out of view, and the newest verified one before it only
  when that one is not verified: it failed, or was not checked while the
  source's check was off. The newest stays first, so **Last from** is
  never an older one, nor called verified. `origin` excludes generated tests; only
  `verification` says a signature passed. A rejection before the current
  secret was configured can still be held but does not establish that the current secret is failing. Each
  destination links to its signing secret. For a machine destination the
  CLI section includes the commands to load the key and start `dh listen`.

  What leads the main column is where its setup stands
  (`SourceSetup.progress`), read from the sender's newest requests and
  never from how the person arrived: a provider connected by sign-in
  lands on `#test-event`, but neither that, the address nor a secret says
  the provider sends to it. With no secret, the steps to connect its
  provider, drawn as `ConnectMachine`'s are: the address added at the
  provider (the address and the preset's `addressAt`, under the name once
  the sender has reached it), and the secret set (the secret's form
  itself, with the preset's `foundAt`, and what becomes of every webhook
  until then), the last step reached once there is a secret. Only a
  webhook whose check matched the secret in force certifies it
  (`SourceSetup.proofOf`). A check names the key it matched by its last
  four and by when its secret was set (`KeyLabel.setAt`), which nothing
  secret can be read from, so a roll to another secret ending in the
  same four characters is told apart; a held request checked again with
  the secret in force counts whenever it arrived. A verdict stored before
  checks said when, named by its last four alone, counts only if it
  arrived after the secret in force was set; one that
  verified before a roll is history, since the provider may never have
  been given the new secret. With a secret and nothing from the sender
  verified with it, **Waiting for <provider>**, live, with the sender's
  newest linked when it came before the current secret was set (a
  rejection then says nothing of this one; a success with a secret since
  replaced is **Verified with ending ..., before this secret was set**, or
  **Verified with an older secret ending ...** when it arrived since, with
  a kept secret whose overlap has ended or one ending alike),
  and folded under it **Check the endpoint at <provider>**: checks true whether it
  was connected by sign-in or by hand (one endpoint there sends to this
  address, where the provider lists its endpoints, its secret's last four,
  an event sent since), never a step to add one, which would register a
  second endpoint. The sender's newest failing with the secret in force
  is **Failing verification** (**Stopped verifying** after one passed
  with that secret), with why, the preset's hint, and **Roll secret**
  where a secret could put it right; the failures below never repeat the
  request it names, and the head says **Failing** though the day's
  counts, which include test events, would not. The sender's newest
  verified with a previous secret still accepted after a roll is
  **Signed with the previous secret**, with until when, head **Previous
  secret**. A test event never counts: it is signed with the very secret
  it is checked with, and test events are said apart while waiting. The
  head is read from the same evidence (`SourceSetup.standingOnScreen`),
  never from the day's counts: faults sent on purpose never make it
  **Failing**, and requests held now that are all test events (the overview's
  `heldFromSender` is 0, `SourceSetup.heldOnlyTests`; from a server that
  does not say it, every one among the newest failures read, and any not
  seen is taken as real) never make it **Held** or lead the screen, and
  **Held N** counts the sender's alone, but
  stay at the foot marked **Test**. What the sender's webhooks hold comes
  straight after the lead,
  and ahead of a verified newest, since releasing it is the work: its last
  failures, the five newest, with **See all** to the Requests list
  narrowed to the source and `verification=failed`, and **Check N
  again** once there is a secret to check with. It opens a confirmation
  and sends nothing yet: it reads the held ones afresh and says how many
  (from the sender, and whether test events are included, a checkbox
  left off), where each that passes is sent now by name (`via dh listen`
  for one reached that way), that those that fail stay held, and offers
  **Cancel**, focused first (Escape is Cancel), and **Check again**,
  which is disabled until routing is read and agrees with what was read
  of the held ones. Confirmed, it runs the bulk endpoint a batch at a
  time with the scope it showed (`through` the newest reviewed, `origin`,
  `expect` the destinations named and `routingVersion` when review opened), so a webhook held since, or a
  test event left out, is not taken, and a batch that would go anywhere
  else is refused whole (`CheckAgainScopeChanged`, nothing written) and
  the dialog asks for a review again. It says the batches' sum in one
  line, as `dh requests verify --failed` does, with deliveries
  **queued** rather than delivered, and **See requests** for their
  responses; the line stays after the last one is released. With only
  test events held it reads **Check test events again**. Failures that hold nothing are
  history at the foot, and none is no card. What only setup needs folds
  away with a control that stays: **Send test event**, only once it can
  be signed (a verifying source with no secret would send it unsigned,
  to fail), its result marked **Test** and its mark in the folded head.
  What it sends is one explicit choice, **Payload**: **Built-in event**
  (a fixture, or **Sample** with none) or **Custom body**, sent as typed
  with `content-type: application/json` and no provider headers. Only
  the chosen one is read on submit: a body left while an event is
  chosen stays in its field, hidden and disabled, never sent, an empty
  custom body is refused rather than replaced by a sample, and a submit
  drawn for another choice or fault is ignored. What is typed stays in
  the field, never in the Model or a message as plain text. Beside the
  button, before sending, what it does: **Delivers to** the source's
  destinations by name (`via dh listen` for a machine), **Not routed**,
  **Held** for a fault under `enforce`, or delivered anyway for one under
  `report`, and that the app receives it as a real webhook with
  `x-durablehooks-test: true`. Once set, the secret's card beside the
  facts shows which secret and when, with **Manage secret**, a toggle
  that stays put and says whether it is open (`aria-expanded`), opening
  the form that rolls it (how long the old one stays accepted: none, an
  hour, a day, seven days) and **Remove**; opening puts focus in the
  empty new secret's field, and **Cancel** or a roll puts it back on the
  toggle. A
  link to `#test-event` or `#secret` opens its section and does nothing
  more (`pages/sources/Linked.ts`). Report mode is a banner with the line
  that enforces. A source that does not verify is told what to add to
  the config file, offered a sample test event (unsigned, with no fault),
  and no secret form unless one is set.
  Each fact once: how many are held is the head's standing and the
  button's count, how it verifies its badges, and the facts beside the
  sections only the tolerance, where it sends, the day's count and,
  where the lead does not link it, **Last from <provider>**: the newest
  webhook from the sender, never a test event, its verdict and
  deliveries, linking to its timeline. Once
  that webhook is verified (or the source has no check) and the source has
  a destination, it is a card at the head of the main column instead
  (`SourceDelivery.ts`): the verdict, then the app's response for each
  destination still connected to the source, read from its timeline, with
  a replay confirmed by delivery ID for a failed one. A response is its
  delivery's last attempt: when routing has since pointed the destination
  at another URL (compared exactly, as a pending delivery is retargeted),
  it says **sent to a previous URL**, and **URL may have changed since**
  when that cannot be told (routing unread, or an attempt from before its
  URL was kept). Neither URL is shown. The
  `dh` commands for what its buttons do (check again, trigger once it can
  be signed, set or roll the secret) are in one folded `CLI` disclosure
  at the foot of the screen.

- **Overview.** The **Held** figure shows where a source verifies or
  anything was held, in the window or now, with how many are held now
  (none held in the window is "No webhooks held in this window", never
  that nothing failed: report mode delivers what fails). A source on
  **Sources** whose webhooks were all held says how many, never "Not
  routed". The chart counts
  deliveries, so it draws no held webhook; a bar's words name them. A
  banner while a source verifies with no secret, or everything from it
  failed in the last day, leads to its screen.
- Every command is written for the environment shown: `--local` (and
  `-e` for any but the stack's own) with sign-in off, `-e <id>` signed in
  (`domain/SignatureCommands.ts`).

A secret is read from its form on submit as `Schema.Redacted`, shown with
`restore: false`, and is in no Model, message, prop, key or address.

## Design

### Words

- **Pattern**: a way of proving who sent a request: an HMAC, a shared
  token, basic authentication. Code, and few.
- **Preset**: a pattern filled in for one provider: which header, which
  bytes, which encoding. Data, and many.
- **Scheme**: how one source is verified, ready to run: a pattern with its
  settings, the mode, and the preset when there is one.
- **Verdict**: `verified`, `failed` with one reason, or none (the source
  does not verify).
- **Held**: stored with a failed verdict under `enforce`, so given no
  delivery.

### The context

`contexts/signatures` imports only `effect` and the kernel. Its domain is
three layers, and a provider is only ever in the last.

**A pattern** is a way of proving who sent a request. There are few, each
one module that fills `domain/Pattern.ts`'s interface and nothing else:

- `Settings`: the Schema a preset's or a config file's settings are
  checked with.
- `key(settings, secret, standing)`: the secret as this pattern's key, or
  `InvalidSecret` when it would make none, so a secret is refused when it
  is set rather than when the first webhook arrives.
- `verify(settings, request, keys, at)`: every step taken, and the
  verdict. It never fails for a bad request, and `at` is when the request
  arrived, never the clock.
- `sign`: optional; the headers a sender holding the keys would have sent
  at `at`, a signature per key where the scheme carries several. Absent
  where a signature cannot be made again (a private key). It is how a
  test event is signed and a provider's signature made fresh.
- `goesStale(settings)`: whether what `sign` makes carries a time a
  receiver checks, so a later copy must be made again.
- `toleranceSeconds(settings)` and `requires(settings)`: the tolerance,
  and the values `sign` reads and does not make (Standard Webhooks' message
  id), which a test event is given fresh.

The HMAC asks for `effect/crypto`'s `Mac` in its requirements: a Worker
provides it on WebCrypto, a test at once (`CryptoAtOnce`). Every pattern
asks for it, so all have one type.

- `patterns/Hmac.ts`: one HMAC for every provider that uses one, described
  by data, never by a branch on a provider's name: the algorithm (`sha1`,
  `sha256`, `sha512`) and encoding (`hex`, `base64`); where the signature
  is (a header, after a prefix, or one field of a `k=v,k=v` list, and
  whether several may be given, at most eight); what is signed, as a list
  of parts (`timestamp`, `id`, `body`, a literal); where the timestamp
  (unix seconds) and the id are read, with the tolerance; and whether the
  secret is used as text or as the base64 after an optional `whsec_`. A
  check makes one HMAC of what is signed per key in force and compares it
  with each signature given in constant time, so the work an
  unauthenticated request can ask for never grows with how many
  signatures its header carries. Its settings must hold together (`consistent`): the body is signed, a
  timestamp or an id is signed exactly when it is read, and a header read
  for more than one value is read by its fields.
- `patterns/Token.ts`: a shared token in a header, compared in constant
  time.
- `patterns/Basic.ts`: basic authentication; the secret is
  `user:password`.

**A preset** (`domain/Preset.ts`) is a pattern's settings under a
provider's name, with what a person is told: its title, the secret's
label, what it looks like and where it is found, hints per failure
reason, and a worked example. Data only: a preset file holds no function.

```ts
// presets/Stripe.ts
export const stripe: Preset = {
  name: "stripe",
  title: "Stripe",
  pattern: "hmac",
  settings: {
    algorithm: "sha256",
    encoding: "hex",
    signature: { header: "stripe-signature", field: "v1", several: true },
    timestamp: {
      header: "stripe-signature",
      field: "t",
      toleranceSeconds: 300,
    },
    signed: ["timestamp", { literal: "." }, "body"],
  },
  secret: {
    label: "Signing secret",
    looksLike: "whsec_...",
    foundAt: "Developers, Webhooks, your endpoint, Signing secret",
  },
  hints: { NoMatch: "...", TimestampOutside: "..." },
  example: { from: "...", secret: "...", at: "...", headers: {...}, body: "..." },
};
```

| Preset              | Pattern | Signature                             | Signed            | Made fresh |
| ------------------- | ------- | ------------------------------------- | ----------------- | ---------- |
| `stripe`            | `hmac`  | `stripe-signature`, field `v1`, hex   | `<t>.<body>`      | yes        |
| `github`            | `hmac`  | `x-hub-signature-256`, `sha256=`, hex | body              | no need    |
| `shopify`           | `hmac`  | `x-shopify-hmac-sha256`, base64       | body              | no need    |
| `standard-webhooks` | `hmac`  | `webhook-signature`, `v1,`, base64    | `<id>.<t>.<body>` | yes        |
| `svix`              | `hmac`  | the same under `svix-*`               | `<id>.<t>.<body>` | yes        |
| `gitlab`            | `token` | `x-gitlab-token`                      | nothing           | no need    |

The examples of GitHub, Standard Webhooks and Svix are the providers'
own. Stripe and Shopify publish none with its secret, so theirs were
computed with `node:crypto`, apart from the code under test.

**The registry**, `Presets.ts`, is the one list. Everything else reads it:
the Schema a source's `verify` is checked with (`Presets.Verify`: a
preset's name; `{ as: <preset>, mode?, toleranceSeconds? }`, the
tolerance only for a preset that signs a time; or a pattern written out,
`{ as: "hmac" | "token" | "basic", ...settings, mode? }`, which is all a
"custom" source is), `resolve` (a decoded `verify` to its scheme), the
config file's type, `dh verify --as`, `dh trigger`, the dashboard's steps
and hints, and the docs' table. So adding a provider whose scheme fits a
pattern is one preset file, its line in the registry, the provider's
published example as its test, and its line in the docs. A test of the
registry fails a preset whose example does not verify, or that holds a
function.

A provider whose scheme fits no pattern needs a new one: a key pair
(Discord, SendGrid, PayPal), or a signature over the address (Twilio).
That is one new module on the interface above and its line in
`Patterns.ts`, with `sign` absent where it cannot be made again, and no
change to the object, the API, the CLI or the dashboard. None of those is
built.

The rest of the domain: `Check.ts` (the steps, `HeaderFound`,
`HeaderRead`, `TimestampWithin`, `SignatureMatched`, and the verdict),
`FailureReason.ts` (the reasons and their sentences), `SigningSecret.ts`
(a secret, `Redacted`, and its last four), `KeyLabel.ts` (a key as a
person reads of it: its last four, current or previous), `Rolling.ts`
(seven days, three in force), `OurSignature.ts` (the `standard-webhooks`
preset signing with a destination's secret), `DeliveryHeaders.ts` (the
table under "What a delivery carries"), `Fault.ts`, and the secrets'
records, summaries and change-log events. All of it is pure and free of
any runtime, so the CLI and the browser run it as the object does.

The use cases: `Secrets.ts` (set, roll, remove, list, reveal; on
`SecretRepository` and `Cipher`), `Verification.ts` (`schemeOf`, what
routing says of a source read with the registry; `keys`, the source's
secrets in force as keys under its scheme; `check`), `Signing.ts` (a
delivery's headers), and `TestEvents.ts` (a body signed as the source's
scheme signs, with a fault).

**Where a source's `verify` is kept.** In the routing document, as it was
written (`sources.<name>.verify`, any JSON), so routing is still one value
applied whole. Routing does not read it: it keeps it as it keeps a name,
checks only that a source's name is well formed, and the signatures
context gives it its meaning. The object checks each source's `verify`
with the registry's Schema before routing is applied (a setting no
pattern accepts refuses the whole apply with `InvalidVerify`, naming the
source) and reads it again when a webhook arrives, where one that no
longer reads is a defect, never "not verified". `packages/api` puts the
two together (`SourcesVerify.ts`): the API Worker refuses such routing
with `InvalidVerify` (400, naming the source, in the registry's words)
once the caller may reach the environment and before it asks the object,
and `dh apply` checks the config file with the same check as a Schema
before it sends it. Both refuse a key a source does not take (`verfiy`
for `verify`), which `RoutingDefinition` keeps rather than drops so that
it can be refused, naming the key, the source and the keys a source
takes, and a key inside `verify` that no form of it takes
(`tolerancSeconds`): a Schema drops a key it does not know, and a
misspelt one would be a source that silently does not verify. Routing in
force is read as it was stored, so a `verify` applied before this check
still reads. `dh apply` also refuses any key the file sets that routing
does not take, anywhere in it (`source` for `sources`, `timeoutSecond` in
a destination), before it asks (`unknownKeys`). The apply endpoint takes the routing context's own
Schema: one that checked `verify` in the payload would answer every
client a bare 400, as the API answers any payload that does not decode.
Neither context imports the other, and a new preset touches only this
one.

A secret set for a source routing verifies must be one its scheme can
make a key of (`InvalidSecret`, 400, which never quotes the secret); a
source routing does not verify takes any. If routing later changes how a
source verifies, a secret set before that the new scheme cannot use is
passed over when a webhook is checked, and with none left the verdict is
`NoSecret`.

Why a check fails, one reason each:

| Reason             | Said as                                                                         |
| ------------------ | ------------------------------------------------------------------------------- |
| `NoSecret`         | No signing secret was configured for this check.                                |
| `MissingHeader`    | No `<header>` header. Is this sender `<the provider>`?                          |
| `MalformedHeader`  | The `<header>` header could not be read as `<the provider>` writes it: problem. |
| `TimestampOutside` | Signed N minutes before (or after) it arrived; M allowed.                       |
| `NoMatch`          | No signature matched the secret ending `abcd` (nor the previous one).           |

A preset's hint follows the sentence where the provider has a known trap.
The service never shows the signature it expected: that would sign any
body for whoever can read a request. A reason carries only strings and
numbers, so it crosses the object's boundary and is stored as it is.

### Verifying, when a webhook is received

In the object, inside `receive`, where routing and delivery already meet:

0. A paused environment refuses first (`Requests.accepting`, the delivery
   context's own rule, which `Requests.receive` checks again): ingest
   answers 403, no secret is decrypted, and a secrets key that cannot be
   read does not turn the 403 into a 503.
1. The source's `verify`, from routing in force, is read as a scheme
   (`Verification.schemeOf`). If the source has none, nothing below runs
   and the request is stored as before.
2. `Verification.check` decrypts the source's secrets in force and checks
   the signature, with the timestamp read against the moment of receipt,
   which is the moment the request is stored with (`receivedAt`), so
   checking it again reads it the same way.
3. `Requests.receive` is given the verdict with the targets: none if the
   verdict failed under `enforce`. The delivery context keeps the verdict
   as it keeps `source`: its caller's reading, with the check as JSON it
   does not read. It holds the line too: a held request is given no
   delivery whatever its targets.
4. The answer says the verdict (`Received.held`). Ingest answers a held
   request **401**, `{ "id": ..., "error": ... }` with a fixed message and
   no reason: the reason is read through the API, by someone who may, and
   telling a forger which check it failed would help it.

A secret or key that cannot be read is neither verdict: the call fails,
ingest answers 503 with `Retry-After`, and the sender tries again.

`requests` has `verification` (`verified`, `failed`, `NULL`),
`verification_mode`, `verification_reason` (the reason's tag),
`verification_detail` (JSON: the scheme's name and the whole check, whose
steps carry the secret's last four, whether it was the previous one, and
the two times) and `test`, with partial indexes over failed rows
(`requests_failed_verification`, and by source) and held rows
(`requests_held`, and by source). They are the last check's answer; each
check is an event in the change log (`RequestReceived` carries the whole
verdict, and `test`, as optional keys, so a watcher prints it without a
read; `RequestCheckedAgain` is its own). The request's bytes never change.
A list is narrowed by `verification` (`verified`, `failed`, `none`). A
held request has no delivery, so it is also among the requests listed
with `deliveries=none`; narrowed by both, the list is the held ones.

### Checking again

`verifyRequest(id)` and `verifyRequests({ source, before, through,
origin, expect, routingVersion })` in the object. The rules are the delivery context's (`Rechecks`); the check is
the object's, given to it as a `Judge`, as `receive` is given a verdict:

- A held request is checked with what routing says of its source now and
  the secrets in force now, its timestamp still read against when it
  arrived. It is **verified** if it passes: its verdict and this check's
  steps are stored over the last, and its deliveries are created now,
  where routing sends its source now, as `replayRequest` does for a
  destination connected since. It is **released** if nothing holds it any
  more: its source no longer verifies (stored with no verdict: no check
  was made, and its deliveries carry no `x-durablehooks-verified`), or now
  only reports (stored as this check's failed verdict under `report`, and
  its deliveries say `false`). It stays **held** if it fails again under
  `enforce`, with this check's verdict, whose reason may have changed. A
  request not held is left alone, and the answer says so (`notHeld`):
  asking is never an error.
- The write applies only over a request still held, in one transaction
  with its deliveries, `RequestCheckedAgain` and the deliveries'
  `DeliveryCreated`. Of two checks at once, or a bulk one overlapping a
  single one, one gives the deliveries and the other finds it no longer
  held. A delivery it has to a destination is never made again.
- What is created is told to its senders as a replay's is (`Announce`):
  in a paused environment it is stored, told to nobody, and due at once.
- The bulk form takes a hundred at a time, as bulk replay does, newest
  first, and `next` goes on below the last one taken, past those still
  held. It judges every request of its batch before it writes any, so a
  secret or the key that cannot be read fails the call with nothing
  changed, as the single form does.
- A scope a person confirmed is enforced here, not trusted to the
  screen: `through` takes only requests up to the newest one reviewed
  (identifiers sort by arrival), `origin` only the sender's or only test
  events, and `expect` the destinations, each with how it is reached
  (its URL or `dh listen`), a passing request may be given deliveries
  to. A batch in which any request would be verified or released to
  others, more, fewer or reached another way, fails whole with
  `CheckAgainScopeChanged` (409) before anything is written. The dashboard also pins
  `routingVersion` when the review opens. Each write checks that version
  inside its transaction, so even a URL edit under the same name stops
  the run. If it changes between writes, the page ends at the last
  committed request so those deliveries are announced and counted once.
  The next page uses the original version. No destination URL enters
  the review.
  `dh` sends no scope.
- Counts: the activity's `held` stays what was held when it arrived (the
  chart counts what happened when it happened), and is not rewritten. The
  sources' overview says how many of a source's requests are held now
  (`heldNow`, up to 100, `more` beyond). Usage: a released request is
  counted on `requests` and `request_bytes` when it is released; its
  `requests_rejected` stays (docs/usage.md).
- At the API a key that cannot be read is a 503; a source's secret that
  does not decrypt is `SecretUnreadable` (500), as a destination's reveal
  answers it, since asking again cannot help and `dh` says to set it
  again.

Because the sender was answered 401, a provider may also send the same
event again by itself. Both arrive: ingest does not deduplicate, and the
docs say so beside **Check again**.

A replay of a held request (`replayRequest`) is refused with
`RequestHeld` (409), which says to check it again: nothing is delivered
round a failed check. `dh` says it is held, that a replay never goes
round the check, how to read why, and the command that checks it again.

### Test events

`POST /environments/:id/sources/:source/test` takes `{ body, headers?,
fault? }`, the body as text (a fixture's JSON), and answers
`TestEventReceived` (`packages/api/src/TestEvents.ts`): the request's `id`
and `receivedAt`, `held`, its `verification` step by step, its
`deliveries` and the `fault`. `TestEvents` signs it with the scheme's own
`sign` and the source's secrets in force (a value a scheme signs and does
not make, Standard Webhooks' id, is given a fresh one); the object then
receives it through `receiveIncoming`, the one path a webhook from ingest
takes, with `test` set.

- `stale` signs it twice the tolerance before it is sent; `tampered` adds
  a newline to the body after signing (under a token or basic
  authentication nothing covers the body, so it passes); `wrong-secret`
  signs with a random one; `unsigned` sends no signature.
- A source that does not verify sends it unsigned, not checked, and
  refuses any fault (`TestEventRefused`, 409: there is no check to fail),
  as it refuses `stale` under a scheme that signs no time. A source that
  verifies with no secret sends it unsigned whatever the fault, and it
  fails `NoSecret`. A paused environment refuses it (`EnvironmentPaused`,
  409).
- Every delivery of a test event carries `x-durablehooks-test: true`
  (`ForwardedHeaders.ts`), whatever its source and on every attempt: its
  body is the caller's and a provider's signature on it is made fresh with
  the real secret, so a handler needs a way to refuse it or branch on it.
  No other delivery carries the header, and a sender's own is dropped with
  every `x-durablehooks-*`, so none can pass for it.
- The answer never carries the headers it was signed with. The stored
  request does, as any webhook's does: that is a signature over a body the
  caller chose, in the caller's own environment, with a secret the caller
  may set. An endpoint that answered a signature would let a key that can
  read requests, but not secrets, sign anything for any receiver that
  trusts that secret, so there is no endpoint that signs a body and hands
  the signature back.

**Fixtures**, `packages/fixtures`: test events as data, each a provider (a
preset's name), an event name, a one-line description and a `build` from
`Fresh` (the time, and identifiers drawn from random bytes) to the headers
that provider sends and a JSON body. `Fixtures.ts` is the registry
(`fixtures`, `providers`, `forProvider`, `find`, `build`). Stripe
(`payment_intent.succeeded`, `checkout.session.completed`,
`invoice.paid`, `invoice.payment_failed`, `customer.subscription.created`,
`customer.subscription.deleted`, `charge.refunded`), GitHub (`ping`,
`push`, `pull_request.opened`, `issues.opened`), Shopify
(`orders/create`, `orders/paid`, `app/uninstalled`) and Polar (the eight
subscription events selected by default in Connections). The package imports
only `effect`, so a browser runs it as Bun does; the CLI and the dashboard
build an event and the server signs it, and the server imports nothing of
it. Its test checks each provider is a preset. Each body was written from
the provider's event shape as documented (Stripe's Event object, GitHub's
and Shopify's payloads), not from a published example checked byte for
byte **[untested]**; each is plainly a test (`"livemode": false`,
Shopify's `"test": true`, example.com names), and holds no card details,
secret or real person.

### Signing, when a delivery is handed out

`Deliveries.handOut` builds the job for the dispatcher and for a machine
alike, so signing there covers both, with the time of that attempt. The
delivery context asks through a port, `DeliverySigning`, as it asks
`Destinations` where a destination points; `EnvironmentCore.ts` fills it
from `Signing`, with what routing says of the request's source now and
the verdict the request was stored with.

**Signed, then claimed.** An HMAC, the key's first read and a
destination's first secret are waited on, and whether other calls to the
object run during such a wait was not checked; it is assumed they can
**[untested]**. So a hand-out reads the delivery, signs, and then claims it
with a write that applies only over the delivery exactly as it was read
(`saveIfUnchanged`, as the sweep writes around the queue): of two
hand-outs of one delivery that sign at once, one claims it and the other
gets nothing, and an attempt, a replay or a pause that landed meanwhile is
kept (a pause hands nothing out). A machine's `Take` that loses its oldest
that way reads the next, a few times. A signing that fails writes nothing
at all, so the delivery is claimable again at once; nothing has to be
released. The other order, claim then sign and release on failure, was
not taken: its release is one more write that can fail, leaving the
delivery held for the 90 seconds of its claim. Tested in
`adapters/sqlite/test/Signing.test.ts` with a signer that runs another
hand-out, a take or a pause while it is waited on.

**What a delivery carries:**

| The request                                       | Provider's header                      | `webhook-id` / `-timestamp` / `-signature`                      |
| ------------------------------------------------- | -------------------------------------- | --------------------------------------------------------------- |
| Verified, scheme with a timestamp                 | Made fresh, with every secret in force | Ours: the delivery's id, now, the destination's secret          |
| Verified, scheme without one                      | As sent                                | Ours                                                            |
| Not checked, or failed in report mode             | As sent                                | Ours                                                            |
| Verified as `standard-webhooks` under `webhook-*` | (the same headers)                     | The sender's id, now, both signatures: the source's and ours    |
| Not checked, and already carrying `webhook-*`     | (the same headers)                     | The sender's id and timestamp, its signature and ours beside it |
| Carrying `webhook-*` that are not a whole set     | (the same headers)                     | The sender's, exactly as sent, and none of ours                 |

Every delivery also says what was checked: `x-durablehooks-verified` is
`true` for a verified request, `false` for one that failed in report
mode, and absent when the request was not checked. It is the verdict
stored with the request, whatever routing says of the source by the time
it is sent. It is only worth trusting by a destination that checks our
signature, and a sender's own `x-durablehooks-*` headers are dropped
(`ForwardedHeaders.ts`), so none can pass for ours. Every delivery of a
test event also carries `x-durablehooks-test: true`, and no other does.

A signature is made fresh only for a request we verified, and only where
its pattern has a `sign`: we never vouch for what we could not check.
Fresh means all of: the request's verdict is `verified`; the source still
verifies, under the scheme it was verified as (by name: a source whose
`verify` was removed or changed since gets its header as sent); that
scheme goes stale and can sign; and the source has a secret in force now
that the scheme can use. It is made with every one of them.

**We never replace or remove a header the sender sent, except to make
fresh a signature we verified.** A request carrying only some of
`webhook-id`, `webhook-timestamp` and `webhook-signature`, or any of them
malformed (an id nobody checked with a space or over 256 characters, a
timestamp that is not unix seconds written without a leading zero, a
signature list that is not `v<n>,<base64>` entries), keeps every one of
them exactly as it was sent, and that delivery carries no signature of
ours: some providers name their own header `webhook-signature` (a hex
HMAC alone), and ours in its place would break the destination's check of
the sender's, in every environment, set up or not; ours beside half a set
would be made over an id or a time the receiver does not read. A
destination that checks ours then reads the sender's value and refuses
it, which is the safe failure. A source verified with a custom HMAC whose
header is `webhook-signature` is the same: nothing of it goes stale, so
nothing is made fresh, and it goes as sent. A verified request's id is
read once, by its scheme (`Hmac`), at receive and when it is made fresh
alike, and signed again as it was read, a space or a character outside
ASCII included: the sender signed it, and it arrived as a header. In the
fifth row the timestamp is the sender's, so a late attempt of a source that does not verify, from a
sender that signs with Standard Webhooks itself, is as old to a receiver
that checks the time as the sender's own signature is: the docs say to
verify such a source as `standard-webhooks`.

`webhook-id` is the delivery's identifier, which is one per request and
destination for good, so a retry and a replay carry the same one and a
receiver can tell a repeat by it. Standard Webhooks allows several
signatures in one header, which is how the last two rows keep the
sender's own check working, and how a rolled secret overlaps.

A destination's signing secret is made the first time it is needed (a
hand-out, or a reveal), `whsec_` and 32 random bytes, and kept by the
destination's name: a destination taken out of routing and put back has
the secret it had. It is made in a hand-out's write, and its `SecretSet`
logged, so `claimDelivery` and a machine's `Take` are published to
watchers.

**What signing costs.** Three things, none of which a switch is needed
for:

- _The headers' names._ A sender that already signs with Standard
  Webhooks uses the same three. Two rows of the table keep its identifier
  and put our signature beside its own, so its check and ours both pass.
  A sender that uses those names for anything else keeps them as it sent
  them, and its deliveries carry no signature of ours (the last row;
  definition.md, "Known gaps").
- _The work._ One HMAC of the body per attempt and per secret in force
  (two while a destination's secret is rolled), one more per source
  secret when a provider's signature is made fresh, and a secret made per
  destination the first time. A scheme joins what it signs into one
  buffer, so a 5 MiB body is copied once per signature made, not per key.
- _The key is now needed to send anything._ A delivery cannot be signed
  while the key in the Secrets Store cannot be read. It is then not handed
  out: `claimDelivery` fails with `SigningUnavailable` (plain data: the
  delivery and the kind of failure), the dispatcher hands its message back
  to the queue, which sends it again, and the sweep queues it once it
  falls due; a machine's `Take` is answered `Nothing`, and the sweep's
  next `Waiting` has it ask again. It is never sent unsigned, which a
  destination that checks would refuse and which would use up a retry. An
  instance reads the key once and keeps it, so this is a cold instance
  during a Secrets Store fault. The same holds for a secret that does not
  decrypt and for storage that fails. A destination whose one secret never
  decrypts holds up a machine's oldest-first `Take` behind it until the
  hour it waits runs out.

**Turning ours off** is not built. If a receiver ever turns out to be
broken by the headers, `sign: false` on a destination is an optional key
added then.

An environment that sets up nothing changes in one way: its deliveries
gain the three `webhook-*` headers, and never in place of a header the
sender sent.

### Secrets

A `secrets` table in the environment's database: kind (`source` or
`destination`), name, version, ciphertext, nonce, key version, last four,
when and by whom it was set (`SetBy.ts`: a member's id, a key's id, or
`anyone` with sign-in off; `durablehooks` for a destination's secret it
made), and when it stops being accepted (`NULL` for the current one).
Verifying tries every secret still accepted; signing uses every one. A
rolled secret is kept seven days at most (Stripe's own limit), and at most
three are accepted at once for one name, the current one and two
previous: a roll that would keep a fourth is refused (`TooManySecrets`,
409), and one that keeps nothing never is. A secret set is never also
kept as a previous one: set again with a keep, the secret in force is a
set, not a roll, and what else is accepted keeps its end, and one an
earlier roll kept becomes current and is no longer previous; what it
repeats is not counted among the three. A secret set or rolled with
nothing kept is the only one from then on: every other secret of the name
is deleted in the same transaction, previous ones an earlier roll kept
included, so a secret found leaked stops being accepted at once rather
than at the end it was kept until. A secret past its end is not read, and
is deleted by the next change to its name.

- **The key.** A 32-byte key per version of the keyring
  (`adapters/secrets-store/src/SecretsKeyring.ts`), each a secret in the
  account's Secrets Store (`DURABLEHOOKS_SECRETS_KEY` for version 1,
  `DURABLEHOOKS_SECRETS_KEY_<n>` after), made by the bootstrap stack and
  protected there as the operators' list is. The environment Worker binds
  every version that is `sealing` or `reading`, read-only, and no other
  Worker does. Locally the stack makes each in the simulator, as it does
  the operators' list, with a fixed development key per version
  (`SecretsKeyValue.developmentKey`, which protects nothing) unless the
  variable of the version's name is set. Each local secret is put in a
  store of its own: the simulator seeds its secrets at once, and two
  written into one store fail on its file's lock (`SQLITE_BUSY`).
- **Made once.** The bootstrap keeps each key itself (`KeptKey`, a small
  resource of its own in `bootstrap/src/`): 32 random bytes generated the
  first time its line is applied, kept in that stack's state from then on,
  written as 64 hexadecimal characters. Unlike Alchemy's `Random`, which it
  replaces, it can be given its key back from the offline copy after a
  lost state. A sealing or reading key is protected, and its secret is
  never adopted, `--adopt` included, except in a restore, so a run that has
  lost its state stops (`OwnedBySomeoneElse`) rather than write a new key
  over the old one. Applied on Alchemy's engine, state in memory, in
  `bootstrap/test/SecretsKey.test.ts`; never applied to an account
  **[untested]**.
- **Per environment.** The key a row is encrypted with is derived from
  that key and the environment's identifier (HKDF-SHA256), and the row's
  environment, kind, name and version are bound into the ciphertext as
  GCM's additional data, so a row copied to another environment, or
  another name, does not decrypt. A fresh 12-byte nonce each time.
- **By version.** A secret is sealed with the keyring's sealing version,
  which its row records (`key_version`), and opened with the version its
  row names; a version the Worker does not bind is `SecretUnreadable`.
  The key derived for an environment is kept per version.
- **In memory.** An instance reads each key once and keeps it, never a
  read that failed (`CachedSecretsKey.ts`); a secret is decrypted when it is
  needed and kept nowhere. Nothing of a secret is in a span, a log line,
  an error, or the change log, whose events (`SecretSet`, `SecretRolled`,
  `SecretRemoved`) carry the name and last four. A secret is `Redacted`
  from the API's payload to the object's boundary and from the object's
  answer onward; it crosses between the two Workers as text, on a call
  nothing logs or traces (`EnvironmentRpc.ts`). Every answer under a secret's
  path is `no-store` (`NoStore.ts`).
- **Losing a key** makes every secret under it unreadable: provider
  secrets must be set again and destinations get new ones. So a key is
  copied offline, checked by its fingerprint, and can be restored and
  rotated: "The secrets key's life", below.
- **The CI token** already has `Secrets Store Write`, which a binding
  needs, so it needs nothing new: a Worker's Secrets Store binding is one
  more `secrets_store_secret` binding in its script upload, and the
  deploy's lookup of the secret reads the store, both on the whole
  account. Read in Cloudflare's documentation and the token's permissions,
  not run on a deploy **[untested]**. The bootstrap must be run before this
  is deployed, or the deploy stops, as it does for a missing operators'
  list.

### The secrets key's life

**The keyring** (`SecretsKeyring.ts`) is the one list of key versions, as
data, each `sealing` (exactly one: new rows are encrypted with it),
`reading` (bound, so rows under it decrypt, and nothing new is sealed
with it) or `retiring` (no longer bound; still declared by the bootstrap,
but as one it may delete). A version's number is never used again. The
environment Worker binds from it, the cipher seals and opens by it, and
the bootstrap keeps a key and a secret for each line. A local stack may be
given another keyring in `DURABLEHOOKS_SECRETS_KEYRING`
(`1:reading,2:sealing`), for tests; `alchemy.run.ts` refuses it on a stage
that is not local.

**A fingerprint** (`SecretsKeyFingerprint.ts`) names a key without showing
it: 8 bytes of HKDF-SHA256 over the key, with a salt and `info` of its own,
so it is no part of any key used to encrypt, in 16 hexadecimal characters.
A Worker and a Bun script compute the same one.

**The offline copy.** `bun run bootstrap:key` prints each line's version,
key and fingerprint, read from the bootstrap's state with Alchemy's own
`alchemy state read`, whose output it parses and does not show
(`bootstrap/src/KeyRecord.ts`). Keep both in a password manager, away
from the account. It writes no file and logs nothing. Run on a real state
store **[untested]**; its parsing is tested against a record written with
Alchemy's own encoding.

**Checking the copy.** The environment object's `secretsKeys` answers the
sealing version and each bound version's fingerprint, from the key as the
Worker read it (`null` for one it could not read). The control plane's
**Secrets key** screen (`/secrets-key`, `GET /v1/secrets-key` on the admin
origin) shows it under **Keys in use**: each bound version, whether it
**Seals** or **Reads**, and its fingerprint, read through the first of
the directory's environments whose object answers (`SecretsKeyRotation`
in `contexts/tenancy`). A tooltip on the Fingerprint column says what it
is for: compare it with the one `bun run bootstrap:key` prints for the
offline copy; the same fingerprint is the same key. A key the Worker could not read is "Could not
be read" in its row, with what to do in a tooltip; a directory with no environment is "No
environment to ask yet"; none answering is "No environment answered", with
why the last did not. Nothing public reaches it.

**Rotating**, step by step:

1. Add version 2 to the keyring as `reading`.
2. Run the bootstrap from the branch before it merges
   (`bun run bootstrap`): it makes key 2 and its secret. Take the offline
   copy again.
3. Merge and deploy: every Worker binds key 2 and still seals with 1.
4. Make 2 `sealing` and 1 `reading`; deploy. (Adding 2 straight as
   `sealing` saves a deploy, but a Worker of the old deploy still running
   then cannot read what a new one sealed, for as long as both run.)
5. Re-encrypt every environment, from the control plane's **Secrets key**
   screen: **Re-encrypt every environment** asks first, with a reason, then
   walks the directory 25 environments a page, five at once, in the order
   of their identifiers (`POST /v1/secrets-key/reseal`, a request per page,
   each logged as `secrets-key.reseal` with the reason). Each object's
   `resealSecrets` moves each row not under the sealing version to it,
   written only over the row as read, and answers `{ resealed, unreadable }`.
   The screen adds them up as it goes, and at the end lists the
   environments with secrets that did not decrypt and those that could not
   be asked (did not answer, a key it needed could not be read, its
   storage failed), each leading to its environment. A deleted one is
   done. Run it again until a pass says "Every environment's secrets are
   under version N": nothing left to re-encrypt, nothing unreadable, and
   every environment answered. Then an older version can be retired. It
   writes nothing to the change log, works on a paused environment, and is
   harmless to repeat; a pass stopped by a page that failed goes on from
   there with **Continue**.
6. Mark 1 `retiring`; run the bootstrap, then deploy. The Worker no longer
   binds it, and its key and secret are now deletable.
7. Delete its line and run the bootstrap: it deletes the secret and forgets
   the key. (Deleting a `reading` or `sealing` line straight away stops the
   run, as the key is protected.) Keep its offline copy until you are sure
   nothing is left under it.

Retired without re-encrypting, a source with a secret still under the old
key cannot be checked (ingest answers 503) until it is set again:
`test/integration/secrets-key.test.ts` shows it.

**Restoring.** Give the bootstrap each key to restore in the shell, never
a file: `DURABLEHOOKS_RESTORE_SECRETS_KEY_<n>` and
`DURABLEHOOKS_RESTORE_SECRETS_KEY_<n>_FINGERPRINT`, as the copy has them
(`bootstrap/src/Restore.ts`). A key that is not one, a fingerprint that is
not its own, either without the other, or a version the keyring lacks
stops the run before anything is planned. Then, with
`bun run bootstrap` as ever:

- **The store's secret lost (deleted or overwritten), state intact.** The
  kept key is unchanged (the copy must match it, or the run stops with
  `KeyMismatch`). The secret's comment says when it was restored, a change
  Alchemy applies, and applying it writes the value again: the provider
  patches the secret, or makes it when it is gone. Read from Alchemy's
  `SecretsStore/Secret.ts`, not run **[untested]**. (`alchemy deploy
--force` would do the same for every resource, the CI token included,
  so it is not the way.)
- **State lost, store intact.** The kept key is seeded with the copy, and
  the store's secret, which is now someone else's to the stack, is adopted
  (only in a restore) and written with the same value. **[untested]** on
  an account; the seeding is applied on Alchemy's engine in the tests.
- **Both lost.** The kept key is seeded and the secret made again.
  **[untested]** on an account.

The next run without the variables keeps the key, and puts the comment
back. A kept key that holds a key never takes another: a copy that does
not match stops the run with nothing changed.

### The API

Two groups in `packages/api/src/Api.ts`, above
`.middleware(Authentication)`, each endpoint behind
`Access.toEnvironment`:

| Endpoint                                                       | Does                                                                                                                        |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `GET /environments/:id/sources`                                | Each source routing names, and up to fifty a request came from in the last day: how it verifies, its secret, a day's counts |
| `POST /environments/:id/sources/:source/test`                  | Signs a body as the source's scheme does and receives it; takes a `fault`                                                   |
| `GET /environments/:id/secrets`                                | What secrets are set, of sources and destinations: last four, when, by whom, and each previous one's end                    |
| `PUT /environments/:id/sources/:source/secret`                 | Sets the secret, the only one; with `keepPreviousSeconds`, rolls it                                                         |
| `DELETE /environments/:id/sources/:source/secret`              | Removes it, and any previous one                                                                                            |
| `GET /environments/:id/destinations/:destination/secret`       | The signing secret, made the first time it is asked for                                                                     |
| `POST /environments/:id/destinations/:destination/secret/roll` | A new one, the old accepted for `keepPreviousSeconds`                                                                       |
| `POST /environments/:id/requests/:requestId/verify`            | Checks one held request again                                                                                               |
| `POST /environments/:id/requests/verify`                       | Checks held requests again, a hundred a call                                                                                |

- `GET .../sources` answers `SourcesOverview` (`Sources.ts`): one entry
  per source routing names (in `sources` or a connection), and per source
  a webhook came from in the last day up to fifty more, the busiest first
  (`seenSourcesCap`), by name, with `unlisted` saying how many more there
  were (an optional key, read as 0 from a server before it). Anybody may
  post to any well-formed source name, and each entry listed is two reads
  in the object that also serves ingest, so names a sender chose cost no
  more than the cap; the dashboard and the control plane say "And N more"
  under the list. Each entry has `inRouting`,
  `destinations`, `verify` (the scheme's name, the pattern, the preset's
  name, title and secret description, the mode, `toleranceSeconds`,
  `goesStale`) or `null`, `secret` (last four, set when and by whom, each
  previous one's end) or `null`, `counts` over the day (`received`,
  `verified`, `failed`, `held`, `unchecked`), `heldNow`, `heldFromSender`
  (as `heldNow`, test events left out; `null` from an older object) and
  `lastFailure`
  (the request, when, the reason's tag, whether held) whenever it was. The
  object answers it in one call (`sources`), reading routing, the secrets
  and the counts at one moment; it decrypts nothing.
- Requests are listed by `verification` and by `origin` (`sender`, or
  `test` for a generated test event), each applied before pagination,
  and a request's summary and detail carry its verdict (`Verdicts.ts`, which types the check the
  delivery context keeps as JSON).
- `POST .../requests/:requestId/verify` answers `RequestCheck`
  (`CheckAgain.ts`): `requestId`, `source`, `outcome` (`verified`,
  `released`, `held` or `notHeld`), `verification` as stored now or
  `null`, the `deliveries` this check made (queued, not yet answered), and
  `test` for a test event. `POST .../requests/verify` takes `{ source?,
before?, through?, origin?, expect?, routingVersion? }` and answers `RequestChecks`:
  `checked`, newest first, and `next`.
- Errors: `InvalidVerify` (400) and `InvalidSecret` (400), `TooManySecrets`
  (409), `RequestHeld` (409), `CheckAgainScopeChanged` (409),
  `TestEventRefused` and `EnvironmentPaused` (409), `SecretNotFound` and `DestinationNotFound` (404),
  `SecretUnreadable` (500), and a secrets key that cannot be read as 503
  (`Unavailable.ts`).

### Operators, usage, the canary

- **Operators** see, of a source, how it verifies, in which mode and
  whether a secret is set, and its day's verdicts:
  `GET /v1/directory/environments/:id/sources` answers `OperatorSources`
  (`AdminApi.ts`, copied field by field in `OperatorView.ts`): the day's
  span, and per source its `name`, `inRouting`, `verify` (`scheme`, the
  preset's name or, for a pattern written out, the pattern's alone;
  `title`, the provider's name or `null`; `pattern`; `mode`) or `null`,
  `secretSet`, `counts` (`received`, `verified`, `failed`, `held`) and
  `heldNow`, with the same bound and `unlisted`. Never a secret, nor its last four, nor who set it; not a
  destination a source is sent to (its name is the tenant's), not its last
  failure, never a check's steps. They can set, reveal, roll and check
  nothing of a tenant's secrets, so the log has no action for any of that;
  the one thing they do to secrets is re-encrypt every environment's under
  the secrets key's sealing version (the **Secrets key** screen, "The
  secrets key's life"), which changes no secret and is logged as
  `secrets-key.reseal`, a row per page with the reason and no target. Of
  the key they are shown versions and fingerprints, never a key, and of
  the walk counts and environment identifiers. It is read apart from the
  environment's own endpoint, so the control plane's environment screen
  draws without it and says in its **Verification** section when it could
  not be read. A source that verifies with no secret is marked there, in
  its row ("No secret", in red under `enforce`, where everything from it
  is held). A
  delivery's request verdict is not shown on the control plane's
  deliveries: the object's page of deliveries does not carry it, and a
  held webhook has no delivery to show it on; the control plane lists no
  requests.
- **Counts.** `received` stays every webhook stored, and `held` is a part
  of it, as failed deliveries are of those settled, so no figure that was
  there changes meaning. The activity answer has `held` over the window,
  per step and per source, each read as 0 from a server before it.
  `request_stats` counts each slot's `verified`, `failed` and `held`
  beside `received` (a request not checked is in neither), in the
  transaction that stores the request, and the sources' day is read from
  it; a listed source's last failure is read off the index of failed
  requests by source, one seek each. All of these begin with the migration that added
  them, with no backfill.
- **Usage.** A held webhook is counted on `requests_rejected` and not on
  `requests` or `request_bytes`; one that failed under `report` counts as
  any other; a test event's request on none, its attempts as any
  (docs/usage.md). The control plane's usage figures (the Overview, a
  workspace, a deleted environment) say under **Received** how many were
  held wherever any were, since a tenant whose webhooks are all held
  receives nothing.
- **The canary** has two scenarios, `verified` and `forged`
  (`acme/README.md`, "Signatures"), each with a source of its own that
  verifies as Stripe in `enforce` mode, with a secret Acme derives from the
  signing secret its stack keeps and sets through the API, and checks of
  its own written from the docs: Stripe's as Stripe's library makes it,
  and ours from the Standard Webhooks specification, with the
  destination's secret it reads through the API. `verified`: every
  attempt, the retry included, carries a fresh Stripe signature and a
  valid one of ours under one `webhook-id`, and
  `x-durablehooks-verified: true`. `forged`: answered 401, of which
  nothing arrives, held in the API. Against a service that refuses
  `sources`, drops it, or has no secret endpoints, a run does not send
  the two: it sends the rest of what it was asked for and says why it left
  them out (a run asked only for them sends nothing and says so), and the
  report's line for each says why; every other scenario's routing is
  still applied. They are scenarios as the others are: a round sends one
  of each, and "Send one" on either's row in the control plane sends one. Refusing `sources` is a 400, the answer the API gives
  routing it will not take; any other refusal of routing (a 401, a 429) is
  Acme's setup failing, and changes no routing, so a retry still pending
  never goes out under routing without `verify`. Neither the canary contract nor the control plane
  changed.

## How others do it

Read in their documentation on 2026-11-30. Svix Ingest's pages could not
be reached, and Convoy's say little of failures, so neither is compared
on those.

| Question                              | Hookdeck                                                                                    | Here                                                                          |
| ------------------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| How a source is verified              | A source type with its own settings, or a generic HMAC, Basic, API key or Standard Webhooks | The same: a preset, or a pattern written out                                  |
| A generic HMAC's settings             | Algorithm, encoding, header                                                                 | Those, and a prefix, a field, and what is signed                              |
| A request that fails                  | Kept, as rejected (`VERIFICATION_FAILED`)                                                   | The same: held                                                                |
| What the sender is told               | 401 for most; 200 for some source types                                                     | 401, always                                                                   |
| After the secret is fixed             | A rejected request is retried, one or in bulk, which verifies it again                      | The same: check again                                                         |
| Signing a delivery                    | Opt-in per destination, one secret per project, an HMAC of the body, no timestamp           | Always, a secret per destination, Standard Webhooks, with a timestamp         |
| Or Standard Webhooks to a destination | Keeps the sender's `webhook-id`, replaces the timestamp and signature                       | The same, and the sender's own signature made fresh beside ours               |
| Telling the destination               | `x-hookdeck-verified`                                                                       | `x-durablehooks-verified`                                                     |
| A rolled secret                       | A second header, `x-hookdeck-signature-2`, while the old one lasts                          | Both signatures in the one header, as Standard Webhooks and Stripe do         |
| A stale provider signature on a retry | Not addressed: "it's safe to skip the original provider's verification step"                | Made fresh in the provider's own format, so the provider's check still passes |
| A sender's old timestamp              | Not checked for Standard Webhooks                                                           | Checked, five minutes by default, set per source                              |
| A signed test event                   | Not documented                                                                              | `dh trigger` and **Send test event**, signed with the source's own secret     |

Two of those are ours alone, and so are less proven than the rest: a
provider's signature made fresh, which only Stripe's own CLI does in
kind (it signs what it forwards with a secret of its own), and signing
every delivery whether asked or not. Stripe gives a rolled secret up to
seven days beside the new one; `--keep` allows the same.

## The build plan

Seven slices, each a commit of its own:

1. **Patterns and presets, pure, and `dh verify`.** Checked by `bun test
contexts/signatures apps/cli`. An HMAC is made once per key and
   compared with each signature by `Mac.timingSafeEqual`, as a token or
   credentials are.
2. **Secrets**: the table, `Secrets`, `Cipher` on the Secrets Store key,
   the bootstrap's key, the object's calls, the endpoints, `dh secrets`.
   Checked by `adapters/sqlite/test`, `apps/environment/test/Secrets.test.ts`,
   `signatures.test.ts` and `hosted.test.ts`.
3. **Verify at receive**: `sources` in the config file and in
   `RoutingDefinition`, the join in `receive`, the columns, 401, held and
   report mode, the list filter, the change log, the counts and the
   meter, and what `dh` says. Checked by
   `apps/environment/test/Verifying.test.ts` and `Usage.test.ts`,
   `signatures.test.ts`, `usage.test.ts` and the `verification` journey.
4. **Sign at hand-out**: `DeliverySigning`, the table of headers, a
   delivery left pending when it cannot be signed, overlap while a secret
   is rolled, `dh listen`'s lines. Checked by
   `apps/environment/test/Signing.test.ts`,
   `apps/environment/test/Taking.test.ts` and the `listen` and
   `verification` journeys, whose
   Acme receivers verify as Stripe's library does.
5. **Check again, and test events**: `Rechecks`, `packages/fixtures`, the
   test endpoint with its faults, `dh trigger`, `dh requests verify`.
   Checked by `apps/environment/test/CheckingAgain.test.ts` and
   `TestEvents.test.ts` and the `verification` journey.
6. **The dashboard.** Checked by `apps/web/test/app` and the
   `dashboard-signatures` journey.
7. **Operators, the canary, the docs, the site.** Checked by
   `admin-tenants.test.ts`, `apps/web/test/admin`, `bun test acme` and
   `apps/web/test/site`.

## What will trip this up

- **A test that moves a `TestClock` must not wait on WebCrypto.** Every
  use case here hashes. `CryptoAtOnce` (`packages/testing`) gives the same
  answers at once.
- **A timestamp is read against when the webhook arrived,** never against
  now, or checking again an hour later fails everything.
- **Rolling the code back does not keep what is held, held.** The
  migrations only add, so code from before this runs on a database that
  has held requests, and its replay knows nothing of a verdict: replaying
  one there delivers it. Roll forward, or leave held requests alone until
  the code that refuses the replay is back.
- **The watcher's clients skip what they cannot decode,** and must still:
  a new event's case goes in both `onFrame`s. `dh tail` prints
  `RequestCheckedAgain` and skips the secrets' events; the dashboard reads
  what is under `VerificationTag` again for either.
- **The object's runtime handlers are not checked by the types.** Each new
  call needs a test that reaches it.
- **A statement binds at most 100 values.** Checking again writes a
  hundred requests' deliveries: `BoundParameters.insertAll`.
- **An error crossing from the object is plain data.** A failed verdict is
  a result, not an error, and carries strings and numbers only.
- **A key version's number is never used again,** and a line is deleted
  only after it was `retiring` for a run of the bootstrap: a reused
  number reads rows with the wrong key, and a protected line deleted stops
  the run.
- **A test's configuration is read once.** A file that changes the keyring
  between two deploys in one test deploys with a fresh `ConfigProvider`
  (`Stack.ts`'s `redeploy`).
- **`HttpApi` answers a payload its Schema refuses with an empty 400.** So
  a check whose message matters, a source's `verify`, is made in the
  handler, and again in the object.

## Not in this

- Editing a source's verification from the dashboard: it is routing, and
  routing is the config file's until the dashboard edits routing.
- A pattern for a key pair (Discord, SendGrid, PayPal), and one that signs
  the address (Twilio): the interface has room for both, and neither is
  written.
- A switch to turn our signature off.
- A source that answers a failed check with anything but 401.
- Retention for held requests by plan. A deployment that sets
  `DURABLEHOOKS_RETENTION_DAYS` keeps them the shorter of it and 7 days;
  one that does not keeps them whole for good, like any other.
- Removing repeats: a provider answered 401 may send again what is later
  released, and both arrive.
- A check of a destination ("does your endpoint refuse a forged
  delivery?"): it would send a forged event to a real handler.
- A verify helper of our own on npm: Standard Webhooks libraries exist in
  every language, and the provider's own check keeps working. The
  dashboard's snippets were checked against those libraries' source, not
  run **[untested]**.
- Showing the secrets' events in `dh tail`.
