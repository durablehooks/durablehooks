# The relay: design

Written on 2026-11-28, for milestone 4 of [definition.md](definition.md),
the link, which is built straight after the dashboard (3b).

**What is built.** Slices 1 to 3 of [the build plan](#8-the-build-plan): a
destination can say `via: "listen"`, `dh listen` holds the socket, and
deliveries travel over it to an app on the machine. The server side of
slice 5 is built too: a watcher's socket, the change log's rows pushed down
it, the `Origin` check and the web Worker passing an upgrade through, and
`dh tail` follows an environment on it. The dashboard's live deliveries,
which use it too, are not built yet. Presence in the dashboard (slice 4)
is designed here and not built. None of it has run on Cloudflare.

A spike came first and ran the parts a document cannot settle. It was
removed when the relay was built; what it saw is kept in
[Evidence](#evidence).

Every claim about how Cloudflare or Alchemy behaves carries one of three
marks:

- **[spike]**: the spike ran it under `alchemy dev` and saw it. Where a test
  now holds the same thing, Evidence says which.
- **[read]**: read in the vendored source or in Cloudflare's documentation,
  not run.
- **[untested]**: neither. It is a plan.

## What was already decided

- Local development shows up in the hosted dashboard through a **relay, not
  a data tunnel**. Dev webhooks land in a hosted environment. `dh listen`
  holds a WebSocket to that environment's object, which hands deliveries
  down to something like `localhost:3000`. Nothing proxies dashboard reads
  up to a laptop.
- The mockup shows the result as an environment listed under "Linked from a
  machine", with the machine's name and "online".
- The same socket later carries live deliveries to the dashboard
  (milestone 6) and replaces the polling in `dh tail`.

## Words

| Word     | Meaning                                                                                 |
| -------- | --------------------------------------------------------------------------------------- |
| Relay    | The whole mechanism: a socket from a machine to an environment's object, and its rules. |
| Machine  | A computer running `dh listen`. It has a name, for people.                              |
| Listener | The one machine an environment is handing deliveries to.                                |
| Watcher  | A socket that is only told what happens: `dh tail`, the dashboard.                      |

## The decisions, in one table

| Question                 | Choice                                                                                                                                                                      |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What a linked machine is | A second dispatcher, for the destinations that say so. The socket is its queue. It uses the two use cases the dispatcher Worker uses: claim a delivery, record the attempt. |
| Who moves first          | The machine asks (`Take`); the object never picks a socket and claims on its behalf. A machine that has silently gone is never holding a delivery.                          |
| Routing                  | A destination gains one optional key: `via: "listen"`. Its `url` is then an address on the machine.                                                                         |
| Nobody listening         | The delivery waits, pending, for up to an hour. A machine that connects in that time is given it. After that it fails as `Unreachable`.                                     |
| Transport                | A WebSocket accepted with the hibernation API. Text frames, each the JSON form of one Schema.                                                                               |
| Resume                   | Not a protocol feature. Pending deliveries are the cursor: a machine that reconnects asks for work and gets what is still owed.                                             |
| Heartbeat                | The machine sends `ping`; Cloudflare answers `pong` for the object without waking it.                                                                                       |
| Through which Worker     | The API Worker. It checks the credential and `Access.toEnvironment`, then passes the upgrade to the object.                                                                 |
| Credentials              | The ones `dh` has: a session token or an API key, as a bearer token on the upgrade request. A browser sends its cookie.                                                     |
| Online                   | The object holds a listener's socket that was heard from in the last 75 seconds.                                                                                            |
| Two machines             | One listener per environment. A newer one takes over; the older is told and stops.                                                                                          |
| Timers                   | None of its own. Everything timed is a pending delivery's `dueAt`, so the object's one alarm stays with `Wakeup`.                                                           |
| Watchers                 | Same endpoint, `events=` in the query. Sent each row of the change log after the call that wrote it. Up to 32 per environment.                                              |
| The local stack          | `dh listen --local` means the same thing against `bun run dev`. It is how the tests reach the relay; a person rarely needs it there.                                        |

## 1. The wire protocol

One endpoint on the API, for every kind of socket to an environment:

```
GET /v1/environments/<environmentId>/relay?protocol=1&listener=<id>&machine=<name>
Upgrade: websocket
Authorization: Bearer <session token or API key>
```

The request says who is connecting, so the object knows it when it accepts
the socket and no connection is ever open but anonymous. Tags and the
attachment are set at that moment, and both outlast the object being evicted
**[spike]**. The object sends `Welcome` from inside `fetch`, before the 101
is returned, and it is the first frame the machine reads **[spike]**. The
protocol's version is in the query, not in `Sec-WebSocket-Protocol`: a
subprotocol the server does not echo fails the handshake in some clients,
and nothing here needs it.

The frames live in `packages/api/src/Relay.ts`, the contract `dh` may
import. What they carry about a listener (`ListenerId`, `MachineName`) and
the rules for its sockets (`Listener.ts`: which is the listener, which are
retired, when one is aged, when it is online) are the delivery context's,
in `contexts/delivery/src/domain`, since a delivery `via: "listen"` is
what a listener is for. Presence (`packages/api/src/Presence.ts`) names the
principal too, which is tenancy's, so it is defined in the contract that
joins them. A frame is a text message holding the JSON form of one member
(`Schema.toCodecJson`), the same way values already cross from a Worker to
the object.

```ts
/** The query of the upgrade request. */
export const Connect = Schema.Struct({
  protocol: Schema.Literal("1"),
  /** `lsn_<ULID>`: made once by a `dh listen` process, kept across its reconnects. */
  listener: ListenerId,
  /** A label for people, at most 64 characters. Never an identity. */
  machine: MachineName,
});

// From the object to the machine.

/** The first frame on every socket. */
export class Welcome extends Schema.TaggedClass<Welcome>()("Welcome", {
  /** How often to send `ping`. */
  heartbeatSeconds: Schema.Int,
  /** The socket is closed at this age. Connect again before then. */
  reconnectWithinSeconds: Schema.Int,
}) {}

/** There may be a delivery to take. A nudge: it names none. */
export class Waiting extends Schema.TaggedClass<Waiting>()("Waiting", {}) {}

/** The answer to `Take` when there is a delivery: the request to make. */
export class Job extends Schema.TaggedClass<Job>()("Job", {
  job: DispatchJob,
}) {}

/** The answer to `Take` when there is none. */
export class Nothing extends Schema.TaggedClass<Nothing>()("Nothing", {}) {}

/** Acknowledges an outcome, even when its claim was replaced. */
export class Settled extends Schema.TaggedClass<Settled>()("Settled", {
  deliveryId: DeliveryId,
  claimId: Schema.optional(ClaimId),
  status: DeliveryStatus,
  ignored: Schema.optionalKey(Schema.Literal(true)),
}) {}

/** The answer to `Outcome` for a delivery the environment does not have. */
export class Forgotten extends Schema.TaggedClass<Forgotten>()("Forgotten", {
  deliveryId: DeliveryId,
  claimId: Schema.optional(ClaimId),
}) {}

/** Another machine is the listener now. The socket closes after this. */
export class Superseded extends Schema.TaggedClass<Superseded>()("Superseded", {
  machine: MachineName,
}) {}

export const Down = Schema.Union([
  Welcome,
  Waiting,
  Job,
  Nothing,
  Settled,
  Forgotten,
  Superseded,
]);

// From the machine to the object.

/** Give me the oldest delivery that is waiting for a machine. */
export class Take extends Schema.TaggedClass<Take>()("Take", {
  claims: Schema.optional(Schema.Literal(true)),
}) {}

/** What came of sending a job. */
export class Outcome extends Schema.TaggedClass<Outcome>()("Outcome", {
  deliveryId: DeliveryId,
  claimId: Schema.optional(ClaimId),
  durationMillis: Schema.Int,
  outcome: AttemptOutcome,
}) {}

export const Up = Schema.Union([Take, Outcome]);
```

`Job` carries `DispatchJob` unchanged: the method, the URL, the headers
already filtered and with ours added, the body, the timeout. The machine
sends exactly what the dispatcher Worker would. A 5 MiB body is about
6.7 MiB as base64 in JSON. A frame that size went down the socket whole in
the local runtime **[spike]**, and Cloudflare accepts messages up to 32 MiB
**[read]**.

### How a delivery is offered and reported

1. A webhook arrives for a destination that says `via: "listen"`. The object
   stores the request and its delivery as it does today, then sends
   `Waiting` to the listener if there is one.
2. The machine sends `Take`. The object claims the oldest delivery waiting
   for a machine, exactly as `claimDelivery` does for a dispatcher (it is
   held for 90 seconds), and answers `Job`. With nothing to claim it
   answers `Nothing`.
3. The machine makes the HTTP request, within the job's timeout, and sends
   `Outcome`.
4. The object records the attempt, settles the delivery and answers
   `Settled`. The machine asks again.

The machine also asks as soon as it is welcomed, so whatever built up while
it was away comes down oldest first, with no paging and no list of what has
been announced. It keeps at most six deliveries in hand at once, takes
outstanding and requests running together, as the dispatcher's limit is.
Told `Nothing`, it stops asking until it is told `Waiting` or connects
again.

Only the active listener can take a job. It sends `Take` with
`claims: true`. The job carries a fresh `claimId` alongside the stable
`deliveryId`. The machine echoes both in `Outcome`, even when reconnecting
on a different socket. A matching claim can settle after its lease lapses
until a new job replaces it. The object echoes both IDs on `Settled` or,
if the delivery is gone, `Forgotten`. A superseded outcome gets `Settled`
with `ignored: true` and the current status. The CLI drops just that report
and warns on stderr. During a directory outage a superseded report gets
`Forgotten` instead, echoing only its submitted IDs. This lets the listener
discard the stale report without revealing the current status. A duplicate
of a recorded result is acknowledged again.

**Rolling upgrades.** These additions keep protocol 1. New listeners
accept jobs without a claim ID from older servers. Older listeners send
`Take` without `claims` and can receive a new delivery once. The object
stores `fresh` only on creation, then the last claim ID, or NULL for a
legacy hand-out. NULL also covers existing rows at migration, so a report
already in flight can still finish. Replays and cancellations preserve
this history. If an older listener asks for work that might have been
handed out before, the object leaves it unclaimed. While other legacy
jobs have active leases, it answers `Nothing` so the listener can finish
them. After the last `Settled`, a `Waiting` prompts another `Take` if the
upgrade is still needed. That `Take` closes the socket with 4002 (update
dh). An abandoned lease stops blocking the upgrade after 90 seconds.
An untagged result can never answer a job with a claim ID.

`Outcome` has no `startedAt`. The object stamps it when the outcome
arrives, as that moment less the duration: a laptop's clock is not trusted
to order attempts.

A `Responded` outcome carries the response's headers (`headers`), as far
as `HttpSender` keeps them (at most 50 and 8 KB as UTF-8, a `set-cookie`
by name only), for the attempt's detail on the request's timeline
(docs/timeline.md). A machine sends what it likes, so the environment
keeps them by the same rule again when it records the attempt
(`asKept` in the delivery context's `Attempt.ts`, on every attempt
whoever reports it), and the response's excerpt to its 4 KB. The field is optional: a `dh listen` from before it
sends none, its `Outcome` is read as ever, and its attempts say the
headers were not recorded. The protocol only grows, so its version does
not change for it.

**Rejected: the object pushes.** It would pick a socket, claim the delivery
for it and send the job. A laptop whose lid has closed keeps its socket
open on the server for a while, so each delivery pushed into it is locked
for 90 seconds and then again. Asked for, a delivery is only ever held by a
machine that is there to ask.

**Rejected: announce each delivery by identifier and claim it by
identifier.** That is the dispatcher's protocol to the letter, but the
backlog then needs paging and the object needs to remember what it
announced, which it forgets when it sleeps.

### Heartbeats

The machine sends the text `ping` every `heartbeatSeconds` (30) and expects
`pong` within 10 seconds. Neither is JSON: Cloudflare answers a message that
matches exactly, for the object (`setWebSocketAutoResponse`). A ping
answered this way never reaches `webSocketMessage`, does not wake a sleeping
object, and does not keep an idle one in memory **[spike]**. If no `pong`
comes the machine closes the socket itself and connects again.

The machine is the side that must notice a dead connection, because it is
the only side that can. A connection that is cut reaches the object as
`webSocketClose` with 1006. One that goes silent, as a closed laptop's
does, reaches it as nothing at all: the socket stays in
`state.getWebSockets()` **[spike]**. So the object needs no heartbeat of its
own, and trusts none of its sockets to be alive: when someone asks who is
online it reads when each last pinged
(`getWebSocketAutoResponseTimestamp`), which the runtime keeps across
eviction **[spike]**.

### Reconnect and resume

The machine connects again after any close it did not ask for, waiting 1
second, then doubling to 30, with jitter, for as long as `dh listen` runs.
The wait starts over once a connection has been welcomed. It keeps its
`listener` identifier, so the object knows it is the same listener and not
a second machine.

Nothing is resumed, because nothing is kept on the connection:

| What was in flight when the socket dropped | What happens                                                                                                                                                                   |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A `Waiting` that never arrived             | The machine sends `Take` when it is welcomed.                                                                                                                                  |
| A request to `localhost`, still running    | The machine finishes it, keeps the outcome, and sends `Outcome` on the next connection. It is recorded only if the delivery is still pending under the same claim. **[spike]** |
| An `Outcome` sent, no `Settled` seen       | The machine sends it again on the next connection. Same rule.                                                                                                                  |
| A `Job` that never arrived                 | The claim lapses after 90 seconds and the delivery is offered again. The same cost as a dispatcher that stops after claiming.                                                  |
| A reconnect that takes longer than a claim | The delivery is taken and sent a second time. Delivery is at least once, here as everywhere; `x-durablehooks-delivery-id` tells a repeat.                                      |

How the socket closes tells the machine what to do:

| Close                                                       | The machine                                                  |
| ----------------------------------------------------------- | ------------------------------------------------------------ |
| 4001, after `Superseded`                                    | Stops, saying which machine took over.                       |
| 4002, the protocol version is not spoken                    | Stops, saying to update `dh`.                                |
| 4003, the socket reached its age                            | Connects again at once, which checks its access again.       |
| 4004, a newer socket has the same `listener` identifier     | Stops. See below.                                            |
| 1007, a frame from the machine is not one of the protocol's | Stops, saying to update `dh`, rather than send it once more. |
| Anything else, or no close at all                           | Connects again, backing off.                                 |
| The upgrade is refused (401, 403, 404, 426)                 | Stops, with the reason.                                      |

4004 is what an old socket gets when the same `dh listen` has connected
again: by then that process has given the old socket up, and nobody reads
the close. If a `dh listen` does read it on the socket it is using, another
process is using its identifier, and it must stop: in the spike, two
processes that shared one and both reconnected took the socket from each
other without end **[spike]**. The identifier is random and made by each
process for itself, so this is a bug's symptom, not a way of working.

A WebSocket client is not shown the status of a refused upgrade. On Bun, a
401, a 403 and a server that is not there all fail the same way, as an open
error whose message text alone differs **[spike]**. So `dh listen` first
makes an ordinary call to the API, which fails with the typed errors every
other command already handles, and only then upgrades.

### Watchers

`dh tail` and the dashboard use the same endpoint with `events` in the
query instead of `listener` and `machine`:

```
GET /v1/environments/<environmentId>/relay?protocol=1&events=now
GET /v1/environments/<environmentId>/relay?protocol=1&events=<sequence>
```

A query with `events` is a watcher's, whatever else it carries. `now`
means nothing from before it connected; a sequence (digits, 0 or more)
means every row of the change log after that one, then each row as it is
written. The change log already exists, is written in the same transaction
as every change, and numbers its rows, so a watcher resumes by saying the
last sequence it saw. It is the only cursor: the object keeps nothing for a
watcher in memory, and the sequence it has been sent up to is in its
socket's attachment, beside the principal and when it connected.

The frames are a union of their own (`WatchDown` in `Relay.ts`), so a
listener's `Down` is unchanged and the protocol's version stays `1`:

```ts
/** The first frame on a watcher's socket. */
export class Watching extends Schema.TaggedClass<Watching>()("Watching", {
  heartbeatSeconds: Schema.Int,
  reconnectWithinSeconds: Schema.Int,
  /** The next `Change` is the row after this one. */
  after: Sequence,
  /** Rows it asked for will never be sent: read everything again. */
  missed: Schema.Boolean,
}) {}

/** One row of the change log, as written. */
export class Change extends Schema.TaggedClass<Change>()("Change", {
  sequence: Sequence,
  occurredAt: Schema.DateTimeUtc,
  kind: Schema.String,
  subjectId: Schema.String,
  payload: Schema.Json,
}) {}

/** Who is listening changed: read presence again. */
export class ListenerChanged extends Schema.TaggedClass<ListenerChanged>()(
  "ListenerChanged",
  {},
) {}
```

**Who is listening, pushed.** `ListenerChanged` is sent to every watcher
when a listener's socket is let in (a new machine, one taking over, or the
same `dh listen` replacing its socket), from `fetch` once `Welcome` is
sent, and when a listener's socket closes, from `webSocketClose`, whichever
socket it was (`WatcherSockets.announceListener`). A watcher's own close
sends nothing. It is a nudge, not the presence: presence names the
principal and the machine, which the API serves to whoever may read the
environment, and a client reads it there with the rest of what it shows,
through one path, rather than from a copy here that would have to keep in
step with the API's. It is not a row of the log, has no sequence and is
never replayed: a watcher that connects reads presence once, as it reads
everything else, and one that missed a nudge reads it on its next
connection or at the half-minute read. A send that fails is logged and
passed over. A machine that goes silent without closing is never
announced: nothing in the object notices, and it keeps no timer to (its
one alarm is the sweep's); presence says offline once it has not been heard
from for 75 seconds, when next read. Both clients skip a frame they cannot
decode, so a `dh tail` or a dashboard built before the frame existed is
untouched, and the protocol stays `1`. `dh tail` skips it; the dashboard
reads that environment's presence, and the list of environments, which
holds the directory's record of the machine, at once.

`Change` is named so rather than `Event` because `Event` is a global a
client already has. It carries the event as the JSON the log stored, not as
a member of a closed union of today's events: the log holds rows written by
older code, and a watcher built today must be able to skip a kind added
tomorrow. `eventOf` in the contract reads a change as a `DeliveryEvent` or
a `RoutingEvent`, or answers that it is not one this build knows, so no
client parses a payload by hand.

**How far back.** A watcher is replayed at most 500 rows (`replayLimit`).
Asked for more, or for a sequence the log has not reached, the object sends
none of them: `Watching` says `missed: true` and `after` is the newest row,
and the watcher reads what it shows again over the API, then follows the
stream from there. Replaying thousands of rows down a socket would cost
more than the reads it saves, and a watcher that was away that long is
better served by the API's own pages. `missed` is a field of the first
frame, not a frame of its own, so a client cannot read the stream without
having been told.

**How rows reach watchers.** Nothing in the contexts tells anyone that a
row was written; the rows are read back by sequence. The environment
object runs `publish` after every call and handler that can write to the
log (`receive`, `claimDelivery`, `recordAttempt`, the three replays,
`applyRouting`, `pause`, `resume`, the alarm, and a listener's frames),
however the call ended, since one can fail after it wrote. `publish` reads
the watchers' sockets, reads the log from the lowest of their sequences, a
page of 500 at a time, sends each watcher the rows after its own sequence
and writes its new sequence into its attachment. With nobody watching it
costs one `getWebSockets("watcher")`. It never fails the call it follows.
A watcher it could not send its rows to, because the log could not be read
or the send failed, is closed with 1011: its sequence has not moved, so it
connects again and asks from where it was. Left open it would look healthy,
its heartbeat answered by the runtime, and stay owed those rows until some
later change brought them, while a dashboard said Live. A watcher that
connects is caught up the same way, from inside `fetch`, before the 101 is
returned, and closed the same way if that fails.

Rejected: a port in the delivery and routing contexts that announces each
event as it is saved. Every repository method that writes would have to
call it, which moves the risk of a write path that forgets into two
contexts instead of one file, and the rows would still have to be read
back for a watcher that reconnects. Rejected too: an in-memory queue of
rows, which eviction loses.

Two publishes that overlap can send a row twice, so a watcher skips any
sequence it has already seen. Rows reach watchers once the call that wrote
them has finished, not while it runs.

**What a watcher may send.** Only the heartbeat, `ping`. Anything else is
closed with 1007, as an unreadable frame from a listener is.

**How many.** Up to 32 watchers per environment (`watcherLimit`). One more
is the one refused: its socket is opened and closed at once with 4005,
since a client cannot read a refused upgrade's status. Each watcher costs
the object a frame per row, written while it answers the call that wrote
it, so the number is bounded; a dashboard tab or a `dh tail` is one each.

**Its lifetime.** An hour, as a listener's: closed with 4003, the watcher
connects again with its sequence, and access is checked again. A watcher
sets no timer. A socket past its hour, or whose attachment does not read,
is closed when `publish` or a newcomer comes across it.

**Watchers are not listeners.** Their sockets are tagged `watcher`, and
everything that picks the listener (presence, the nudge, the takeover, who
may `Take`) reads only sockets tagged `listener`. The watcher's side is
`WatcherSockets.ts`, beside `RelaySockets.ts`, and its rules are in
`Watcher.ts`, tested in a table. They are not the delivery context's, as
`Listener.ts` is: the change log is written by two contexts and owned by
neither. Reading it back is `adapters/sqlite/src/ChangeLog.ts`, for the
same reason, with no port.

A paused environment still serves watchers, as it still serves reads.
Purging closes every socket, watchers' too.

**What `dh tail` does with it.** It connects with `events=now`, so what was
there before it started is not shown, and says it is watching once
`Watching` arrives. A `RequestReceived` carries the request's whole
summary (`query`, `source` and `contentType` beside the rest), so tail
prints its line from the row and reads nothing; only a row written before
the event carried those three, reached by resuming across the deploy that
added them, is read over the API, request and all. An `AttemptRecorded`
carries the attempt as it left the delivery (its number, its outcome, the
status it left, when the next is) and where it went (`destination`,
`url`), so tail prints its line from the row too: `Retrying` when the
attempt left the delivery pending, `Settled` when it settled it, each
with the delivery as that attempt left it (`AttemptedDelivery`), never as
it stands when tail gets to it. Only a row written before the event
carried `destination` and `url` is read, for those alone. Every
attempt is recorded through one path (`settle`), a sender's report and the
sweep giving up a machine's delivery alike, so every way a delivery
settles reaches it as an `AttemptRecorded`, and each prints a line,
however soon the next attempt or a replay follows. An issue opening and being resolved
(`IssueOpened`, `IssueResolved`, written in the transaction of the
attempt that opened or resolved it, or of a person's change) carry all
their line says, so tail prints them from the row: `!!` and the issue,
destination, kind and the delivery that opened it; `ok` and what resolved
it, with what it counted. A `dh` from before issues does not know the two
kinds, and skips them as any kind it does not know. The reads run beside
the socket, eight at a time, and every line prints in the order of the
rows, read or not. Other kinds print nothing, `IssueAcknowledged` among
them.

The dashboard reads its issues again (`IssuesTag`) for an issue's row,
and for every `AttemptRecorded`, which counts in an issue whether or not
it opens or resolves one. No frame of the protocol changed for issues:
they are three more kinds of row.

It holds the socket as `dh listen` does, with the same code
(`apps/cli/src/RelaySocket.ts`, its rules in `RelayRules.ts`): the
ordinary API call before every connection, the heartbeat, the backoff. It
connects again with `events=<the last sequence it saw>`, or the `after` of
its last `Watching` when no `Change` has come since, and skips a sequence it
has seen. `missed` is said on stderr, once, and it carries on from `after`.
What waits to be printed is bounded, a thousand lines read or not: a row is
admitted only when there is room, and the cursor moves with its admission
as one step, so a row is never behind the cursor without being queued.
With no room, tail says it is behind and stops reading the socket; if that
lasts, its heartbeat goes unanswered, the socket is dropped, and the next
one asks for the rows after the last admitted, or is told it `missed` them.
Its closes are a listener's (the table above) but for its own: 4005, the
environment's watchers are full, stops it, saying so. 4001 and 4004 are a
listener's and mean nothing to it.

**The cookie and `Origin`.** A browser cannot set a header on a WebSocket,
so the dashboard's upgrade is authenticated by its session cookie. A
cookie alone would let any page open the socket, so the API Worker refuses
an upgrade whose credential is not in an `Authorization` header unless its
`Origin` is the dashboard's: the web origin the stack bound into the
Worker, compared as sign-in compares its own trusted origins
(`TrustedOrigins.ts`). The admin origin, which sign-in also trusts, does
not open the relay. The
refusal is a 403 in the API's own shape, before the object is called. A
bearer credential, which is what `dh` sends, is not subject to it: no page
can make a browser send one. With sign-in off there is nothing to check.

**Through the web Worker.** The dashboard reaches the API through the web
Worker, which passes `/v1` on to the API Worker. Its forwarder re-sends an
ordinary request through an HTTP client and streams the body back, which an
upgrade does not survive (the handshake through it answered 500). So an
upgrade on a forwarded path is handed to the service binding as the
request the runtime gave, through Alchemy's `fromCloudflareFetcher`, the
same adapter a Durable Object stub's `fetch` uses, and the API Worker's 101
comes back with its socket. The request keeps this origin's address and
the browser's `Origin`, which the check above compares. A listener's
upgrade may pass through too, though `dh` is given the API Worker's own
address.

### Rejected transports

- **Effect RPC over Alchemy's WebSocket transport** (`RpcWebSocket`). It
  hibernates, but its calls go from client to server, and a call still in
  flight when the object is evicted is reset **[read]**. The relay's
  traffic starts at the server and must outlive eviction.
- **Server-sent events down, HTTP up.** It fits `HttpApi` and needs no new
  authentication. But an open response keeps the object in memory and
  billed for as long as `dh listen` runs, and is cut when the object is
  evicted.
- **Long polling**, which is what `dh tail` did before it held a watcher's
  socket, at a second's delay and a request a second.
- **A queue the machine pulls from.** It would need Cloudflare credentials
  on the laptop, and says nothing about who is online.

## 2. How it fits the delivery model

**A linked machine is a second dispatcher.** Not a destination, and not a
new kind of delivery. The dispatcher Worker is told about a delivery by a
queue message, claims it, sends it and records the attempt. A machine is
told by the socket, and does the same three things through it. The claim
and its 90-second lease are the dispatcher's own, built by the same code,
and with `recordAttempt` and the sweep they are the whole of the
guarantee.

What the delivery context learns:

- **A delivery knows how it is sent**: `via`, `"dispatch"` or `"listen"`,
  fixed when it is created. (Its URL and timeout were fixed too when this
  was written; since retries they follow the destination in routing, and
  `via` alone is fixed.) A new column with a default, and a partial index
  over pending deliveries by `via`.
- **`Requests.receive` and the sweep (`Sweep.run`) hand a delivery to the
  right sender.** Deliveries for the dispatcher go on the queue as now. For the
  rest there is a second port beside `DispatchQueue`, `Listeners`, with one
  method, `nudge`, which the environment object implements by sending
  `Waiting` to the listener's socket, if there is one.
- **A new use case, `Deliveries.take`**: claim the oldest pending delivery
  for a machine that nobody holds. `Deliveries.claim` refuses a delivery
  that is not the dispatcher's, so a stray queue message cannot send one
  from the cloud.
- **An attempt is recorded only from the sender the delivery belongs to.**
  `recordAttempt` is told who reports, the dispatcher or a machine, and
  checks that the outcome belongs to the current claim before recording it.

The query behind `take` names its partial index (`INDEXED BY`). Without
statistics, which an object never gathers, SQLite's planner preferred a
wider index and read every pending delivery.

**Rejected: the dispatcher Worker sends through the socket.** The Worker
would call the object, the object would write to the socket and hold the
call open until the machine answered. That is the data tunnel that was
ruled out, and it spends an object's time waiting on a laptop.

### While no machine is connected

The delivery is created pending and stays so. A machine that connects is
given it, oldest first. If none has taken it an hour after it was created
(or, once replayed, an hour after its replay; and if its environment was
suspended meanwhile, an hour after it was resumed), the object settles it as
failed, with one attempt whose outcome is `Unreachable`: "No machine was
listening.", or, when one was connected and did not get to it, "A machine
was listening, and did not take it in time.". A machine that asks after
that hour, before the sweep has come for it, is not given it.

- **Why wait at all:** the common gap is seconds long. `dh listen` is
  restarted, a laptop wakes, a deploy drops the socket. A webhook sent in
  that gap should arrive. The link was also built before replay, when
  waiting was the only way to get a webhook that came early. Now a
  delivery that was given up can be replayed, and waits an hour again
  from its replay.
- **Why stop:** a provider that posts all weekend should not flood
  `localhost` on Monday morning, and pending deliveries that nobody will
  ever take should not pile up in the sweep.
- **Why `Unreachable`, not a new status:** the machine could not be
  reached, which is what `Unreachable` says. A fourth status would have to
  be taught to every client for a case the model already describes.

The sweep does this with what it has. A waiting delivery's `dueAt` is first
30 seconds out, as any delivery's is. When the sweep finds such deliveries
due it nudges once, however many there are. If a machine was there, each is
looked at again after the doubling wait a requeue uses, never past the
hour's end. If nobody was, `dueAt` goes to the hour's end and the delivery
is left alone until then: a connecting machine's `Take` does not look at
`dueAt`. Each of these is written to the change log, as every change is.

## 3. How routing names it

```ts
export default defineConfig({
  destinations: {
    app: { url: "http://localhost:3000/webhooks/stripe", via: "listen" },
    audit: { url: "https://audit.example.com/in" },
  },
  connections: [
    { source: "stripe", destination: "app" },
    { source: "stripe", destination: "audit" },
  ],
});
```

A destination has an optional `via`. Absent, the dispatcher sends to `url`
from Cloudflare. `"listen"`: whichever machine is running `dh listen` sends
to `url` from where it is.

What routing learns: `Destination` gains `via` as an optional key
(`RoutingDefinition.ts`), `Target` carries it, and the object's `receive`
(`EnvironmentCore.ts`) passes it to the delivery context with the rest of
the target. The types
people write against gain it too (`apps/cli/src/config.ts`). It is the
"add something to the config file" recipe, and nothing else changes: a
stored definition without the key reads as it did.

Every destination still has a `url`, so a delivery still has a URL to go
to and every screen that shows a destination still has one to show.

**The machine decides where it will send.** The URL comes from the
environment's routing, which anyone with access to the environment can
change. So `dh listen` sends only to its own machine (`localhost`, any
address in `127.0.0.0/8`, `[::1]`) unless it is started with
`--allow-host <host>`, and
refuses anything else as `Unreachable` with a reason that says so.
Otherwise a colleague's `dh apply` could aim a laptop at its own network.

When hosted destinations are restricted to public addresses (a known gap in
definition.md), a refused `localhost` URL is the moment to say "add
`via: "listen"`".

**Rejected: `dh listen --forward stripe=http://localhost:3000/...`.**
Stripe's and Svix's shape. Routing would then live in a shell history
instead of the file that exists to hold it.

**Rejected: a URL on `localhost` means the machine, with no key.** It
guesses, and guesses wrong for `http://app.test` or a container's name.

**Rejected: `{ local: "http://..." }` in place of `url`.** It reads well,
but "local" already means the local stack everywhere else, and a
destination with one of two keys is two types where one will do.

## 4. Who may connect

The upgrade travels **through the API Worker**. It is the Worker that has
the control database and Better Auth, and so the only one that can tell who
is asking. The ingest Worker is public and knows no one; the host Worker
serves nothing.

1. `dh listen` resolves its target as every command does (`Target.ts`):
   which API, which credential, which environment. It turns the API's
   address into `wss://` (or `ws://`) and sends the credential as a bearer
   token on the upgrade request. Bun's WebSocket takes headers, and
   Effect's `Socket.makeWebSocket` passes them when it is given
   `BunSocket.layerWebSocketConstructor`; the global constructor's layer
   throws on headers **[spike]**.
2. The API Worker resolves the principal exactly as the `Authentication`
   middleware does: `KeyHolder` for a `dh_...` key, `SignedInUser` for a
   session, `Anyone` with sign-in off. The code that does it is taken out
   of the middleware so both use it.
3. `Access.toEnvironment(principal, environmentId)`. A refusal is a plain
   403 and the object is never called, so a stranger cannot wake one.
4. The Worker passes the request to the object
   (`environments.getByName(id).fetch(request)`), with the principal in a
   header it sets itself, which replaces one of that name the caller sent.
   The object accepts the socket and the Worker returns the object's 101,
   from one Worker's script to an object in another's **[spike]**. From
   then on the socket is between the machine and the object; the Worker's
   part is over. A refused upgrade never wakes the object **[spike]**.

The route sits beside the `HttpApi` router, as `/api/auth/*` and `/device`
do, because the answer is a raw 101 with a socket on it. Unlike those it is
authenticated. `HttpApi` would pass a handler's raw response through
**[read]**, but the route would then be in the generated client and the
OpenAPI document as an ordinary GET, which it is not.

The object writes the principal into the socket's attachment. It is the
record of who is listening, shown with the machine's name.

**Access is checked when the socket opens, and again within the hour.** A
session can be revoked, a key deleted, a member removed, and an open socket
would not know. So no socket lives longer than an hour: the object closes
one that has reached that age with 4003, and the machine connects again
through the Worker, which checks again. The object needs no timer for it.
It looks at a socket's age whenever it picks the listener's socket, which
it does before every use of one, the only moment an old socket could do
any harm. `dh listen` also makes its ordinary call to the API before every
reconnect, not only the first, so a revoked key stops it there with the
usual message. The rule is tested; a socket actually reaching an hour is
not run.

With sign-in off every request is `Anyone`, and anyone who can reach the
stack can listen, as they can do everything else there.

## 5. Presence

**Online** means the environment's object holds an open socket tagged
`listener` that was heard from in the last 75 seconds: two heartbeats and
some slack. Heard from is the later of when it connected and when it last
pinged. Both are read from the runtime, not from storage:
`state.getWebSockets("listener")`, the socket's attachment and
`getWebSocketAutoResponseTimestamp`. Nothing is written to keep presence
true, and an object that was evicted while the pings went on still answers
correctly **[spike]**.

A socket that merely exists is not enough, twice over. A closed laptop's
socket stays accepted on the server until the network gives up on it. And a
socket the object has itself closed stays in `getWebSockets` for a while,
closing: in the spike a replaced socket was still listed, and still inside
its 75 seconds **[spike]**. So the listener is the newest socket whose
`readyState` is open, and presence, the nudge and the takeover look at that
one only.

**The machine's name comes from the machine**: `--name`, else
`DURABLEHOOKS_MACHINE`, else the computer's name as its owner sees it (on
macOS `scutil --get ComputerName`, "Mara's MacBook"), else the hostname
without `.local`. It is a label and is treated as one: at most 64
characters, shown as text, never compared or trusted. Who is listening is
the principal.

**Two machines.** An environment has one listener. A socket that connects
with a different `listener` identifier takes over: the object sends the
older one `Superseded` with the newcomer's name, closes it with 4001, and
that `dh listen` stops instead of reconnecting, which is what keeps two
machines from taking the environment back from each other for ever
**[spike]**. A socket with the same identifier is the same `dh listen`
reconnecting, and quietly replaces its old socket, which is closed with
4004 and no `Superseded`.

A delivery is one obligation with one outcome, so two machines cannot both
be sent it. Sharing them out between two laptops at random helps nobody.
Two people who each want every webhook each have an environment, which is
what the mockup shows: the environment is the thing that is linked.

Watchers are not listeners. Up to 32 may watch an environment, and none of
them is ever the listener (section 1, "Watchers").

**Where the dashboard reads it.** The object answers a new call,
`presence`, with the listener's machine, principal and times, or nothing.
The API serves it as `GET /v1/environments/<id>/presence`, and `dh listener`
prints it. A dashboard watching the environment is told when it changes
(`ListenerChanged`, section 1, "Watchers") and reads it again then, besides
every half minute. For the list of environments, the directory must know which ones
to ask without waking every object: the API Worker, which every upgrade
passes through, records the machine's name and the time on the
environment's row in the control database, in one statement
(`RelayUpgrade.ts`, `Environments.recordMachine`). It does so only for a
listener's query (`Connect`, never a watcher's `events`), only once the
object has answered 101, and only with sign-in on, where there is a
directory. It writes before passing the 101 on, bounded to two seconds, and
a failure is logged and the socket opens all the same: the record is a
courtesy to a list, and nothing in the stack does work after a response.
It is never cleared. Every answer that carries an environment carries it,
as `machine`: `{ name, connectedAt }`, or `null` when no machine has ever
listened. An environment with a recorded machine is "linked from a
machine"; whether it is online is asked of its object. An operator is not
given the field (`EnvironmentEntry` in `TenantDirectory.ts`): the control
plane says whether a machine is listening, not which.

## 6. Hibernation and the one alarm

The socket is accepted with the hibernation API (`Cloudflare.upgrade`), so
Cloudflare may evict the object and keep the socket open. A message, an
alarm or a call brings the object back: its constructor runs again, then
the handler **[spike]**. In the local runtime that happens after ten idle
seconds, with the machine's socket open throughout. An object that held a
plain socket would stay in memory, and be billed, for as long as
`dh listen` ran.

So the object keeps nothing about a socket in memory:

- **Who a socket is** is in its attachment (identifier, machine, principal,
  when it connected) and its tag (`listener` or `watcher`). Both survive
  eviction **[spike]**.
- **What is owed** is the deliveries table. A claimed delivery is a row with
  `claimedUntil`, not a promise held by a fiber. If the object is evicted
  between `Job` and `Outcome`, the `Outcome` wakes it and `recordAttempt`
  works from the row.
- **Heartbeats do not wake it,** and do not keep it awake **[spike]**.

**The relay sets no alarm and needs none.** Everything it does later is a
pending delivery falling due, which the sweep already handles on the
object's one alarm, through `Wakeup`:

| What must happen later                    | What makes it happen                            |
| ----------------------------------------- | ----------------------------------------------- |
| Nudge again for a delivery nobody took    | Its `dueAt`, and the sweep.                     |
| Offer again a delivery whose claim lapsed | Its `dueAt`, set to the claim's end, as today.  |
| Fail a delivery no machine came for       | Its `dueAt`, set to the hour's end.             |
| Close a socket that is too old            | Checked when the object is about to send on it. |
| Stop calling a silent machine online      | Worked out when presence is read.               |

An alarm that fires while the object sleeps with a socket open wakes it,
and the handler finds the socket by its tag and can send on it **[spike]**.

**The handlers are not type-checked.** `fetch`, `alarm` and the
`webSocket*` handlers are returned beside the typed calls, and `make`
checks what is returned against the call interface only. A handler whose
name is misspelt compiles and is never called **[spike]**. The call
interface must not declare `fetch` itself: Alchemy's stub already has one.
So each handler gets a test that reaches it.

Two things to stay away from. `Alchemy.makeCallback` and `scheduleEvent`
keep their own jobs on the object's native alarm **[read]**: used in the
environment object they would move the sweep's wake-up, which is the thing
docs/pitfalls.md forbids. And Alchemy's RPC transport insists on owning the
auto-response pair **[read]**, so it cannot share an object with this
heartbeat.

**A deploy.** An idle object picks up new code at its next wake and its
hibernating sockets stay connected. A busy one is reset after five minutes,
which closes them **[read]**. Either way the machine's reconnect covers it,
which is why reconnecting is part of the first slice and not a refinement:
every merge to `main` deploys `prod`.

## 7. The local stack

`dh listen --local` connects to the local API Worker and means exactly what
it means against a hosted one. The object is the same code and does not
know where it runs.

- `alchemy dev` runs Workers and objects in workerd. The upgrade, the
  hibernation API, eviction with a socket open, attachments, tags and the
  auto-response all behave there as described above **[spike]**.
- **A code change drops every socket.** `alchemy dev` reloads the Worker
  and the machine's socket ends with 1006 and no close frame; `dh listen`
  reconnects and the object runs the new code **[spike]**. Stopping
  `alchemy dev` and starting it again does the same, and the object's
  storage, with whatever was pending, is still there **[spike]**.
- The relay does not use the dispatch queue, so the local queue's habit of
  dropping a message sent before its consumer registered does not touch a
  delivery that goes `via: "listen"`.
- A person developing against `bun run dev` has little use for it: the
  local dispatcher is already on their machine and reaches `localhost`
  directly. Leave `via` off there and nothing changes.
- The tests are who need it. The integration layer connects a socket to
  the stack it boots in-process, which accepts the upgrade as `alchemy dev`
  does **[spike]**, and an end-to-end journey runs `dh listen` as a process
  with Acme as the app behind it, neither with a Cloudflare account.

A config file with `via: "listen"` applied to the local stack waits for
`dh listen --local`, as it would anywhere. One rule everywhere was chosen
over "the local stack ignores `via`", which would have been kinder to that
one case and made the relay untestable where the tests run.

What only Cloudflare can show is listed under [Evidence](#evidence). Since
only `prod` is deployed, the relay's first real run is there.

## 8. The build plan

Each slice ends in something that runs, and each follows the "add a use
case" recipe: domain, use case, SQLite, `EnvironmentRpc`, `EnvironmentCore`,
`EnvironmentClient`, then the API and `dh`.

1. **Routing and deliveries learn `via`.** Built. `Destination.via`, the
   config types, `Target.via`; `Delivery.via` with its migration and index;
   `receive` queues only what the dispatcher sends; the sweep fails a
   waiting delivery at the hour.
2. **The socket.** Built. `packages/api/src/Relay.ts`; the object's `fetch`
   and `webSocket*` handlers (`RelaySockets.ts`, with its rules in the
   delivery context's `Listener.ts`); the heartbeat; the upgrade route in
   the API Worker (`RelayUpgrade.ts`), with the credential check taken out
   of the middleware so both use it (`Principals.ts`);
   `presence` as a call and an endpoint; `dh listen`, which connects, says
   who it is and reconnects; `dh listener`, which shows who is listening.
3. **Deliveries over it.** Built. `Deliveries.take`, the `Listeners` port,
   `Take`, `Job`, `Nothing`, `Outcome`, `Settled`, `Forgotten`; `dh listen`
   sends with the dispatcher's own sender and keeps to its own machine.
   _Runs:_ end to end, hosted and local, a webhook posted to ingest arrives
   at an app through `dh listen`, `dh deliveries` shows it delivered, and
   one posted while `dh listen` was stopped arrives when it starts.
4. **Presence where people see it.** The server side is built: the
   directory records the machine (`machine_name`, `machine_connected_at`
   on `environments`), every answer that carries an environment carries it
   as `machine`, and `dh environments list` names it. The dashboard's
   environment menu is built (`EnvironmentShell.ts`, its rules in
   `app/domain/Linked.ts`): environments the directory says a machine
   linked are grouped under "Linked from a machine", with the machine's
   name and "online" from presence, or when it last connected; presence is
   asked of the environment shown, and of the linked ones while the menu
   is open, every half minute, and the environment shown at once when its
   watcher hears `ListenerChanged`. With sign-in off the bar names the
   machine presence reports. _Runs:_ end to end, the bar and the menu
   against a real `dh listen`, hosted
   (`e2e/journeys/hosted/local-environment.e2e.ts`); the bar with sign-in
   off in the dashboard's scenes (`apps/web/test/app/EnvironmentPage.test.ts`).
5. **Events on the same socket** (milestone 6). The server side is built:
   `events=` in the query, `Watching` and `Change` frames from the change
   log (`WatcherSockets.ts`, its rules in `Watcher.ts`, the log read back in
   `adapters/sqlite/src/ChangeLog.ts`), `publish` after every write, the
   watcher limit, the `Origin` check (`TrustedOrigins.ts`), and the web
   Worker passing an upgrade through. `dh tail` is built on it: it holds a
   watcher's socket instead of polling, shares the socket's handling with
   `dh listen` (`RelaySocket.ts`, `RelayRules.ts`), and reads over the API
   what a row does not carry (`Tail.ts`, its rules in `TailRules.ts`).
   _Runs:_ end to end, a request, its retries and its outcome, and a
   delivery `dh listen` sends, each shown by `dh tail`. The dashboard is
   built on it too: `EnvironmentPage` holds one watcher per environment
   shown (`apps/web/src/app/services/Watcher.ts`, its rules in
   `app/domain/WatchRules.ts`), on the page's own origin with its session
   cookie. A row makes the screens read again what it touched, through the
   queries' tags (a delivery's row, the lists and only the page of the
   request it names), at most once a second; the screens are held until
   the first stream begins (a second at most) and read once then, and
   `missed` and a resume after a drop read everything once; while the socket is
   down the screens are read every five seconds, as before, and while it is
   up only once a minute, in case a row is lost. "Live" is said only while
   it is up. 4003 connects again at once; 4005 and a socket that never
   opens wait 15 seconds, doubling to two minutes; 4002, 1007 and 1008 stop
   it and say a reload is needed. _Runs:_ end to end, a webhook shown in
   the open Requests list within ten seconds once it says "Live", local
   and hosted, in Chrome, which also shows a same-origin socket passes
   `connect-src 'self'`.
6. **The local environment, and presence pushed.** Built. Every member has
   a local environment of their own in each workspace (`localTo` on the
   directory's row, `Environments.local`, `POST
/v1/workspaces/<id>/environments/local`), made the first time it is
   opened; the menu always offers it first under "Linked from a machine";
   its Overview shows the steps to connect a machine
   (`app/components/ConnectMachine.ts`, its rules in `app/domain/Local.ts`)
   and, once one has connected and left, the command that brings it back;
   the bar says how its machine stands on every tab. `ListenerChanged` is
   sent to watchers on every listener's arrival and close, and the
   dashboard reads presence at once. _Runs:_ end to end, a new person picks
   their local environment, runs the commands the page shows with `dh`,
   and the page says the machine is online within ten seconds, without a
   reload (`e2e/journeys/hosted/local-environment.e2e.ts`).

No new Cloudflare resource or binding is added, so the token CI deploys
`prod` with needs nothing new.

## Decisions the user made

Each was put with a recommendation and the alternatives, and settled on
2026-11-28 as recommended.

1. **How long a delivery waits for a machine:** an hour, then it fails.
   Rejected: fail at once (the simplest, but a webhook sent while
   `dh listen` restarts is lost until replay exists), and wait for ever
   (nothing is lost, and Monday morning brings the weekend's webhooks all
   at once).
2. **What a person writes:** `via: "listen"` on a destination. The others
   are in section 3.
3. **Two machines:** one listener, the newer takes over. Rejected: refuse
   the second unless it says `--takeover`, which is more careful and one
   more thing to type when moving from a desk to a laptop.
4. **`dh listen` and the sender:** a machine classifies an outcome exactly
   as the dispatcher does, with `adapters/http`'s `HttpSender`. The lint
   rule that kept every adapter from the CLI now names the server adapters
   (`sqlite`, `d1`): a listener is a dispatcher, and `HttpSender` knows
   nothing of where it runs. Rejected: moving the sender into a package.
5. **Addresses beyond the machine:** `dh listen` sends only to loopback
   addresses unless told `--allow-host`.

## Evidence

### What the spike ran

Before anything was built, a spike stood beside the product: an object
declared the way `Environment` is, a Worker that hosted it, a second Worker
that reached it across scripts, and a listener in Effect on Bun. It ran as
`alchemy dev` on a stage of its own (Alchemy 2.0.0-beta.87, workerd
1.20261026.1), three times in full with the same results. It was removed
when slice 3 was built; it is in the branch's history as `spikes/relay/`.

| Claim                                                                            | Seen                                                                                                                                                                             |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An upgrade passed by one Worker to an object in another Worker works             | Open in 13 to 45 ms. Typed calls, `fetch`, `alarm` and `webSocket*` handlers on one object.                                                                                      |
| The bearer token reaches the Worker; a header the Worker sets reaches the object | Yes, with `BunSocket.layerWebSocketConstructor`. The Worker's header replaced the one the client sent.                                                                           |
| A refused upgrade tells the client why                                           | **No.** 401, 403 and no server are the same error; only Bun's message text differs. The object was not woken.                                                                    |
| `Welcome` can be sent from inside `fetch`                                        | First frame, 1 to 2 ms after open.                                                                                                                                               |
| Webhook, `Waiting`, `Take`, `Job`, request to the app, `Outcome`, `Settled`      | 8 to 14 ms end to end. A 500 and a refused connection settle as failed, with the right outcome.                                                                                  |
| A 5 MiB body fits in one frame                                                   | 6.67 MiB of JSON, intact, about 0.17 s after it was stored.                                                                                                                      |
| A backlog comes down oldest first                                                | Three made with nobody listening, sent in order.                                                                                                                                 |
| The object is evicted with a socket open, and everything comes back              | Evicted after 10 idle seconds (not at 9). Same client socket, open. A message woke it; memory was gone; tags and attachment were intact.                                         |
| `ping` is answered without waking the object                                     | 16 of 16 answered, none reached the handler, and the object was evicted while they went on. The last ping's time was readable after the wake.                                    |
| An alarm wakes a sleeping object, which finds the socket by tag                  | A 20 second alarm fired 20 ms late, woke it, and `Waiting` arrived.                                                                                                              |
| The machine reconnects after a close, a cut and a silence                        | Close 1000: back in 0.5 s. Close 4003: back in 5 ms. Cut: the object saw `webSocketClose` 1006. Silence: the heartbeat noticed (3 s at a 2 s setting); the object heard nothing. |
| It reconnects after `alchemy dev` is stopped and started                         | Backed off, back 0.6 s after the stack. Storage survived; a delivery pending before the stop was delivered after it.                                                             |
| A request in flight when the connection is cut is reported once                  | The 3 second request finished, its `Outcome` went on the new connection, one attempt recorded, the app called once.                                                              |
| A second machine takes over, and the first stops                                 | `Superseded`, close 4001, no reconnect. The second took the next delivery.                                                                                                       |
| The in-process test runtime accepts the upgrade                                  | `Welcome` in 19 to 38 ms under `@alchemy.run/test/Bun`.                                                                                                                          |

### What the spike changed in this design

- **A socket in `getWebSockets` may be dead or closing.** Presence and the
  nudge now use the newest open one (section 5).
- **Close 4004** was added, with what a machine does on reading it
  (section 1). Two processes sharing a `listener` identifier fight over
  the socket for ever.
- **The call before the upgrade** went from a precaution to a requirement:
  the client cannot read the status of a refusal.
- **`dh` must use `BunSocket.layerWebSocketConstructor`** to send a header.
- **The handlers are unchecked by the types** (section 6).
- **A code change under `alchemy dev` drops the socket** (section 7).

### Read, not run

| Claim                                                                                   | Where                                                                                            |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| A WebSocket message to an object may be up to 32 MiB                                    | Cloudflare, Durable Objects limits.                                                              |
| A row or BLOB in an object's SQLite may be up to 8 MB, so a 5 MiB body fits             | The same page.                                                                                   |
| A deploy leaves hibernating sockets connected; an object busy for five minutes is reset | Cloudflare, Durable Objects code updates; `repos/alchemy/.../compute/code-updates.mdx`.          |
| `makeCallback` and `scheduleEvent` use the object's native alarm                        | `repos/alchemy/.../compute/durable-objects.mdx`, `Workers/Workerd/DurableObjectAlarmStorage.ts`. |
| Alchemy's RPC transport owns the auto-response and resets calls in flight on a wake     | `repos/alchemy/packages/alchemy/src/Workers/Workerd/RpcWebSocket.ts`.                            |

### What the tests hold now

`test/integration/relay.test.ts` runs the real upgrade against the stack
booted in-process, and `e2e/journeys/local/listen.test.ts` and
`e2e/journeys/hosted/local-environment.e2e.ts` run `dh listen` as a
process with an app behind it. What the object decides on its sockets is
tested on the object in Bun, its sockets modelled as workerd's
hibernation API keeps them (`apps/environment/test/support/Sockets.ts`):
the listener's socket in `apps/environment/test/Listening.test.ts`,
deliveries over it in `Taking.test.ts`, watchers in `Watching.test.ts`.
Between them:

- `Welcome` first; presence with the machine, its principal and online;
  `ping` and `pong` from the runtime; a close with no code answered 1000,
  and nobody after a cut (the local runtime). A takeover (`Superseded`,
  4001); a quiet replace (4004); nobody after a clean close; a protocol
  not spoken (4002); a frame that is not one (1007); and the object's own
  refusals of a query that is not the relay's, a request with no
  principal and one that is not an upgrade (the object in Bun).
- The object evicted with the socket open: the socket still open and
  presence still right, and an `Outcome` that arrives after an eviction
  still recorded.
- A webhook for a machine: `Waiting`, `Take`, a `Job` with the right
  request, `Outcome`, `Settled`, and the attempt's start stamped by the
  environment. `Nothing`, a backlog oldest first, an `Outcome` repeated
  and one for an unknown delivery (the object in Bun), and a 5 MiB body in
  one frame (the local runtime).
- A destination the dispatcher sends to, on the same source, still
  delivered by it.
- With sign-in on: a session and the environment's own key let in, no
  credential and another environment's key refused before the object, and
  a principal header sent by the client replaced.
- The directory's record, with sign-in on: a listener let in is in the
  list of environments by the time its socket is open, with its name and a
  time; a watcher, and a listener refused with another environment's key,
  record nothing; a second machine replaces the first; closing clears
  nothing; and the control plane's answers never name it.
- Through `dh`: a webhook arriving at an app, one sent while `dh listen`
  was stopped arriving when it starts, an address off the machine refused
  and then sent with `--allow-host`; and `dh tail` showing a request
  arrive, each retry of a failing delivery and its outcome, and a delivery
  `dh listen` sends settle (`e2e/journeys/local/send-and-tail.test.ts`,
  `listen.test.ts`); nothing from before it started is the watcher's
  (`apps/environment/test/Watching.test.ts`) and `dh tail`'s rules
  (`apps/cli/test/TailRules.test.ts`).
- Watchers: `Watching` first; a webhook's rows in order with rising
  sequences, written by ingest and by the dispatcher's attempt; the rows of
  a listener's `Outcome`, with the listener undisturbed beside the watcher;
  `events=<sequence>` replaying what was missed and going on live;
  `missed` past the bound and from a sequence the log never reached, and
  exactly the bound replayed in full; a watcher surviving eviction and sent
  the next row; `ListenerChanged` to every watcher when a listener is let
  in, replaces its socket, is taken over from and closes, and not for a
  watcher's own close; a frame from one closed with 1007; the 33rd refused with
  4005 and the 32 kept; closed and cut watchers not stopping the rest (all
  of these on the object in Bun); a webhook's rows through ingest and the
  real dispatcher, and a watcher through the web Worker (the local
  runtime); and with sign-in on, a session cookie
  from the dashboard's origin let in, the same cookie from another origin
  or none refused 403 before the object, a bearer token let in without
  `Origin`, and another environment's key refused.

The use cases (`take`, the sweep's nudge and its two waits, giving up at
the hour, an attempt from the wrong sender) are tested on SQLite in
`adapters/sqlite/test`, and the rules on both ends (which socket is the
listener, a socket's age, what `dh listen` and `dh tail` do on each frame
and close, six in hand, which row `dh tail` prints and where it resumes)
are tables in `apps/environment/test` and `apps/cli/test`. `dh tail`'s
loop runs against a stand-in relay in `apps/cli/test/Tail.test.ts`: lines
in the order of the rows when reads finish out of order, a drop resumed
from the last row, a row sent twice, `missed`, 4005, and a read the API
does not answer or refuses.

### Untested

- **Everything on Cloudflare itself**: when a real object is evicted, the
  auto-response there, how long an idle socket is kept by the network in
  between, what a deploy does to an open socket, a frame of several
  megabytes. The local runtime is workerd, and agreed with the
  documentation wherever both spoke.
- **An hour passing on a real socket.** The rule that closes an aged
  socket is tested; no socket has been left open that long.
- **`webSocketError`.** Nothing made the runtime call it, in the spike or
  since. It only logs.
- **A `Take` from a socket that is not the listener.** The object closes a
  displaced socket at once, so only a race reaches that branch.
- **A watcher at its hour.** The rule is a table in
  `apps/environment/test/Watcher.test.ts`; no socket is left open an hour.
- **`publish` when the log cannot be read**, and the 503 a connecting
  watcher is then given: nothing in a test makes SQLite refuse a read.
- **Overlapping publishes.** Nothing in a test makes two overlap. A
  watcher is told to skip a sequence it has seen, in case they do.
- **An upgrade through a service binding on Cloudflare.** It passes in
  the local runtime; on Cloudflare it is **[read]** only.
- **The directory failing to record a machine.** Nothing in a test makes
  the control database refuse or stall the write, so the socket opening
  all the same, and the two-second bound, are read, not run.
- **The dashboard's socket on Cloudflare.** Its upgrade passes through
  the web Worker by service binding, which is **[read]** only there, as
  above. Locally, the journeys run it in Chrome, with sign-in on and off.
- **The dashboard's watcher at its hour, and its heartbeat against a real
  relay.** Both are tested against a stand-in socket with the test's clock
  (`apps/web/test/app/Watcher.test.ts`), as are 4005 and the closes that
  stop it; no real socket is held an hour, or filled to 32 by a browser.
- **`ListenerChanged` on Cloudflare,** and its send failing: tested on the
  object in Bun, on sockets modelled as workerd's
  (`apps/environment/test/Watching.test.ts`, on arrival, replacement,
  takeover and close, to every watcher), and in Chrome end to end; nothing
  in a test makes a send to a watcher fail.
- **A hidden tab.** The watcher holds what it owes while the tab is hidden
  or offline, from the query cache's own signals; that the browser host
  provides them to a Subscription is read, not run in a browser.

## Known gaps in this design

- **A delivery can be sent twice,** through a machine as through the
  dispatcher, and for the same reasons.
- **A `Job` lost on the way down costs 90 seconds,** the length of its
  claim.
- **An open socket outlives a revoked credential by up to an hour.**
- **Ctrl-C drops requests in flight.** `dh listen` does not wait for them:
  their claims lapse and they are offered again, 90 seconds later.
- **A deploy that adds `via` is briefly ahead of its objects.** A delivery
  read from an object still on old code has no `via`, and a Worker on new
  code fails to decode it until the object wakes on the new code.
- **A watcher away for more than 500 rows reads everything again.** It is
  told so (`missed`), and is not replayed the rows.
- **Rows reach a watcher when the call that wrote them ends,** not as each
  transaction commits. A long call (a replay of many deliveries) sends its
  rows together at its end.
- **A watcher may be sent a row twice** if two publishes overlap. Each
  carries its sequence, and a watcher skips one it has seen.
- **`dh tail` reads over the API only for rows from before.** A request's
  line and an attempt's come from their rows, except for a row written
  before `RequestReceived` carried the whole summary (read, body and all)
  or before `AttemptRecorded` said where the attempt went (the delivery
  read for that alone, the attempt still said as its row says it).
- **Presence can be up to 75 seconds stale** after a machine vanishes
  without closing.
- **The dashboard holds an environment's screens until its socket is
  up.** It asks for rows from now, so whatever was written between a read
  and the socket opening would be unsent: the screens wait for the stream
  to begin and read then, once. A socket slower than a second, or one
  that fails, is not waited for, and then each screen reads once more as
  it does come up. The list of environments, which finds the environment
  before there is a socket, is always read twice.
- **A busy environment is read once a second by every dashboard watching
  it,** each read a page of a list, however many rows arrived. A row says
  which request or delivery changed, but the screens read whole lists, to
  keep filters, pages and counts right, rather than patch rows. A
  request's own page is read only for a row that names that request.
- **The menu's linked machines are asked only while it is open,** so the
  first opening shows "last connected" for a moment before "online".
- **A machine that vanishes without closing is not announced.** Watchers
  are told of a listener's arrival and close at once (`ListenerChanged`),
  but a laptop that sleeps keeps its socket open on the server until the
  network gives up; the dashboard says offline only when it next reads
  presence, within half a minute of the 75 seconds running out.
- **Offline says nothing about when.** The directory remembers the
  machine's name and when it last connected, not when it left.
- **The directory's record can be missing or late.** It is written once
  per connection, so a write that failed or ran out of time stays missing
  until the machine next connects, within the hour a socket lives. A
  machine that reconnects quietly (the same `dh listen`) writes it again
  each time.
- **Only `prod` will show what Cloudflare does.** There is no staging
  stage, so everything marked **[read]** or **[untested]** is first seen
  there.
