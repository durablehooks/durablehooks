# Signatures: design and build plan

Written on 2026-11-30. A plan: nothing in it is built. It answers a gap
[definition.md](definition.md) names, "A late retry can fail a receiver's
signature check", with the way out it names: verify the sender's signature
at ingest and sign deliveries ourselves. It is also the first slice of
outbound, which needs the same secrets, signing and rotation.

Every claim about how Cloudflare, Alchemy or Effect behaves that was not
checked against their source carries **[untested]**. The slice that
depends on it checks it first.

## What was decided

| Decision                   | Choice                                                                                                                                                                                                                                                                              |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where a secret is set      | From the dashboard or `dh`. The config file names how a source is verified and never holds a secret.                                                                                                                                                                                |
| A webhook that fails       | Stored, marked failed, given no delivery, and the sender is answered 401. It can be checked again once the secret is right, and then it is delivered.                                                                                                                               |
| First presets              | Stripe, GitHub, Shopify, and any HMAC written out in the config file. Ours to add, each a file of data: Standard Webhooks and Svix (we implement the format for signing anyway; they cover Clerk and Resend) and GitLab (the first on `token`).                                     |
| How a destination verifies | Both ways. Every delivery carries a Durablehooks signature in the Standard Webhooks format, with a secret per destination. A provider signature that carries a timestamp is also made again, fresh, with the source's own secret, at every attempt.                                 |
| How secrets are kept       | In the environment's own database, each encrypted (AES-256-GCM) under a key in Cloudflare's Secrets Store that the bootstrap stack makes.                                                                                                                                           |
| Switching a live source    | A source verifies in `enforce` (hold back what fails) or `report` (record the verdict, deliver anyway).                                                                                                                                                                             |
| Who may manage secrets     | Mine, open to change: whoever may change the environment's routing (`Access.toEnvironment`), a key included, since `dh secrets set` belongs in CI and the canary needs a destination's secret. A key can already read every payload and reroute it.                                 |
| Can a secret be read back  | Mine: a provider's secret never (only its last four characters, as Cloudflare does); a destination's signing secret always (as Stripe does), since `dh listen` prints it.                                                                                                           |
| Billing a rejected webhook | Not decided. It is counted apart (`requests_rejected`) so billing can leave it out.                                                                                                                                                                                                 |
| Adding a provider          | One file of data. A provider is a preset: a named filling-in of a pattern. Verifying, making a signature fresh, `dh verify`, `dh trigger`, the config file's types and the dashboard all read one list of presets, and none names a provider.                                       |
| Patterns to begin with     | Three, so the interface is proven by more than one. `hmac` (every preset above), `token` (a shared token in a header, as GitLab sends) and `basic`. Hookdeck and Convoy both offer those three.                                                                                     |
| A timestamp's tolerance    | Checked: five minutes, as the providers' own libraries allow, changed per source with `toleranceSeconds`. Hookdeck does not check it at all for Standard Webhooks.                                                                                                                  |
| Our signature              | On every delivery, with no switch to turn it off: it adds three headers a handler that does not check them ignores, and a switch can be added later without breaking anything, where one shipped now could never be taken away.                                                     |
| Replaying a held request   | Refused, and told to check it again: a replay never goes round verification.                                                                                                                                                                                                        |
| A test event               | Mine, open to change: marked as one (`requests.test`) and shown as one. Its request is counted on no meter (`requests`, `request_bytes`, `requests_rejected`); the attempts made delivering it are real sends, and are counted as any. The activity counts include it: it happened. |

## What a person does

The measure is Stripe's: `stripe listen` prints the secret, `stripe
trigger` sends a real signed event, and a failed check says why. Each
command below is one `dh` gains.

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
In acme-prod, at https://api.durablehooks.dev.
Routing version 4, applied 2026-12-01T12:00:00.000Z

https://in.durablehooks.dev/in/k3x9/stripe
  -> app (http://localhost:3000/webhooks, via dh listen)

Sources
  stripe  verifies as stripe
  github  verifies as github, in report mode: what fails is delivered anyway
stripe verifies as stripe and has no secret: every webhook from it will be held.
  dh secrets set stripe
github verifies as github in report mode and has no secret: every webhook from it will fail verification, and be delivered anyway.
  dh secrets set github

$ dh secrets set stripe
Stripe signing secret (whsec_...): ········
Set. stripe now verifies with the secret ending 9f2c.
```

The secret is prompted for without echo, or read with `--from-env NAME` or
from standard input. It is never an argument, so it is never in a shell's
history.

**Sending a real-looking, signed event.**

```
$ dh trigger stripe payment_intent.succeeded
Received as req_01J..., verified (stripe), with 1 delivery:
  dlv_01J...

$ dh trigger stripe --list
payment_intent.succeeded       A payment of $20.00 succeeded
checkout.session.completed     A Checkout session was paid for and completed
...

$ dh trigger stripe invoice.paid --fault stale
Received as req_01J..., held, not delivered:
  x  Signed 10 minutes before it arrived; 5 minutes allowed.
     Stripe signs every attempt when it sends it, so a webhook sent again from a
     saved copy carries its old time.
It was sent with --fault stale, so this is the failure that was asked for.
```

Built in slice 5, as above: the reason is said in the words, and with the
hint, that `dh send` uses for a held webhook, so the two say the same
things. A source that verifies as a preset is offered that provider's
events; any other is offered none unless `--as <provider>` chooses whose,
and with neither `dh trigger <source>` sends the small sample `dh send`
sends. `-d` replaces the body and `-H` adds headers, as `dh send` takes
them. A test event held when no fault was asked for exits 1, as a held
`dh send` does; one held by the fault asked for exits 0.

