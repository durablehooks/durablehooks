# Relay spike

The smallest code that answers, by running it, what
[`docs/relay.md`](../../docs/relay.md) could not settle on paper: whether a
hibernatable WebSocket to a Durable Object, declared the way this project
declares its objects and reached through a second Worker, behaves under
`alchemy dev` as the relay's design needs.

**This is a spike.** It is not part of the product, it is not a workspace
package, and nothing in `apps/`, `contexts/`, `adapters/` or `packages/`
imports it (nor it them; `bunfig.toml` has a zone for each direction). The
root `alchemy.run.ts` never references it, so a deploy cannot ship it.
Remove it, or replace it, when the relay is built.

## What is here

| File                 | What it is                                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------------------- |
| `Protocol.ts`        | The frames of `docs/relay.md` section 1 as Schemas, with small stand-ins for the product's types.       |
| `RelayObject.ts`     | The object's contract, declared like `Environment`: typed RPC, plus the runtime's handlers in the impl. |
| `RelayObjectLive.ts` | The object: raw SQL deliveries, `fetch` that upgrades, `webSocket*`, `alarm`, a `boots` counter.        |
| `RelayHost.ts`       | The Worker that hosts the object, like `EnvironmentHost`.                                               |
| `RelayEdge.ts`       | A second Worker, standing in for the API Worker and ingest, bound with `RelayObject.from(RelayHost)`.   |
| `alchemy.run.ts`     | The spike's own stack, `RelaySpike`.                                                                    |
| `Listener.ts`        | The client, in Effect on Bun, as `dh listen` would be.                                                  |
| `listen.ts`          | `Listener.ts` as a command, for running by hand.                                                        |
| `Harness.ts`         | What `run.ts` drives it with: the dev stack as a child process, a local app, a TCP proxy it can cut.    |
| `StageFiles.ts`      | Finds and removes what a `RelaySpike` stage leaves in `.alchemy/`.                                      |
| `ReloadMarker.ts`    | A value `run.ts` rewrites to make `alchemy dev` reload.                                                 |
| `run.ts`             | The whole proof, one scenario per question, with a report.                                              |
| `inprocess.ts`       | Question 13: the stack booted in-process with `@alchemy.run/test/Bun`. Run by `run.ts`.                 |

Spike shortcuts, not design: an attempt that is not a 2xx settles the
delivery as failed (the product retries); one `Take` and one job at a time
(the design says six); the object calls `setAlarm` itself (the product's
`Wakeup` owns the alarm); close 4004 is the spike's own code for "replaced
by the same listener reconnecting".

## Running it

```sh
bun spikes/relay/run.ts            # every scenario, about 4 minutes
bun spikes/relay/run.ts 6 7 9b     # some of them
```

It picks free ports and a stage `spike_relay_<random>`, and on any ending
stops the process tree it started and removes its stage's files. It exits
non-zero when a scenario FAILs. It is not part of `bun run verify`.

By hand, in three terminals (pick ports nobody holds):

```sh
RELAY_SPIKE_EDGE_PORT=4790 RELAY_SPIKE_HOST_PORT=4791 \
  bun alchemy dev spikes/relay/alchemy.run.ts --stage spike_relay_$USER

bun spikes/relay/listen.ts http://localhost:4790 demo 30

curl -X POST 'http://localhost:4790/in/demo?to=http://127.0.0.1:3000/hook' -d 'hello'
curl http://localhost:4790/stats/demo
curl http://localhost:4790/presence/demo
```

The upgrade route is `GET /relay/<name>?protocol=1&listener=lsn_...&machine=...`
with `Authorization: Bearer spike-token` (`Bearer forbidden` gets a 403).
Stop `alchemy dev` with Ctrl-C, then remove its files with
`bun -e 'import("./spikes/relay/StageFiles.ts").then((s) => console.log(s.remove("spike_relay_" + process.env.USER)))'`.

## What it showed

Under `alchemy dev` (Alchemy 2.0.0-beta.87, workerd 1.20261026.1, Bun 1.4.6),
two full runs, same results both times. Times are from one run.

