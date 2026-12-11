/**
 * `Tail.run`, the loop that holds `dh tail`'s watcher socket, against a
 * relay stood in for by `Bun.serve`: rows in, lines out, in the order of
 * the rows however the reads finish; a request's row that carries its
 * summary printed with no read, and one that does not read; a drop and the resume from the last
 * row seen; a row sent twice; `missed`; a full environment; and a read
 * the API does not answer, or refuses.
 *
 * The sockets are real and the clock is the test's, as in `Listen.test.ts`:
 * `until` lets the sockets work, a little at a time, and moves the clock.
 */
import * as BunSocket from "@effect/platform-bun/BunSocket";
import { describe, expect } from "bun:test";
import { ServiceUnavailable, Unauthorized } from "@durablehooks/api/Api";
import * as Relay from "@durablehooks/api/Relay";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import {
  AttemptRecorded,
  DeliveryEvent,
  RequestReceived,
} from "@durablehooks/delivery/domain/DeliveryEvent";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { ReceivedRequestSummary } from "@durablehooks/delivery/domain/ReceivedRequest";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { it } from "@durablehooks/testing/it";
import type { ServerWebSocket } from "bun";
import {
  DateTime,
  type Duration,
  Effect,
  Exit,
  Fiber,
  Option,
  Schema,
} from "effect";
import { TestClock } from "effect/testing";
import * as Tail from "../src/Tail.ts";
import * as TailRules from "../src/TailRules.ts";

const encodeWatch = Schema.encodeSync(Relay.WatchFrame);
const encodeEvent = Schema.encodeSync(Schema.toCodecJson(DeliveryEvent));

const environmentId = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
const at = DateTime.makeUnsafe("2026-11-28T12:00:00Z");
const requestId = (n: number) =>
  RequestId.make(`req_01JDK3V8Q2Z5X7W9B4N6M0R1${String(n).padStart(2, "0")}`);
const deliveryId = (n: number) =>
  DeliveryId.make(`dlv_01JDK3V8Q2Z5X7W9B4N6M0R1${String(n).padStart(2, "0")}`);

const watching = (after: number, missed = false, heartbeatSeconds = 3600) =>
  encodeWatch(
    new Relay.Watching({
      heartbeatSeconds,
      reconnectWithinSeconds: 3600,
      after,
      missed,
    }),
  );

const row = (sequence: number, event: DeliveryEvent) =>
  encodeWatch(
    new Relay.Change({
      sequence,
      occurredAt: at,
      kind: event._tag,
      subjectId: "subject",
      payload: encodeEvent(event) as Schema.Json,
    }),
  );

/** Row `sequence`: request `n` received. */
const receivedRow = (sequence: number, n: number) =>
  row(
    sequence,
    new RequestReceived({
      requestId: requestId(n),
      environmentId,
      occurredAt: at,
      method: "POST",
      path: "/stripe",
      bodySize: 2,
    }),
  );

/**
 * Row `sequence`: request `n` received, carrying its whole summary, as a
 * server writes it now. Its path is the line the test expects printed.
 */
const receivedWholeRow = (sequence: number, n: number) =>
  row(
    sequence,
    new RequestReceived({
      requestId: requestId(n),
      environmentId,
      occurredAt: at,
      method: "POST",
      path: `whole-${n}`,
      bodySize: 2,
      query: "",
      source: "stripe",
      contentType: null,
    }),
  );

/**
 * Row `sequence`: delivery `n` delivered at its first attempt, as a row
 * written before it said where the attempt went: so it is read.
 */
const deliveredRow = (sequence: number, n: number) =>
  row(
    sequence,
    new AttemptRecorded({
      attemptId: AttemptId.make("att_01JDK3V8Q2Z5X7W9B4N6M0R101"),
      deliveryId: deliveryId(n),
      environmentId,
      occurredAt: at,
      number: 1,
      succeeded: true,
      responseStatus: 200,
      deliveryStatus: "delivered",
      nextAttemptAt: null,
    }),
  );

interface Connection {
  readonly socket: ServerWebSocket<unknown>;
  /** The query the watcher connected with. */
  readonly events: string | null;
}