The service signs the fixture with the source's own secret, so the whole
path runs with nothing set up at the provider. `--fault` (`tampered`,
`stale`, `unsigned`, `wrong-secret`) makes one that fails, to see what a
failure looks like and what alerting does with it.

**Developing against it locally.**

```
$ dh listen
Listening to acme-dev, at https://api.durablehooks.dev, as kais-mbp. Press Ctrl-C to stop.
  app  http://localhost:3000/webhooks
       Signing secret: whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw   (webhook-signature, Standard Webhooks)
       stripe is verified: deliveries carry a fresh Stripe-Signature for your Stripe secret.
dlv_01J...  delivered     41ms  http://localhost:3000/webhooks  200  text/plain  verified
```

Built in slice 4, as above: the first line and each delivery's line are
the ones `dh listen` already printed, and the delivery's ends with
`verified` or `failed verification` when its source verified it (read
from the job's own `x-durablehooks-verified`, so no call is made). The
secret is printed whole, on stderr, read through the reveal endpoint;
under `--json` it is not printed, and the line says to run `dh secrets
reveal --destination app`, as it does when the reveal is refused or
fails. Listening never waits on either. A source that verifies with no
secret adds that every webhook from it fails, and how to set one.

The app's existing `stripe.webhooks.constructEvent` passes with the Stripe
secret it already has, on the first attempt and on a replay next week. An
app that would rather trust one secret for everything verifies ours with
any Standard Webhooks library.

**Finding out why one failed.**

```
$ dh send stripe -d @event.json -H "stripe-signature: t=1,v1=abc"
Sent to https://in.durablehooks.dev/in/k3x9/stripe.
Ingest answered 401: held as req_01J...
  x  No signature matched the secret ending 9f2c.
     Each Stripe endpoint has its own secret, test mode and live mode differ,
     and `stripe listen` signs with a secret of its own.

$ dh verify --as stripe --secret-env STRIPE_WEBHOOK_SECRET \
    -H "stripe-signature: t=...,v1=..." -d @event.json
```

`dh verify` runs the service's own check on the machine, with no service,
and prints each step. After the secret is fixed:

```
$ dh requests verify --failed --source stripe
Checked 50 again: 50 verified and delivered.
```

Built in slice 5: `dh requests verify <id>` checks one and says what came
of it (verified and delivered, with its deliveries; released, and why;
still held, with the reason, its hint and the command that sets the
secret; or not held, with nothing done). `--failed` goes batch after
batch until none is left, then says the one line above, with how many
are still held and the reason most of them failed for. Either exits 1
while anything it checked is still held. `dh send`, `dh requests get`
and a refused replay name the command wherever they say a request is
held.

**Rolling a secret.** `dh secrets roll stripe --keep 24h` takes the new
one and accepts the old for a day. `dh secrets roll --destination app
--keep 24h` makes a new signing secret, and deliveries carry both
signatures until the old one ends.

## The dashboard

- **Requests.** A mark per row (verified, failed, nothing when unchecked)
  and a filter on it, in the address.
- **A request.** A Verification card: the verdict as a sentence, then the
  check's steps, each passed or not: the header found, read, the timestamp
  within its tolerance (sent, received, the difference), the signature
  matched (which secret, by its last four, current or previous). On a
  failure, what to do about that reason for that provider, and two
  actions: **Set secret** and **Check again**. Where its deliveries would
  be: "Held: not delivered, because verification failed", or in report
  mode "Failed verification, delivered anyway".
- **Connections** becomes three sections, Sources, Destinations and
  Connections. A source's row: its ingest address, how it verifies and in
  which mode, its secret's state (set, last four, when; or a warning),
  verified and failed over a day. A destination's row: its signing secret
  (Reveal, Roll).
- **A source** (`/env/:id/sources/:source`): the steps to connect that
  provider, drawn as `ConnectMachine`'s are and marked done from what the
  environment can see: the address added at the provider (a webhook has
  arrived), the secret set, a webhook verified. Then **Send test event**
  with the fixtures, and its last failures.
- **A destination's** "Verify in your code": the snippet per language for
  a Standard Webhooks library, with the name of the variable to put the
  secret in, never the secret.
- **Overview.** A figure for held webhooks, and a banner while a source
  verifies with no secret, or everything from it is failing.

A secret is read from its form on submit as `Schema.Redacted`, shown with
`restore: false`, and is in no Model, message, prop or address.

Built in slice 6, as above, and:

- **Requests.** The mark is a badge beside the path: Verified, Held, or
  "Failed, delivered" under report mode, and Test for a test event. A
  held row's deliveries say "Not delivered", never "Not routed". The
  filter is **Verification** (Any, Verified, Failed, Not checked), the
  API's own three, in the address as `verification`.
- **A request.** The card names what the check was made as, and on a
  failure says the reason in the signatures context's own sentence, the
  preset's hint apart, and "What to do" (`domain/Verdict.ts`). **Set
  secret** leads to the source's screen, and is offered only for the two
  reasons a secret puts right (`NoSecret`, `NoMatch`). **Check again** is
  offered only while the request is held; what it did is said in the
  endpoint's four outcomes until the page is left. A held request has no
  Replay button. Under it, the commands: `dh requests verify <id>`, and
  `dh verify --as <preset> --secret-env <SOURCE>_SECRET --at <arrival>
-H ... -d @body.json`, to try a secret on the machine before setting it.
- **A source** has its own screen, under the Connections tab. Its
  secret's form rolls once one is set, with how long the old one stays
  accepted (none, an hour, a day, seven days). **Check N again** runs the
  bulk endpoint a batch at a time and says the batches' sum in one line,
  as `dh requests verify --failed` does. Its last failures are the five
  newest, with **See all** to the Requests list narrowed to the source and
  `verification=failed`. Report mode is a banner with the line that
  enforces. A source that does not verify is offered a sample test event
  (unsigned, with no fault), and no secret form unless one is set.
- **Connections**: a destination's row also says which sources send it,
  and, folded, what its deliveries carry (ours; `x-durablehooks-verified`
  where a source verifies; a provider's signature made fresh). "Verify
  in your code" is one card under the destinations, with Node.js, Python,
  Go and Ruby on the Standard Webhooks project's own libraries, and the
  HMAC by hand in Node; the variable is `DURABLEHOOKS_SIGNING_SECRET`.
- **Overview**: the Held figure shows where a source verifies or anything
  was held, with how many are held now. The chart counts deliveries, so it
  draws no held webhook; a bar's words name them.
- Every command is written for the environment shown: `--local` (and
  `-e` for any but the stack's own) with sign-in off, `-e <id>` signed in
  (`domain/SignatureCommands.ts`).

## Design

### Words

- **Pattern**: a way of proving who sent a request: an HMAC, a shared
  token, basic authentication. Code, and few.
- **Preset**: a pattern filled in for one provider: which header, which
  bytes, which encoding. Data, and many.
- **Verdict**: `verified`, `failed` with one reason, or none (the source
  does not verify).
- **Held**: stored with a failed verdict under `enforce`, so given no
  delivery.

### A new context

`contexts/signatures`, importing only `effect` and the kernel. Its domain
is three layers, and a provider is only ever in the last.

**A pattern** is a way of proving who sent a request. There are few, each
one module that fills this interface and nothing else:

```ts
interface Pattern<Settings> {
  readonly name: string;
  /** What a preset, or a config file, fills in. Checked by Schema. */
  readonly Settings: Schema.Schema<Settings>;
  /** How this pattern's secret is read: text, or base64 after `whsec_`. */
  readonly key: (settings: Settings, secret: SigningSecret) => Key;
  /** Every step taken, and the verdict. Never throws for a bad request. */
  readonly verify: (
    settings: Settings,
    request: { headers: Headers; query: string; body: Uint8Array },
    keys: NonEmptyArray<Key>,
    at: DateTime.Utc,
  ) => Effect.Effect<Check>;
  /**
   * The headers a sender would have sent at `at`. Absent when a signature
   * cannot be made again (a private key) or carries nothing that goes
   * stale. It is also how `dh trigger` signs a fixture.
   */
  readonly sign: Option.Option<
    (settings: Settings, request, keys, at) => Effect.Effect<Headers>
  >;
}
```

- `patterns/Hmac.ts`: one HMAC for every provider that uses one, described
  by data, never by a branch on a provider's name: the algorithm and
  encoding; where the signature is (a header, its prefix, or one field of
  a `k=v` list, and whether several may be given); what is signed, as a
  list of parts (`timestamp`, `id`, `body`, a literal); and where the
  timestamp and the id are read from, with the tolerance.
- `patterns/Token.ts`: a shared token in a header, compared in constant
  time.
- `patterns/Basic.ts`: basic authentication.

**A preset** is a pattern's settings under a provider's name, with what a
person is told. Data only: a preset file holds no function.

```ts
// presets/Stripe.ts
export const stripe = Preset.make(Hmac, {
  name: "stripe",
  title: "Stripe",
  settings: {
    algorithm: "sha256",
    encoding: "hex",
    signature: { header: "stripe-signature", field: "v1", several: true },
    timestamp: {
      header: "stripe-signature",
      field: "t",
      toleranceSeconds: 300,
    },
    signed: ["timestamp", ".", "body"],
  },
  secret: {
    label: "Signing secret",
    looksLike: "whsec_...",
    foundAt: "Developers, Webhooks, your endpoint, Signing secret",
  },
  hints: {
    NoMatch:
      "Each Stripe endpoint has its own secret, test mode and live mode differ, and `stripe listen` signs with a secret of its own.",
  },
});
```

| Preset              | Pattern | Signature                             | Signed            | Made fresh |
| ------------------- | ------- | ------------------------------------- | ----------------- | ---------- |
| `stripe`            | `hmac`  | `stripe-signature`, field `v1`, hex   | `<t>.<body>`      | yes        |
| `github`            | `hmac`  | `x-hub-signature-256`, `sha256=`, hex | body              | no need    |
| `shopify`           | `hmac`  | `x-shopify-hmac-sha256`, base64       | body              | no need    |
| `standard-webhooks` | `hmac`  | `webhook-signature`, `v1,`, base64    | `<id>.<t>.<body>` | yes        |
| `svix`              | `hmac`  | the same under `svix-*`               | `<id>.<t>.<body>` | yes        |
| `gitlab`            | `token` | `x-gitlab-token`                      | nothing           | no need    |

**The registry**, `Presets.ts`, is the one list. Everything else reads it:
the Schema a source's `verify` is checked with (a preset's name, or a
pattern's name with its settings written out, which is all a "custom"
source is), the config file's type, `dh verify --as`, `dh trigger`, the
dashboard's steps and hints, and the docs' table. So adding a provider
whose scheme fits a pattern is one preset file, its line in the registry,
and the provider's published example as its test. A test of the registry
fails a preset that has no such example, or that holds a function.

A provider whose scheme fits no pattern needs a new one: a key pair
(Discord, SendGrid, PayPal), or a signature over the address (Twilio).
That is one new module on the interface above, with `sign` absent where
it cannot be made again, and no change to the object, the API, the CLI or
the dashboard. None of those is built here.

The rest of the context:

- `domain/Check.ts`: the steps and the verdict; `domain/FailureReason.ts`.
- `domain/SigningSecret.ts`: a secret, redacted, and its last four.
- `domain/OurSignature.ts`: the signature we add, which is the
  `standard-webhooks` preset signing with a destination's secret.
- `application/Secrets.ts` on the `SecretRepository` port, and `Cipher`,
  the port that encrypts and decrypts.
- `application/Verification.ts` and `application/Signing.ts`: the two use
  cases the object calls. `Verification` has `schemeOf` (what routing
  says of a source, read with the registry), `keys` (the source's secrets
  in force as keys under its scheme) and `check`; checking again and a
  test event's signature use the same three.

**Where a source's `verify` is kept.** In the routing document, as it was
written (`sources.<name>.verify`, any JSON), so routing is still one value
applied whole. Routing does not read it: it keeps it as it keeps a name,
checks only that a source's name is well formed, and the signatures
context gives it its meaning. `EnvironmentLive.ts` checks each source's
`verify` with the registry's Schema before routing is applied (a setting
no pattern accepts refuses the whole apply with `InvalidVerify`, naming
the source) and reads it again when a webhook arrives, where one that no
longer reads is a defect, never "not verified". `packages/api` puts the
two together (`SourcesVerify.ts`): the API Worker refuses such routing
with `InvalidVerify` (400, naming the source, in the registry's words)
before it asks the object, and `dh apply` checks the config file with the
same check as a Schema before it sends it. The apply endpoint takes the
routing context's own Schema: one that checked `verify` in the payload
would answer every client a bare 400, as the API answers any payload that
does not decode. Neither context imports the other, and a new preset
touches only this one.

A secret set for a source routing verifies must be one its scheme can
make a key of (`InvalidSecret`, 400, which never quotes the secret); a
source routing does not verify takes any. If routing later changes how a
source verifies, a secret set before that the new scheme cannot use is
passed over when a webhook is checked, and with none left the verdict is
`NoSecret`.

Why a check fails, one reason each:

| Reason             | Said as                                                             |
| ------------------ | ------------------------------------------------------------------- |
| `NoSecret`         | The source verifies and has no secret.                              |
| `MissingHeader`    | No `<header>` header. Is this sender the provider the source names? |
| `MalformedHeader`  | The header could not be read as this scheme writes it.              |
| `TimestampOutside` | Signed N minutes before (or after) it arrived; M allowed.           |
| `NoMatch`          | No signature matched the secret ending `abcd` (nor the previous).   |

The service never shows the signature it expected: that would sign any
body for whoever can read a request.

### Verifying, when a webhook is received

In the object, inside `receive`, where routing and delivery already meet:

0. A paused environment refuses first (`Requests.accepting`, the delivery
   context's own rule, which `Requests.receive` checks again): ingest
   answers 403, no secret is decrypted, and a secrets key that cannot be
   read does not turn the 403 into a 503.
1. The source's `verify`, from routing in force, is read as a pattern and
   its settings (`Verification.schemeOf`). If the source has none, nothing
   below runs and the request is stored as today.
2. `Verification.check` decrypts the source's secrets in force and checks
   the signature, with the timestamp read against the moment of receipt,
   which is the moment the request is stored with (`receivedAt`), so
   checking it again reads it the same way.
3. `Requests.receive` is given the verdict with the targets: none if the
   verdict is failed under `enforce`. The delivery context keeps the
   verdict as it keeps `source`: its caller's reading, with the check as
   JSON it does not read. It holds the line too: a held request is given
   no delivery whatever its targets.
4. The answer says the verdict (`Received.held`). Ingest answers a held
   request **401**, `{ "id": ..., "error": ... }` with a fixed message and
   no reason: the reason is read through the API, by someone who may.

A secret or key that cannot be read is neither verdict: the call fails,
ingest answers 503 with `Retry-After`, and the sender tries again.

`requests` gains `verification` (`verified`, `failed`, `NULL`),
`verification_mode`, `verification_reason` (the reason's tag),
`verification_detail` (JSON: the scheme's name and the whole check, whose
steps carry the secret's last four, whether it was the previous one, and
the two times) and `test`, with a partial index over failed rows
(`requests_failed_verification`). They are the last check's answer; each
check is an event in the change log (`RequestReceived` gains the whole
verdict, and `test`, as optional keys, so a watcher prints it without a
read; `RequestCheckedAgain` is new). The request's bytes never change. A
list is narrowed by `verification` (`verified`, `failed`, `none`). A held
request has no delivery, so it is also among the requests listed with
`deliveries=none`; narrowed by both, the list is the held ones.

**Checking again.** `verifyRequest(id)` and `verifyRequests({ source,
before })` in the object read a held request, check it against the
secrets in force now with the timestamp still read against when it
arrived, and for one that passes store the verdict and create its
deliveries, as `replayRequest` does for a destination connected since. The
bulk form takes a hundred at a time, as bulk replay does.

Built in slice 5. The rules are the delivery context's (`Rechecks`); the
check is the object's, given to it as a `Judge`, as `receive` is given a
verdict:

- A held request is checked with what routing says of its source now and
  the secrets in force now. It is **verified** if it passes: its verdict
  and this check's steps are stored over the last, and its deliveries are
  created now, where routing sends its source now. It is **released** if
  nothing holds it any more: its source no longer verifies (stored with
  no verdict: no check was made, and its deliveries carry no
  `x-durablehooks-verified`), or now only reports (stored as this check's
  failed verdict under `report`, and its deliveries say `false`). It stays
  **held** if it fails again under `enforce`, with this check's verdict,
  whose reason may have changed. A request not held is left alone, and
  the answer says so (`notHeld`): asking is never an error.
- The write applies only over a request still held, in one transaction
  with its deliveries, `RequestCheckedAgain` and the deliveries'
  `DeliveryCreated`. Of two checks at once, or a bulk one overlapping a
  single one, one gives the deliveries and the other finds it no longer
  held. A delivery it has to a destination is never made again.
- What is created is told to its senders as a replay's is (`Announce`):
  in a paused environment it is stored, told to nobody, and due at once.
- The bulk form judges every request of its batch before it writes any,
  so a secret or the key that cannot be read fails the call with nothing
  changed, as the single form does. Its batches are newest first, and
  `next` goes on below the last one taken, past those still held.
- Counts: the activity's `held` stays what was held when it arrived (the
  chart counts what happened when it happened), and is not rewritten. The
  sources' overview says how many of a source's requests are held now
  (`heldNow`, up to 100, `more` beyond), read off a partial index of held
  requests by source (`requests_held_source`, beside `requests_held`).
  Usage: a released request is counted on `requests` and `request_bytes`
  when it is released; its `requests_rejected` stays (docs/usage.md).
- At the API a key that cannot be read is a 503; a source's secret that
  does not decrypt is `SecretUnreadable` (500), as a destination's reveal
  answers it, since asking again cannot help and `dh` says to set it
  again.

Because the sender was answered 401, a provider may also send the same
event again by itself. Both arrive. Ingest does not deduplicate, and the
docs say so beside **Check again**.

A held request is checked with what its source says now. If the source no
longer verifies, or now only reports, checking again releases it. A
replay of a held request (`replayRequest`) is refused with
`RequestHeld` (409), which says to check it again (`dh` says it is held,
that a replay never goes round the check, how to read why, and that it
stays held until it is checked again; slice 5 adds the command's name):
nothing is delivered round a failed check. The refusal is built with verifying at receive, so
no slice ships a way round it. A request made by `dh trigger` or **Send test event** is
stored with `test` set and shown as a test; its request is counted on no
meter, and the attempts delivering it are counted as any.

### Signing, when a delivery is handed out

`Deliveries.handOut` builds the job for the dispatcher and for a machine
alike, so signing there covers both, with the time of that attempt. The
delivery context asks through a new port, `DeliverySigning`, as it asks
`Destinations` where a destination points; `EnvironmentLive.ts` fills it
from `Signing`.

**Signed, then claimed.** An HMAC, the key's first read and a
destination's first secret are waited on, and whether other calls to the
object run during such a wait was not checked; it is assumed they can.
So a hand-out reads the delivery, signs, and then claims it with a write
that applies only over the delivery exactly as it was read
(`saveIfUnchanged`, as the sweep writes around the queue): of two
hand-outs of one delivery that sign at once, one claims it and the other
gets nothing, and an attempt, a replay or a pause that landed meanwhile
is kept (a pause hands nothing out). A machine's `Take` that loses its
oldest that way reads the next, a few times. A signing that fails writes
nothing at all, so the delivery is claimable again at once; nothing has
to be released. The other order, claim then sign and release on failure,
was not taken: its release is one more write that can fail, leaving the
delivery held for the 90 seconds of its claim. Tested in
`adapters/sqlite/test/Signing.test.ts` with a signer that runs another
hand-out, a take or a pause while it is waited on.

What a delivery carries:

| The request                                       | Provider's header                      | `webhook-id` / `-timestamp` / `-signature`                      |
| ------------------------------------------------- | -------------------------------------- | --------------------------------------------------------------- |
| Verified, scheme with a timestamp                 | Made fresh, with every secret in force | Ours: the delivery's id, now, the destination's secret          |
| Verified, scheme without one                      | As sent                                | Ours                                                            |
| Not checked, or failed in report mode             | As sent                                | Ours                                                            |
| Verified as `standard-webhooks` under `webhook-*` | (the same headers)                     | The sender's id, now, both signatures: the source's and ours    |
| Not checked, and already carrying `webhook-*`     | (the same headers)                     | The sender's id and timestamp, its signature and ours beside it |

Every delivery also says what was checked: `x-durablehooks-verified` is
`true` for a verified request, `false` for one that failed in report
mode, and absent when the request was not checked. It is the verdict
stored with the request, whatever routing says of the source by the time
it is sent. It is only worth trusting by a destination that checks our
signature, and a sender's own `x-durablehooks-*` headers are dropped, so
none can pass for ours.

A signature is made fresh only for a request we verified, and only where
its pattern has a `sign`: we never vouch for what we could not check.
Built in slice 4, fresh means all of: the request's verdict is
`verified`; the source still verifies, under the scheme it was verified
as (by name: a source whose `verify` was removed or changed since gets
its header as sent); that scheme goes stale (`goesStale`) and can sign;
and the source has a secret in force now that the scheme can use. It is
made with every one of them. A request carrying only some of `webhook-id`,
`webhook-timestamp` and `webhook-signature`, or any of them malformed (an
id with a space or over 256 characters, a timestamp that is not unix
seconds written without a leading zero, a signature list that is not
`v<n>,<base64>` entries), is read as carrying none, and ours replace
them: keeping half would sign over an id or a time the receiver does not
read, and a list a library cannot parse would fail ours with it. `webhook-id` is the delivery's identifier,
which is one per request and destination for good, so a retry and a replay
carry the same one and a receiver can tell a repeat by it. Standard
Webhooks allows several signatures in one header, which is how the last
two rows keep the sender's own check working, and how a rolled secret
overlaps.

A destination's signing secret is made the first time it is needed (a
hand-out, or a reveal), `whsec_` and 32 random bytes, and kept by the
destination's name: a destination taken out of routing and put back has
the secret it had.

**What signing costs.** Three things, none of which a switch is needed
for:

- _The headers' names._ A sender that already signs with Standard
  Webhooks uses the same three. The last two rows of the table keep its
  identifier and put our signature beside its own, so its check and ours
  both pass.
- _The work._ One HMAC of the body per attempt and per secret in force
  (two while a destination's secret is rolled), one more per source
  secret when a provider's signature is made fresh, and a secret made per
  destination the first time. A scheme joins what it signs into one
  buffer, so a 5 MiB body is copied once per signature made, not per
  key.
- _The key is now needed to send anything._ A delivery cannot be signed
  while the key in the Secrets Store cannot be read. It is then not
  handed out: it stays pending, unclaimed, and the sweep offers it again.
  It is never sent unsigned, which a destination that checks would refuse
  and which would use up a retry. An instance reads the key once and
  keeps it, so this is a cold instance during a Secrets Store fault.
  Built in slice 4: `claimDelivery` fails with `SigningUnavailable`
  (plain data: the delivery and the kind of failure), the dispatcher
  hands its message back to the queue, which sends it again, and the
  sweep queues it once it falls due; a machine's `Take` is answered
  `Nothing`, and the sweep's next `Waiting` has it ask again. The same
  holds for a secret that does not decrypt and storage that fails. A
  destination whose one secret never decrypts holds up a machine's
  oldest-first `Take` behind it until the hour it waits runs out.

**Turning ours off** is not built. If a receiver ever turns out to be
broken by the headers, `sign: false` on a destination is an optional key
added then.

An environment that sets up nothing changes in one way: its deliveries
gain the three `webhook-*` headers.

### Secrets

A `secrets` table in the environment's database: kind (`source` or
`destination`), name, version, ciphertext, nonce, key version, last four,
when and by whom it was set, and when it stops being accepted (`NULL` for
the current one). Verifying tries every secret still accepted; signing
uses every one. A rolled secret is kept seven days at most (Stripe's own
limit), and at most three are accepted at once for one name, the current
one and two previous: a roll that would keep a fourth is refused
(`TooManySecrets`, 409), and one that keeps nothing never is. A secret
past its end is not read, and is deleted by the next change to its name.

- **The key.** One 32-byte key, `DURABLEHOOKS_SECRETS_KEY`, in the
  account's Secrets Store, made by the bootstrap stack and protected there
  as the operators' list is. The environment Worker binds it, read-only,
  and no other Worker does. Locally the stack makes it in the simulator,
  as it does the operators' list, with a fixed development key unless
  `DURABLEHOOKS_SECRETS_KEY` is set. Alchemy has the resource for it:
  `Alchemy.Random` generates its value the first time it is applied and
  keeps it in the stack's state from then on (its provider is in
  `Cloudflare.providers()`, and Alchemy's own state store makes its
  encryption key the same way), written as 64 hexadecimal characters. So
  the bootstrap needs no new input. The key's secret is never adopted,
  `--adopt` included, so a run that has lost its state stops rather than
  write a new key over the old one. Checked against Alchemy's source and
  by running `Random`'s provider in a unit test; applying it to an account
  is not tested.
- **Per environment.** The key a row is encrypted with is derived from
  that key and the environment's identifier (HKDF), and the row's kind,
  name and version are bound into the ciphertext, so a row copied to
  another environment, or another name, does not decrypt.
- **In memory.** An instance reads the key once and keeps it; a secret is
  decrypted when it is needed and kept nowhere. Nothing of a secret is in
  a span, a log line, an error, or the change log, whose events
  (`SecretSet`, `SecretRolled`, `SecretRemoved`) carry the name and last
  four.
- **Losing the key** makes every secret unreadable: provider secrets must
  be set again and destinations get new ones. The key version on each row
  is there so the key can be rotated later; rotating it is not built.
- **The CI token** already has `Secrets Store Write`, which a binding
  needs, so it needs nothing new: a Worker's Secrets Store binding is one
  more `secrets_store_secret` binding in its script upload (Workers Scripts
  Write), and the deploy's lookup of the secret reads the store, both on
  the whole account. The bootstrap must be run before the slice that binds
  the key merges, or the deploy stops, as it does for a missing operators'
  list.

### The API

New groups in `packages/api/src/Api.ts`, above
`.middleware(Authentication)`, each behind `Access.toEnvironment`:

| Endpoint                                                       | Does                                                                                                        |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `GET /environments/:id/sources`                                | Each source routing names or a request has come from: how it verifies, its secret's state, a day's verdicts |
| `GET /environments/:id/secrets`                                | What secrets are set, of sources and destinations: last four, when, by whom, and each previous one's end    |
| `PUT /environments/:id/sources/:source/secret`                 | Sets the secret; with `keepPreviousSeconds`, rolls it                                                       |
| `DELETE /environments/:id/sources/:source/secret`              | Removes it                                                                                                  |
| `POST /environments/:id/sources/:source/test`                  | Signs a body as the source's scheme does and receives it; takes a `fault`                                   |
| `GET /environments/:id/destinations/:destination/secret`       | The signing secret                                                                                          |
| `POST /environments/:id/destinations/:destination/secret/roll` | A new one, the old accepted for `keepPreviousSeconds`                                                       |
| `POST /environments/:id/requests/:requestId/verify`            | Checks one held request again                                                                               |
| `POST /environments/:id/requests/verify`                       | Checks held requests again, a hundred a call                                                                |

Built in slice 3, `GET /environments/:id/sources` answers
`SourcesOverview` (`packages/api/src/Sources.ts`): one entry per source
routing names (in `sources` or a connection) or a webhook came from in the
last day, by name, each with `inRouting`, `destinations`, `verify` (the
scheme's name, the pattern, the preset's name, title and secret
description, the mode, `toleranceSeconds`, `goesStale`) or `null`,
`secret` (last four, set when and by whom, each previous one's end) or
`null`, `counts` over the day (`received`, `verified`, `failed`, `held`,
`unchecked`) and `lastFailure` (the request, when, the reason's tag,
whether held) whenever it was. The object answers it in one call
(`sources`), reading routing, the secrets and the counts at one moment;
it decrypts nothing.

Requests are listed by `verification`, and a request's summary and detail
carry its verdict. There is no endpoint that signs a body and hands the
signature back.

Built in slice 5:

- `POST /environments/:id/requests/:requestId/verify` answers
  `RequestCheck` (`packages/api/src/CheckAgain.ts`): `requestId`,
  `source`, `outcome` (`verified`, `released`, `held` or `notHeld`),
  `verification` as stored now (typed as a request's is) or `null`, and
  the `deliveries` this check made. `POST /environments/:id/requests/verify`
  takes `{ source?, before? }` and answers `RequestChecks`: `checked`,
  newest first, and `next`.
- `POST /environments/:id/sources/:source/test` takes `{ body, headers?,
fault? }`, the body as text (a fixture's JSON), and answers
  `TestEventReceived` (`packages/api/src/TestEvents.ts`): the request's
  `id` and `receivedAt`, `held`, its `verification` step by step, its
  `deliveries` and the `fault`. It is signed by the scheme's own `sign`
  with the source's secrets in force (a value a scheme signs and does not
  make, Standard Webhooks' id, is given a fresh one), then received
  through the same path as a webhook from ingest, with `test` set.
  `stale` signs it twice the tolerance before it is sent; `tampered`
  adds a newline to the body after signing; `wrong-secret` signs with a
  random one. A source that does not verify sends it unsigned, not
  checked, and refuses any fault (`TestEventRefused`, 409: there is no
  check to fail), as it refuses `stale` under a scheme that signs no time.
  A source that verifies with no secret sends it unsigned whatever the
  fault, and it fails `NoSecret`. A paused environment refuses it
  (`EnvironmentPaused`, 409).
- The answer never carries the headers it was signed with. The stored
  request does, as any webhook's does: that is a signature over a body
  the caller chose, in the caller's own environment, with a secret the
  caller may set; an endpoint that answered a signature would let a key
  that can read requests, but not secrets, sign anything for any
  receiver that trusts that secret.

### Fixtures

`packages/fixtures`: test events as data, each a provider, an event name,
the headers that provider sends with it and a body with fresh identifiers
and times. The CLI and the dashboard both import it, and the server signs
what they send. To begin: Stripe (`payment_intent.succeeded`,
`checkout.session.completed`, `invoice.paid`, `invoice.payment_failed`,
`customer.subscription.created`, `customer.subscription.deleted`,
`charge.refunded`), GitHub (`ping`, `push`, `pull_request.opened`,
`issues.opened`), Shopify (`orders/create`, `orders/paid`,
`app/uninstalled`).

Built in slice 5. `Fixtures.ts` is the registry (`fixtures`, `providers`,
`forProvider`, `find`, `build`); a fixture is a provider (a preset's
name), an event, a one-line description and a `build` from `Fresh` (the
time, and identifiers drawn from random bytes) to headers and a JSON
body. The package imports only `effect`, so a browser runs it as Bun
does; its test checks each provider is a preset, and the server imports
nothing of it. Each body was written from the provider's event shape as
documented (Stripe's Event object, GitHub's and Shopify's payloads), not
from a published example checked byte for byte; each is plainly a test
(`"livemode": false`, Shopify's `"test": true`, example.com names), and
holds no card details, secret or real person.

### Operators, usage, the canary

- **Operators** see, of a source, how it verifies, in which mode and
  whether a secret is set, and its day's verdicts: copied field by field in
  `OperatorView.ts`. Never a secret, nor its last four, nor who set it.
  They can set, reveal, roll and check nothing, so the operator log gains
  no action.
  Built in slice 7: `GET /v1/directory/environments/:id/sources` answers
  `OperatorSources` (`AdminApi.ts`): the day's span, and per source its
  `name`, `inRouting`, `verify` (`scheme`, the preset's name or, for a
  pattern written out in the config file, the pattern's alone; `title`,
  the provider's name or `null`; `pattern`; `mode`) or `null`,
  `secretSet`, `counts` (`received`, `verified`, `failed`, `held`) and
  `heldNow`. Not a destination a source is sent to (its name is the
  tenant's), not its last failure, never a check's steps. It is read from
  the object's `sources` apart from the environment's own endpoint, so the
  control plane's environment screen draws without it and says in its
  **Verification** section when it could not be read. A source that
  verifies with no secret is marked there ("No secret: all held" in
  `enforce`, and a banner above the table). A delivery's request verdict is
  not shown on the control plane's deliveries: the object's page of
  deliveries does not carry it, and a held webhook has no delivery to show
  it on; the control plane lists no requests.
- **Counts.** The activity chart gains held webhooks. Usage gains the
  meter `requests_rejected`, counted in the transaction that stores one.
  Built in slice 3: `received` stays every webhook stored, and `held` is a
  part of it, as failed deliveries are of those settled, so no figure that
  was there changes meaning. The activity answer gains `held` over the
  window, per step and per source, each read as 0 from a server before
  it. `request_stats` counts each slot's `verified`, `failed` and `held`
  beside `received` (a request not checked is in neither), in the
  transaction that stores the request, and the sources' day is read from
  it; a source's last failure is read off an index of failed requests by
  source (`requests_failed_verification_source`), one seek each. A held
  webhook is counted on `requests_rejected` and not on `requests` or
  `request_bytes`; one that failed under `report` counts as any other.
  All of these begin with the migration that added them, with no
  backfill. Built in slice 7: the control plane's usage figures (the
  Overview, a workspace, an environment) say under **Received** how many
  more were held (`requests_rejected`) wherever any were, since a tenant
  whose webhooks are all being held receives nothing.
- **The canary** gains two scenarios, written from the docs with its own
  code: a verified source whose delivery, and whose retry, arrive with a
  fresh provider signature and a valid one of ours; and a forged webhook,
  answered 401, of which nothing arrives. Its report is sentences, so the
  control plane does not change.
  Built in slice 7 as `verified` and `forged` (`acme/README.md`,
  "Signatures"), each with a source of its own that verifies as Stripe in
  `enforce` mode, with a secret Acme derives from the signing secret its
  stack keeps and sets through the API, and checks of its own: Stripe's as
  Stripe's library makes it, and ours from the Standard Webhooks
  specification, with the destination's secret it reads through the API.
  Against a service that refuses `sources`, drops it, or has no secret
  endpoints, the two are not sent and the report's line for each says why;
  every other scenario's routing is still applied. Neither the canary
  contract nor the control plane changed.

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
| A signed test event                   | Not documented                                                                              | `dh trigger`, signed with the source's own secret                             |

Two of those are ours alone, and so are less proven than the rest: a
provider's signature made fresh, which only Stripe's own CLI does in
kind (it signs what it forwards with a secret of its own), and signing
every delivery whether asked or not. Stripe gives a rolled secret up to
seven days beside the new one; `--keep` allows the same.

## Build plan

Seven slices, each a pull request that ends in something that runs. Every
slice runs `bun run verify:fast` and the files named, and is done when CI
passes.

1. **Patterns and presets, pure, and `dh verify`.**
   `contexts/signatures/src/domain`: the `Pattern` interface, the three
   patterns, the six presets and the registry, each preset tested against
   its provider's published example, and the registry's own test; `dh
verify` on top, reading the registry. No server change.
   _Checked by:_ `bun test contexts/signatures apps/cli`.
   _First:_ confirm `effect/crypto`'s `Mac` verifies in constant time, or
   compare with WebCrypto's `verify`.
2. **Secrets.** The table and its migration, `Secrets`, `Cipher` on the
   Secrets Store key (`adapters/secrets-store`), the bootstrap's key, the
   object's calls, the endpoints, `dh secrets`. Docs note: run the
   bootstrap before this merges.
   _Checked by:_ `adapters/sqlite/test`, a new
   `test/integration/signatures.test.ts`, `e2e/journeys/hosted/api-keys.test.ts`'s
   neighbour for who may.
3. **Verify at receive.** `sources` in the config file (its type from the
   registry) and in `RoutingDefinition` (kept as written, checked by the
   join when applied), the join in `receive`, the columns, 401, held and
   report mode, the list filter, the change log, the chart and the meter,
   and what `dh apply`, `dh send`, `dh tail`, `dh requests` and
   `dh routing` say. `TailRules.onFrame` and `WatchRules.onFrame` learn
   the new events.
   _Checked by:_ `receive.test.ts`, `signatures.test.ts`, `usage-object.test.ts`,
   `e2e/journeys/local/send-and-tail.test.ts`.
4. **Sign at hand-out.** `DeliverySigning`, the table of headers above,
   a delivery left pending when the key cannot be read, overlap while a
   secret is rolled, and `dh listen`'s lines.
   _Checked by:_ `deliver.test.ts` (a retry's signature is fresh),
   `relay.test.ts`, `e2e/journeys/local/listen.test.ts`. The end-to-end
   Acme's receivers verify as Stripe's library does.
5. **Check again, and test events.** `verifyRequest`, `verifyRequests`,
   `packages/fixtures`, the test endpoint with its faults, `dh trigger`,
   `dh requests verify`.
   _Checked by:_ `signatures.test.ts`, a new journey
   `e2e/journeys/local/signatures.test.ts`: wrong secret, 401, fix, check
   again, delivered.
6. **The dashboard.** Everything under "The dashboard" above, in one pass.
   _Checked by:_ `apps/web/test/app`, each screen running through the
   devtools in light, dark and at a phone's width, and
   `e2e/journeys/local/dashboard.test.ts`.
7. **Operators, the canary, the docs, the site.** `OperatorView.ts` and
   the admin contract; Acme's two scenarios; a docs page, "Verifying
   signatures", with the changes to receiving, deliveries, local
   development, the config file and the CLI reference; the site's "Sign
   every payload" preview in the header names we send; `definition.md`'s
   decisions and gaps, and `AGENTS.md`.
   _Checked by:_ `admin-tenants.test.ts`, `bun test acme`,
   `apps/web/test/site`, `apps/web/test/admin`.

Slices 1 and 2 do not depend on each other. 3 and 4 need both. 6 needs 3,
4 and 5.

## What will trip this up

- **A test that moves a `TestClock` must not wait on WebCrypto.** Every
  use case here hashes. `CryptoAtOnce` is Acme's; the signatures tests get
  one of their own in `packages/testing`.
- **A timestamp is read against when the webhook arrived,** never against
  now, or checking again an hour later fails everything.
- **The watcher's clients skip what they cannot decode,** and must still
  after this: a new event's case goes in both `onFrame`s.
- **The object's runtime handlers are not checked by the types.** Each new
  call needs a test that reaches it.
- **A statement binds at most 100 values.** Checking again writes a
  hundred requests' deliveries: `BoundParameters.insertAll`.
- **An error crossing from the object is plain data.** A failed verdict is
  a result, not an error, and carries strings and numbers only.

## Not in this

- Editing a source's verification from the dashboard: it is routing, and
  routing is the config file's until the dashboard edits routing.
- A pattern for a key pair, and one that signs the address (Twilio): the
  interface has room for both, and neither is written.
- A source that answers a failed check with anything but 401.
- Rotating the key in the Secrets Store.
- A check of a destination ("does your endpoint refuse a forged
  delivery?"): it would send a forged event to a real handler.
- A verify helper of our own on npm: Standard Webhooks libraries exist in
  every language, and the provider's own check keeps working.
- Retention for held requests, which are stored whole like any other.
