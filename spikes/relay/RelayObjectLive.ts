/**
 * What runs inside the spike's relay object: deliveries in the object's own
 * SQLite (raw SQL, no migrations), a hibernatable listener socket accepted in
 * `fetch`, the frames of `Protocol.ts` handled in `webSocketMessage`, and an
 * alarm handler that finds the socket by its tag.
 *
 * It keeps a `boots` counter in storage, raised each time the inner Effect
 * runs, so eviction can be seen from outside, and a `memory` value that is
 * deliberately not stored, to show that it is lost. Every close, error,
 * alarm and boot is written to an `events` table, so a scenario can read
 * what the object saw after the fact.
 *
 * Spike shortcuts, not design: an attempt that is not a 2xx settles the
 * delivery as failed (the product would retry it), and the object calls
 * `setAlarm` itself (the product's `Wakeup` adapter owns the alarm).
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Clock, Effect, Option, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  CloseCode,
  Connect,
  DeliveryId,
  DeliveryStatus,
  DispatchJob,
  DownFrame,
  type Down,
  Job,
  Nothing,
  Outcome,
  ping,
  pong,
  Settled,
  Superseded,
  UpFrame,
  Waiting,
  Welcome,
} from "./Protocol.ts";
import { codeVersion } from "./ReloadMarker.ts";
import {
  Incoming,
  ListenerAttachment,
  type Presence,
  PresenceWire,
  principalHeader,
  RelayObject,
  Stats,
  StatsWire,
} from "./RelayObject.ts";

/** The tag every listener socket carries. */
const listenerTag = "listener";
/** How long a `Take` holds a delivery, as `claimDelivery` does. */
const claimMillis = 90_000;
/** Heard from within this long counts as online (docs/relay.md section 5). */
const onlineMillis = 75_000;

const encodeDown = Schema.encodeSync(DownFrame);
const decodeUp = Schema.decodeUnknownOption(UpFrame);
const decodeIncoming = Schema.decodeUnknownSync(Incoming);
const decodeConnect = Schema.decodeUnknownOption(Connect);
const decodeAttachment = Schema.decodeUnknownOption(ListenerAttachment);
const decodeStatus = Schema.decodeUnknownSync(DeliveryStatus);
const encodePresence = Schema.encodeSync(PresenceWire);
const encodeStats = Schema.encodeSync(StatsWire);
const HeadersJson = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.String),
);
const encodeHeaders = Schema.encodeSync(HeadersJson);

const decodeJobRow = Schema.decodeUnknownSync(
  Schema.Struct({
    deliveryId: DeliveryId,
    url: Schema.String,
    method: Schema.String,
    headers: HeadersJson,
    body: Schema.instanceOf(ArrayBuffer),
  }),
);
const decodeDeliveryRows = Schema.decodeUnknownSync(Stats.fields.deliveries);
const decodeEventRows = Schema.decodeUnknownSync(Stats.fields.events);

/** workerd's global; the types this checkout loads do not declare it. */
type AutoResponsePair = Parameters<
  Cloudflare.DurableObjectState["Service"]["setWebSocketAutoResponse"]
>[0];
const makeAutoResponsePair = (request: string, response: string) =>
  new (
    globalThis as unknown as {
      readonly WebSocketRequestResponsePair: new (
        request: string,
        response: string,
      ) => AutoResponsePair;
    }
  ).WebSocketRequestResponsePair(request, response);

const schema = [
  `CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS deliveries (
     seq INTEGER PRIMARY KEY AUTOINCREMENT,
     id TEXT NOT NULL UNIQUE,
     url TEXT NOT NULL,
     method TEXT NOT NULL,
     headers TEXT NOT NULL,
     body BLOB NOT NULL,
     status TEXT NOT NULL,
     claimed_until INTEGER NOT NULL DEFAULT 0,
     attempts INTEGER NOT NULL DEFAULT 0,
     ignored_outcomes INTEGER NOT NULL DEFAULT 0,
     last_outcome TEXT
   )`,
  `CREATE TABLE IF NOT EXISTS events (
     seq INTEGER PRIMARY KEY AUTOINCREMENT,
     at INTEGER NOT NULL,
     boots INTEGER NOT NULL,
     kind TEXT NOT NULL,
     detail TEXT NOT NULL
   )`,
];