/** The relay's stand-in, stopped when the test's scope closes. */
const relay = (onOpen: (connection: Connection, index: number) => void) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const connections: Array<Connection> = [];
      const server = Bun.serve<{ readonly events: string | null }>({
        port: 0,
        fetch(request, server) {
          const events = new URL(request.url).searchParams.get("events");
          return server.upgrade(request, { data: { events } })
            ? undefined
            : new Response("not a socket", { status: 400 });
        },
        websocket: {
          open(socket) {
            const connection = { socket, events: socket.data.events };
            connections.push(connection);
            onOpen(connection, connections.length - 1);
          },
          message(socket, message) {
            if (String(message) === Relay.ping) socket.send(Relay.pong);
          },
        },
      });
      return { server, connections, url: `http://localhost:${server.port}` };
    }),
    ({ server }) => Effect.promise(() => server.stop(true)),
  );

/** What a read stands in for: the line it would print, named by what it read. */
const named = (show: TailRules.Show): string =>
  show._tag === "Request" ? show.requestId : show.attempt.deliveryId;

/** Runs `Tail.run` in a fiber of its own, recording what it reports. */
const tailing = <E>(
  url: string,
  read: (show: TailRules.Show) => Effect.Effect<string, E>,
  waitingAtMost?: number,
) =>
  Effect.gen(function* () {
    const events: Array<Tail.Event> = [];
    const printed: Array<string> = [];
    const fiber = yield* Tail.run(
      {
        apiUrl: url,
        environmentId,
        token: Option.none(),
        ...(waitingAtMost === undefined ? {} : { waitingAtMost }),
        // The stand-in's lines are carried in a request summary's path, so
        // the loop is tested without building whole deliveries.
        read: (show) =>
          Effect.map(read(show), (line) =>
            Option.some<TailRules.TailEvent>({
              _tag: "Received",
              request: new ReceivedRequestSummary({
                id: requestId(0),
                environmentId,
                receivedAt: at,
                method: "POST",
                path: line,
                query: "",
                source: null,
                contentType: null,
                bodySize: 0,
              }),
            }),
          ),
        report: (event) =>
          Effect.sync(() => {
            events.push(event);
            if (event._tag === "Show" && event.event._tag === "Received") {
              printed.push(event.event.request.path);
            }
          }),
      },
      Effect.void,
    ).pipe(
      Effect.provide(BunSocket.layerWebSocketConstructor),
      Effect.forkChild,
    );
    return { events, printed, fiber };
  });

const until = (
  what: string,
  done: () => boolean,
  options: { readonly step?: Duration.Input; readonly tries?: number } = {},
): Effect.Effect<void, never, TestClock.TestClock> =>
  Effect.gen(function* () {
    for (let n = 0; n < (options.tries ?? 600); n++) {
      if (done()) return;
      yield* Effect.promise(() => Bun.sleep(2));
      yield* TestClock.adjust(options.step ?? "50 millis");
    }
    return yield* Effect.die(new Error(`Never happened: ${what}`));
  });

const realSleep = (millis: number) => Effect.promise(() => Bun.sleep(millis));

const tags = (events: ReadonlyArray<Tail.Event>) =>
  events.map((event) => event._tag);