| #   | Question                             | Result  | What was seen                                                                                                                                                                                                                                                                                                    |
| --- | ------------------------------------ | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Upgrade forwarded across Workers     | PASS    | `RelayObject.from(RelayHost).getByName(n).fetch(request)` returns the object's 101; open in ~20–45 ms. RPC methods, `fetch`, `alarm` and `webSocket*` coexist on one contract-declared object; the RPC interface must not declare `fetch`.                                                                       |
| 2   | Credentials on the upgrade           | PASS    | The bearer header from `Socket.makeWebSocket` on Bun reaches the edge. Refused: `SocketOpenError` kind `Unknown` in every case; only Bun's message text tells `...: 401`, `...: 403` and `Failed to connect` apart. A header the edge sets reaches the object, overriding the client's.                          |
| 3   | `Welcome` from inside `fetch`        | PASS    | Sent after `upgrade()`, before the 101 is returned; it is the first frame, ~1 ms after open.                                                                                                                                                                                                                     |
| 4   | The delivery loop                    | PASS    | 200, 500 and connection refused settle as delivered, failed (500), failed (Unreachable). A 5 MiB body (6.67 MiB base64 in one frame) arrives intact, ~175 ms after it was stored.                                                                                                                                |
| 5   | Backlog                              | PASS    | Three deliveries made with nobody listening are sent oldest first on connect.                                                                                                                                                                                                                                    |
| 6   | Hibernation with a socket open       | PASS    | Evicted after 10 s idle (stayed at 9 s). The client's socket is the same object, OPEN; a message wakes it; `boots` up; the in-memory value is gone; `getWebSockets("listener")`, tags and attachment are intact.                                                                                                 |
| 7   | Auto-response heartbeat              | PASS    | `pong` comes back; no `ping` reaches `webSocketMessage`; pings neither wake the object nor keep it in memory (evicted once in 25 s of 1.5 s pings). `getWebSocketAutoResponseTimestamp` survives eviction (1 ms off the last pong). With it off, pings reach the handler and keep the object awake.              |
| 8   | Alarm while asleep                   | PASS    | A 20 s alarm fires on time (+20 ms), wakes the evicted object (`boots` up), finds the socket by tag, and `Waiting` arrives.                                                                                                                                                                                      |
| 9a  | Object closes the socket             | PASS    | Close 1000: reconnect after the backoff (~0.5 s). Close 4003: reconnect at once (~3 ms). Same listener id.                                                                                                                                                                                                       |
| 9b  | Dead connection                      | PASS    | Severed: client sees 1006 at once, object sees `webSocketClose` 1006 `wasClean: false`, back in ~0.5 s. Blackholed: heartbeat notices in 3 s (2 s + 2 s settings), back in ~3.5 s; the object never hears of the dead socket, and after replacing it still lists it (readyState 2, CLOSING) and calls it online. |
| 9c  | `alchemy dev` stopped and started    | PASS    | The listener backs off (gaps 0.6, 1.2, 1.6 s) and reconnects ~0.7 s after the stack is back. Storage survives: `boots` continues and a delivery pending before the stop is delivered.                                                                                                                            |
| 10  | In flight across a drop              | PASS    | Cut 0 ms into a 3 s request: back in ~0.6 s, the request finishes, `Outcome` goes on the new connection, `Settled`; one attempt, the app called once.                                                                                                                                                            |
| 11  | Takeover                             | PASS    | The first listener gets `Superseded{machine}`, close 4001, stops, never reconnects; the second takes deliveries. The same id from a second socket replaces quietly (4004, no `Superseded`).                                                                                                                      |
| 12  | A code reload                        | FINDING | Rewriting a source file reloads in ~1.2 s and drops the socket with 1006 (no close frame); the listener reconnects and the object runs the new code.                                                                                                                                                             |
| 13  | WebSocket in `@alchemy.run/test/Bun` | PASS    | The stack deployed in-process accepts the same upgrade; `Welcome` in ~20–40 ms.                                                                                                                                                                                                                                  |

Not covered here, because only Cloudflare can show it: eviction timing and
auto-response behaviour in production, a deploy's effect on open sockets,
the 32 MiB message limit, and SQLite's row size limits on a real object.