export default RelayObject.make(
  Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState;

    return Effect.gen(function* () {
      const sql = (query: string, ...bindings: ReadonlyArray<unknown>) =>
        state.storage.sql
          .exec<Record<string, Cloudflare.SqlStorageValue>>(query, ...bindings)
          .pipe(Effect.flatMap((cursor) => cursor.toArray()));

      for (const statement of schema) yield* sql(statement);

      const counter = (name: string) =>
        sql(`SELECT value FROM counters WHERE name = ?`, name).pipe(
          Effect.map((rows) => Number(rows[0]?.["value"] ?? 0)),
        );
      const setCounter = (name: string, value: number) =>
        sql(
          `INSERT INTO counters (name, value) VALUES (?, ?)
           ON CONFLICT (name) DO UPDATE SET value = excluded.value`,
          name,
          value,
        );

      // Runs once per start of the instance: the first call, and every wake
      // after an eviction.
      const boots = (yield* counter("boots")) + 1;
      yield* setCounter("boots", boots);
      const bootedAt = yield* Clock.currentTimeMillis;
      // Deliberately in memory: an eviction loses it.
      const memory = {
        marker: null as string | null,
        bootedAt,
        messagesSinceBoot: 0,
      };

      const log = (kind: string, detail: unknown) =>
        Effect.gen(function* () {
          const at = yield* Clock.currentTimeMillis;
          yield* sql(
            `INSERT INTO events (at, boots, kind, detail) VALUES (?, ?, ?, ?)`,
            at,
            boots,
            kind,
            JSON.stringify(detail),
          );
        });

      const autoResponsePair = makeAutoResponsePair(ping, pong);
      const applyAutoResponse = (enabled: boolean) =>
        state.setWebSocketAutoResponse(enabled ? autoResponsePair : undefined);
      // Stored as "off", so the default (no row) is on.
      const autoResponseOn = Effect.map(
        counter("autoResponseOff"),
        (off) => off === 0,
      );
      yield* applyAutoResponse(yield* autoResponseOn);

      const restored = yield* state.getWebSockets(listenerTag);
      yield* log("boot", {
        codeVersion,
        listenerSockets: restored.length,
        attachments: restored.map((socket) => socket.deserializeAttachment()),
        tags: yield* Effect.forEach(restored, (socket) =>
          state.getTags(socket.ws),
        ),
      });

      const send = (socket: Cloudflare.WebSocket, frame: Down) =>
        socket.send(encodeDown(frame));

      const nudge = (cause: string) =>
        Effect.gen(function* () {
          const sockets = yield* state.getWebSockets(listenerTag);
          for (const socket of sockets) {
            yield* send(socket, new Waiting({ cause, boots }));
          }
          return sockets.length;
        });

      const take = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const rows = yield* sql(
          `UPDATE deliveries SET claimed_until = ?
           WHERE seq = (
             SELECT seq FROM deliveries
             WHERE status = 'pending' AND claimed_until < ?
             ORDER BY seq LIMIT 1
           )
           RETURNING id AS deliveryId, url, method, headers, body`,
          now + claimMillis,
          now,
        );
        const row = rows[0];
        if (row === undefined) return Option.none<DispatchJob>();
        const job = decodeJobRow(row);
        return Option.some(
          new DispatchJob({
            ...job,
            body: new Uint8Array(job.body),
            timeoutSeconds: 10,
          }),
        );
      });

      const record = (outcome: Outcome) =>
        Effect.gen(function* () {
          const rows = yield* sql(
            `SELECT status FROM deliveries WHERE id = ?`,
            outcome.deliveryId,
          );
          const current = rows[0];
          if (current === undefined) return Option.none<Settled>();
          if (current["status"] !== "pending") {
            // Already settled: an outcome sent again after a drop.
            yield* sql(
              `UPDATE deliveries SET ignored_outcomes = ignored_outcomes + 1 WHERE id = ?`,
              outcome.deliveryId,
            );
            return Option.some(
              new Settled({
                deliveryId: outcome.deliveryId,
                status: decodeStatus(current["status"]),
              }),
            );
          }
          const result = outcome.outcome;
          const status =
            result._tag === "Responded" &&
            result.status >= 200 &&
            result.status < 300
              ? "delivered"
              : "failed";
          yield* sql(
            `UPDATE deliveries
             SET status = ?, attempts = attempts + 1, last_outcome = ?
             WHERE id = ?`,
            status,
            JSON.stringify(result),
            outcome.deliveryId,
          );
          return Option.some(
            new Settled({ deliveryId: outcome.deliveryId, status }),
          );
        });

      const readAttachment = (socket: Cloudflare.WebSocket) =>
        Option.getOrNull(decodeAttachment(socket.deserializeAttachment()));

      return {
        // ---------------------------------------------------------------
        // The runtime's handlers.

        fetch: Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const url = new URL(request.url, "http://relay");
          const connect = decodeConnect(
            Object.fromEntries(url.searchParams.entries()),
          );
          if (Option.isNone(connect)) {
            return HttpServerResponse.text("Bad connect query", {
              status: 400,
            });
          }
          if (request.headers["upgrade"]?.toLowerCase() !== "websocket") {
            return HttpServerResponse.text("Expected a WebSocket upgrade", {
              status: 426,
            });
          }
          const { listener, machine } = connect.value;
          const principal = request.headers[principalHeader] ?? "(none)";

          // One listener per environment. The same identifier is the same
          // listener reconnecting: its old socket is replaced quietly. A
          // different one takes over, and the older is told and closed.
          for (const old of yield* state.getWebSockets(listenerTag)) {
            const previous = readAttachment(old);
            if (previous?.listener === listener) {
              yield* log("replaced", { listener });
              yield* old.close(CloseCode.replaced, "replaced by a reconnect");
            } else {
              yield* log("superseded", {
                previous: previous?.listener ?? null,
                by: listener,
              });
              yield* send(old, new Superseded({ machine }));
              yield* old.close(CloseCode.superseded, "superseded");
            }
          }

          const [response, socket] = yield* Cloudflare.upgrade({
            tags: [listenerTag, `listener:${listener}`],
          });
          const connectedAt = yield* Clock.currentTimeMillis;
          yield* socket
            .setAttachment(ListenerAttachment, {
              listener,
              machine,
              principal,
              connectedAt,
            })
            .pipe(Effect.orDie);
          yield* log("connect", { listener, machine, principal });
          // Sent before the 101 is returned: the question is whether it
          // arrives.
          yield* send(
            socket,
            new Welcome({
              heartbeatSeconds: 30,
              reconnectWithinSeconds: 3600,
              boots,
            }),
          );
          return response;
        }),

        webSocketMessage: (
          socket: Cloudflare.WebSocket,
          message: string | ArrayBuffer,
        ) =>
          Effect.gen(function* () {
            memory.messagesSinceBoot++;
            if (message === ping) {
              // Only reached when the auto-response is off.
              yield* setCounter(
                "pingsInHandler",
                (yield* counter("pingsInHandler")) + 1,
              );
              yield* socket.send(pong);
              return;
            }
            const frame = decodeUp(message);
            if (Option.isNone(frame)) {
              yield* log("bad-frame", {
                text: typeof message === "string" ? message.slice(0, 200) : "",
              });
              return;
            }
            if (frame.value._tag === "Take") {
              const job = yield* take;
              yield* send(
                socket,
                Option.isSome(job)
                  ? new Job({ job: job.value })
                  : new Nothing({}),
              );
            } else {
              const settled = yield* record(frame.value);
              if (Option.isSome(settled)) yield* send(socket, settled.value);
            }
          }),

        webSocketClose: (
          socket: Cloudflare.WebSocket,
          code: number,
          reason: string,
          wasClean: boolean,
        ) =>
          Effect.gen(function* () {
            yield* log("close", {
              code,
              reason,
              wasClean,
              listener: readAttachment(socket)?.listener ?? null,
            });
            // Complete the closing handshake from this side, as Alchemy's
            // own fixture does. 1005 and 1006 are never sent, only
            // reported, so they are answered with 1000. Closing an already
            // closed socket throws.
            const answer = code === 1005 || code === 1006 ? 1000 : code;
            yield* Effect.try(() => socket.ws.close(answer, reason)).pipe(
              Effect.ignore,
            );
          }),

        webSocketError: (socket: Cloudflare.WebSocket, error: unknown) =>
          log("error", {
            error: String(error),
            listener: readAttachment(socket)?.listener ?? null,
          }),

        alarm: () =>
          Effect.gen(function* () {
            const sent = yield* nudge("alarm");
            yield* log("alarm", { socketsNudged: sent });
          }),

        // ---------------------------------------------------------------
        // Typed RPC, for the edge Worker.

        receive: (input: unknown) =>
          Effect.gen(function* () {
            const incoming = decodeIncoming(input);
            const sequence = (yield* counter("deliveries")) + 1;
            yield* setCounter("deliveries", sequence);
            const id = `dlv_${String(sequence).padStart(6, "0")}`;
            yield* sql(
              `INSERT INTO deliveries (id, url, method, headers, body, status)
               VALUES (?, ?, ?, ?, ?, 'pending')`,
              id,
              incoming.url,
              incoming.method,
              encodeHeaders({
                ...incoming.headers,
                "x-durablehooks-delivery-id": id,
              }),
              incoming.body,
            );
            yield* nudge("receive");
            return { deliveryId: id };
          }),

        presence: () =>
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            const listeners: Array<Presence["listeners"][number]> = [];
            for (const socket of yield* state.getWebSockets(listenerTag)) {
              const attachment = readAttachment(socket);
              const lastPing = yield* state.getWebSocketAutoResponseTimestamp(
                socket.ws,
              );
              const heardFrom = Math.max(
                attachment?.connectedAt ?? 0,
                lastPing?.getTime() ?? 0,
              );
              listeners.push({
                attachment,
                tags: yield* state.getTags(socket.ws),
                readyState: socket.ws.readyState,
                lastPing: lastPing?.getTime() ?? null,
                heardFrom,
                online: now - heardFrom < onlineMillis,
              });
            }
            return encodePresence({ boots, now, listeners });
          }),

        stats: () =>
          Effect.gen(function* () {
            const deliveries = yield* sql(
              `SELECT seq, id, status, attempts,
                      ignored_outcomes AS ignoredOutcomes,
                      last_outcome AS lastOutcome,
                      length(body) AS bodyBytes
               FROM deliveries ORDER BY seq`,
            );
            const events = yield* sql(
              `SELECT seq, at, boots, kind, detail FROM events ORDER BY seq`,
            );
            const stats: Stats = {
              boots,
              codeVersion,
              memory: { ...memory },
              autoResponse: yield* autoResponseOn,
              pingsInHandler: yield* counter("pingsInHandler"),
              alarm: yield* state.storage.getAlarm(),
              deliveries: decodeDeliveryRows(deliveries),
              events: decodeEventRows(events),
            };
            return encodeStats(stats);
          }),

        remember: (marker: string) =>
          Effect.sync(() => {
            memory.marker = marker;
            return boots;
          }),

        closeListeners: (code: number, reason: string) =>
          Effect.gen(function* () {
            const sockets = yield* state.getWebSockets(listenerTag);
            for (const socket of sockets) yield* socket.close(code, reason);
            yield* log("closed-by-object", { code, reason });
            return sockets.length;
          }),

        alarmIn: (millis: number) =>
          Effect.gen(function* () {
            const at = (yield* Clock.currentTimeMillis) + millis;
            yield* state.storage.setAlarm(at);
            return at;
          }),

        setAutoResponse: (enabled: boolean) =>
          Effect.gen(function* () {
            yield* setCounter("autoResponseOff", enabled ? 0 : 1);
            yield* applyAutoResponse(enabled);
            return enabled;
          }),
      };
    });
  }),
);