describe("Tail.run", () => {
  it.effect(
    "prints in the order of the rows, though the reads finish out of order",
    () =>
      Effect.gen(function* () {
        const stand = yield* relay(({ socket }) => {
          socket.send(watching(10));
          socket.send(receivedRow(11, 1));
          socket.send(deliveredRow(12, 1));
          socket.send(receivedRow(13, 2));
        });
        // The first read is the slowest, the last the quickest.
        const delays: Record<string, number> = {
          [requestId(1)]: 60,
          [deliveryId(1)]: 30,
          [requestId(2)]: 0,
        };
        const finished: Array<string> = [];
        const { printed, fiber } = yield* tailing(stand.url, (show) =>
          realSleep(delays[named(show)] ?? 0).pipe(
            Effect.tap(() => Effect.sync(() => finished.push(named(show)))),
            Effect.as(named(show)),
          ),
        );
        yield* until("three lines", () => printed.length === 3, {
          step: "1 millis",
        });
        expect(finished).toEqual([requestId(2), deliveryId(1), requestId(1)]);
        expect(printed).toEqual([requestId(1), deliveryId(1), requestId(2)]);
        expect(stand.connections[0]?.events).toBe("now");
        yield* Fiber.interrupt(fiber);
      }),
  );

  it.effect(
    "a request's row that carries its summary prints with no read; an older one is read",
    () =>
      Effect.gen(function* () {
        const stand = yield* relay(({ socket }) => {
          socket.send(watching(10));
          socket.send(receivedRow(11, 1));
          socket.send(receivedWholeRow(12, 2));
          socket.send(deliveredRow(13, 1));
          socket.send(receivedWholeRow(14, 3));
        });
        const asked: Array<string> = [];
        const { printed, fiber } = yield* tailing(stand.url, (show) =>
          Effect.sync(() => asked.push(named(show))).pipe(
            // The older row's read is slow: the rows after it wait for it.
            Effect.andThen(realSleep(named(show) === requestId(1) ? 40 : 0)),
            Effect.as(named(show)),
          ),
        );
        yield* until("four lines", () => printed.length === 4, {
          step: "1 millis",
        });
        expect(asked).toEqual([requestId(1), deliveryId(1)]);
        expect(printed).toEqual([
          requestId(1),
          "whole-2",
          deliveryId(1),
          "whole-3",
        ]);
        yield* Fiber.interrupt(fiber);
      }),
  );

  it.effect(
    "a drop connects again after the last row seen, and skips a row sent twice",
    () =>
      Effect.gen(function* () {
        const stand = yield* relay(({ socket }, index) => {
          if (index === 0) {
            socket.send(watching(10));
            socket.send(receivedRow(11, 1));
            setTimeout(() => socket.terminate(), 20);
          } else {
            socket.send(watching(11));
            // Sent again by an overlapping publish, then the next.
            socket.send(receivedRow(11, 1));
            socket.send(receivedRow(12, 2));
          }
        });
        const { events, printed, fiber } = yield* tailing(stand.url, (show) =>
          Effect.succeed(named(show)),
        );
        yield* until("two lines", () => printed.length === 2);
        expect(stand.connections.map((each) => each.events)).toEqual([
          "now",
          "11",
        ]);
        expect(printed).toEqual([requestId(1), requestId(2)]);
        expect(tags(events)).toEqual([
          "Watching",
          "Show",
          "Lost",
          "Watching",
          "Show",
        ]);
        expect(events[3]).toEqual({ _tag: "Watching", again: true });
        yield* Fiber.interrupt(fiber);
      }),
  );

  it.effect(
    "with no room for another line, a row waits unadmitted, and the next connection asks for it again",
    () =>
      Effect.gen(function* () {
        const stand = yield* relay(({ socket }, index) => {
          if (index === 0) {
            // A heartbeat of a second: while a row waits for room the
            // socket is not read, so its `pong` goes unseen.
            socket.send(watching(10, false, 1));
            socket.send(receivedRow(11, 1));
            socket.send(receivedRow(12, 2));
            socket.send(receivedRow(13, 3));
            socket.send(receivedRow(14, 4));
          } else {
            socket.send(watching(12));
            socket.send(receivedRow(13, 3));
            socket.send(receivedRow(14, 4));
          }
        });
        // No read finishes until the test lets it.
        let open = false;
        const asked: Array<string> = [];
        const { events, printed, fiber } = yield* tailing(
          stand.url,
          (show) =>
            Effect.gen(function* () {
              asked.push(named(show));
              while (!open) yield* realSleep(2);
              return named(show);
            }),
          2,
        );
        // Two lines wait, which is all there is room for: the third row is
        // not read, and tail says it is behind, once.
        // Both waited for: tail says so as the third row arrives, which
        // can be before the two reads it forked have begun.
        yield* until(
          "it says it is behind, with two reads begun",
          () =>
            events.some((event) => event._tag === "Behind") &&
            asked.length >= 2,
        );
        expect(asked).toEqual([requestId(1), requestId(2)]);
        // The socket is given up as silent while the third row waits. It
        // was never admitted, so the next connection asks for the rows
        // after the second.
        yield* until(
          "a second connection",
          () => stand.connections.length === 2,
          { tries: 1200 },
        );
        expect(stand.connections.map((each) => each.events)).toEqual([
          "now",
          "12",
        ]);
        expect(asked).toEqual([requestId(1), requestId(2)]);
        // Said once, across the connection given up and the next: it is
        // said again only once tail has caught up to half its room. Counted
        // before the reads are let go, since as they finish it does catch
        // up, and the fourth row may then find it behind again, or not,
        // depending on which comes first.
        expect(tags(events).filter((tag) => tag === "Behind")).toHaveLength(1);
        open = true;
        yield* until("four lines", () => printed.length === 4);
        expect(printed).toEqual([
          requestId(1),
          requestId(2),
          requestId(3),
          requestId(4),
        ]);
        yield* Fiber.interrupt(fiber);
      }),
  );

  it.effect(
    "with no row yet, it connects again after the row Watching named",
    () =>
      Effect.gen(function* () {
        const stand = yield* relay(({ socket }, index) => {
          socket.send(watching(25));
          if (index === 0) socket.close(Relay.CloseCode.aged, "aged");
        });
        const { events, fiber } = yield* tailing(stand.url, (show) =>
          Effect.succeed(named(show)),
        );
        yield* until("watching twice", () => stand.connections.length === 2);
        expect(stand.connections.map((each) => each.events)).toEqual([
          "now",
          "25",
        ]);
        // 4003 connects again at once: nothing was lost.
        yield* until("watching again", () => events.length === 2);
        expect(tags(events)).toEqual(["Watching", "Watching"]);
        yield* Fiber.interrupt(fiber);
      }),
  );

  it.effect("missed is reported, and the stream carries on from there", () =>
    Effect.gen(function* () {
      const stand = yield* relay(({ socket }, index) => {
        if (index === 0) {
          socket.send(watching(10));
          socket.send(receivedRow(11, 1));
          socket.close(4003, "aged");
        } else {
          socket.send(watching(900, true));
          socket.send(receivedRow(901, 2));
        }
      });
      const { events, printed, fiber } = yield* tailing(stand.url, (show) =>
        Effect.succeed(named(show)),
      );
      yield* until("two lines", () => printed.length === 2);
      expect(tags(events)).toEqual([
        "Watching",
        "Show",
        "Watching",
        "Missed",
        "Show",
      ]);
      expect(printed).toEqual([requestId(1), requestId(2)]);
      yield* Fiber.interrupt(fiber);
    }),
  );

  it.effect(
    "a full environment (4005) stops it, after printing what it read",
    () =>
      Effect.gen(function* () {
        const stand = yield* relay(({ socket }) => {
          socket.send(watching(10));
          socket.send(receivedRow(11, 1));
          socket.close(Relay.CloseCode.full, "full");
        });
        const { printed, fiber } = yield* tailing(stand.url, (show) =>
          realSleep(30).pipe(Effect.as(named(show))),
        );
        yield* until("it stopped", () => fiber.pollUnsafe() !== undefined, {
          step: "1 millis",
        });
        expect(yield* Fiber.join(fiber)).toEqual({ _tag: "Full" });
        expect(printed).toEqual([requestId(1)]);
        expect(stand.connections).toHaveLength(1);
      }),
  );

  it.effect(
    "a read the API does not answer is asked again, then said not to be shown",
    () =>
      Effect.gen(function* () {
        const stand = yield* relay(({ socket }) => {
          socket.send(watching(10));
          socket.send(receivedRow(11, 1));
          socket.send(receivedRow(12, 2));
        });
        let asked = 0;
        const { events, printed, fiber } = yield* tailing(stand.url, (show) =>
          named(show) === requestId(1)
            ? Effect.suspend(() => {
                asked++;
                return Effect.fail(new ServiceUnavailable({ message: "busy" }));
              })
            : Effect.succeed(named(show)),
        );
        yield* until("the next line", () => printed.length === 1, {
          step: "500 millis",
        });
        expect(asked).toBe(Tail.readTries);
        expect(events).toContainEqual({
          _tag: "Unread",
          show: { _tag: "Request", requestId: requestId(1) },
        });
        expect(printed).toEqual([requestId(2)]);
        yield* Fiber.interrupt(fiber);
      }),
  );

  it.effect("a read refused stops it with the refusal", () =>
    Effect.gen(function* () {
      const stand = yield* relay(({ socket }) => {
        socket.send(watching(10));
        socket.send(receivedRow(11, 1));
      });
      const { fiber } = yield* tailing(stand.url, () =>
        Effect.fail(new Unauthorized({ message: "revoked" })),
      );
      yield* until("it stopped", () => fiber.pollUnsafe() !== undefined);
      const exit = yield* Fiber.await(fiber);
      expect(Exit.isFailure(exit)).toBe(true);
      expect(String(exit)).toContain("revoked");
    }),
  );
});
