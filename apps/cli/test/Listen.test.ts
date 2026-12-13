/**
 * `Listen.run`, the loop that holds `dh listen`'s socket, against a relay
 * stood in for by `Bun.serve`: what it does on each close, when the
 * heartbeat goes unanswered, when the check before a connection fails, and
 * what becomes of a request that finishes while no socket is up.
 *
 * The sockets are real and the clock is the test's, so a backoff of a
 * second or a heartbeat of ten costs no time: `until` lets the sockets
 * work, a little at a time, and moves the clock between.
 */
import * as BunSocket from "@effect/platform-bun/BunSocket";
import { describe, expect } from "bun:test";
import { ServiceUnavailable } from "@durablehooks/api/Api";
import { ListenerId } from "@durablehooks/delivery/domain/ListenerId";
import * as Relay from "@durablehooks/api/Relay";
import { ClaimId } from "@durablehooks/delivery/domain/ClaimId";
import { DispatchJob } from "@durablehooks/delivery/application/DispatchJob";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { it } from "@durablehooks/testing/it";
import type { ServerWebSocket } from "bun";
import {
  type Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Schema,
  type Scope,
} from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import * as Listen from "../src/Listen.ts";
import * as ListenRules from "../src/ListenRules.ts";

const encodeDown = Schema.encodeSync(Relay.DownFrame);
const decodeUp = Schema.decodeUnknownSync(Relay.UpFrame);

/** One socket the relay accepted, and every text it was sent on it. */
interface Connection {
  readonly socket: ServerWebSocket<unknown>;
  readonly received: Array<string>;
}

interface Script {
  /** Upgrades refused with a 503 before one is accepted. */
  refuse?: number;
  onOpen?: (connection: Connection, index: number) => void;
  /** A text the machine sent, other than `ping`. */
  onFrame?: (connection: Connection, frame: Relay.Up, index: number) => void;
  /** Whether to answer `ping` on this connection. Yes unless it says no. */
  answersPing?: (index: number) => boolean;
}

const welcome = (heartbeatSeconds = 3600) =>
  encodeDown(
    new Relay.Welcome({ heartbeatSeconds, reconnectWithinSeconds: 3600 }),
  );

/** The relay's stand-in, stopped when the test's scope closes. */
const relay = (script: Script) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const connections: Array<Connection> = [];
      let refused = 0;
      const server = Bun.serve<{ readonly index: number }>({
        port: 0,
        fetch(request, server) {
          if (refused < (script.refuse ?? 0)) {
            refused++;
            return new Response("unavailable", { status: 503 });
          }
          return server.upgrade(request, {
            data: { index: connections.length },
          })
            ? undefined
            : new Response("not a socket", { status: 400 });
        },
        websocket: {
          open(socket) {
            const connection = { socket, received: [] };
            connections.push(connection);
            if (script.onOpen !== undefined) {
              script.onOpen(connection, socket.data.index);
            } else {
              socket.send(welcome());
            }
          },
          message(socket, message) {
            const text = String(message);
            const connection = connections[socket.data.index];
            if (connection === undefined) return;
            connection.received.push(text);
            if (text === Relay.ping) {
              if (script.answersPing?.(socket.data.index) ?? true) {
                socket.send(Relay.pong);
              }
              return;
            }
            script.onFrame?.(connection, decodeUp(text), socket.data.index);
          },
        },
      });
      return { server, connections, url: `http://localhost:${server.port}` };
    }),
    ({ server }) => Effect.promise(() => server.stop(true)),
  );

const environmentId = "env_01M8F0TE5CYABT9AWXMDS4RYV2";
const listener = ListenerId.make("lsn_01M8F0TE5CYABT9AWXMDS4RYV2");

/**
 * Runs `Listen.run` against the relay in a fiber of its own, recording
 * what it reports. `check` is the call made before each connection.
 */
const listening = <E>(
  url: string,
  options: {
    readonly check?: Effect.Effect<void, E>;
    readonly http?: Layer.Layer<HttpClient.HttpClient>;
  } = {},
) =>
  Effect.gen(function* () {
    const events: Array<Listen.Event> = [];
    const fiber = yield* Listen.run(
      {
        apiUrl: url,
        environmentId,
        token: Option.none(),
        listener,
        machine: "test machine",
        allowHosts: [],
        report: (event) => Effect.sync(() => void events.push(event)),
      },
      options.check ?? Effect.void,
    ).pipe(
      Effect.provide(options.http ?? FetchHttpClient.layer),
      Effect.provide(BunSocket.layerWebSocketConstructor),
      Effect.forkChild,
    );
    return { events, fiber };
  });

/**
 * Lets the sockets work and moves the clock, `step` at a time, until
 * `done` holds; fails the test if it never does.
 */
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

/** Waits for real time alone, for I/O that needs no clock. */
const settle = (millis: number) => Effect.promise(() => Bun.sleep(millis));

const lost = (events: ReadonlyArray<Listen.Event>) =>
  events.flatMap((event) => (event._tag === "Lost" ? [event] : []));

const welcomes = (events: ReadonlyArray<Listen.Event>) =>
  events.flatMap((event) => (event._tag === "Welcomed" ? [event.again] : []));

const deliveryId = (n: number) =>
  DeliveryId.make(`dlv_01M8F0TE5CYABT9AWXMDS4RY${String(n).padStart(2, "0")}`);
const claimId = ClaimId.make("clm_01M8F0TE5CYABT9AWXMDS4RYV2");
const jobFor = (
  n: number,
  url = `http://localhost:9/hooks/${n}`,
  claim?: ClaimId,
) =>
  new Relay.Job({
    job: new DispatchJob({
      deliveryId: deliveryId(n),
      claimId: claim,
      requestId: RequestId.make("req_01M8F0TE5CYABT9AWXMDS4RYV2"),
      url,
      timeoutSeconds: 10,
      method: "POST",
      headers: {},
      body: new Uint8Array(),
    }),
  });

type TestScope = TestClock.TestClock | Scope.Scope;

describe("Listen.run", () => {
  it.effect(
    "a socket closed at its age (4003) connects again at once",
    (): Effect.Effect<void, never, TestScope> =>
      Effect.gen(function* () {
        const stand = yield* relay({
          onOpen: (connection, index) => {
            connection.socket.send(welcome());
            if (index === 0) connection.socket.close(4003, "aged");
          },
        });
        const { events, fiber } = yield* listening(stand.url);
        yield* until("welcomed twice", () => welcomes(events).length === 2);
        expect(welcomes(events)).toEqual([false, true]);
        expect(lost(events)).toEqual([]);
        yield* Fiber.interrupt(fiber);
      }),
  );

  it.effect(
    "4001 after Superseded stops, naming the machine that took over",
    () =>
      Effect.gen(function* () {
        const stand = yield* relay({
          onOpen: ({ socket }) => {
            socket.send(welcome());
            socket.send(encodeDown(new Relay.Superseded({ machine: "desk" })));
            socket.close(Relay.CloseCode.superseded, "superseded");
          },
        });
        const { fiber } = yield* listening(stand.url);
        yield* until("it stopped", () => stand.connections.length > 0);
        const stop = yield* Fiber.join(fiber).pipe(
          Effect.timeoutOrElse({
            duration: "10 seconds",
            orElse: () => Effect.die("it did not stop"),
          }),
          Effect.forkChild,
        );
        yield* until("it stopped", () => stop.pollUnsafe() !== undefined);
        expect(yield* Fiber.join(stop)).toEqual({
          _tag: "Superseded",
          machine: Option.some("desk"),
        });
        expect(stand.connections).toHaveLength(1);
      }),
  );

  it.effect(
    "a close for a frame it could not read (1007) stops, and is not retried",
    () =>
      Effect.gen(function* () {
        const stand = yield* relay({
          onOpen: ({ socket }) => {
            socket.send(welcome());
            socket.close(1007, "unreadable frame");
          },
        });
        const { fiber } = yield* listening(stand.url);
        yield* until("it stopped", () => fiber.pollUnsafe() !== undefined);
        const stop = yield* Fiber.join(fiber);
        expect(stop).toEqual({ _tag: "Unreadable", code: 1007 });
        expect(ListenRules.stopMessage(stop)).toContain("Update dh");
        expect(stand.connections).toHaveLength(1);
      }),
  );

  it.effect(
    "a cut is waited out on a growing backoff, which starts over once welcomed",
    () =>
      Effect.gen(function* () {
        const stand = yield* relay({
          refuse: 2,
          onOpen: (connection, index) => {
            connection.socket.send(welcome());
            if (index === 0) connection.socket.terminate();
          },
        });
        const { events, fiber } = yield* listening(stand.url);
        yield* until("welcomed twice", () => welcomes(events).length === 2);
        const waits = lost(events).map((event) => event.retryInMillis);
        expect(waits).toHaveLength(3);
        const [first = 0, second = 0, afterWelcome = 0] = waits;
        // Two refused upgrades: one second, then two, each within 20%.
        expect(first).toBeWithin(800, 1201);
        expect(second).toBeWithin(1600, 2401);
        // Welcomed, then cut: the count started over.
        expect(afterWelcome).toBeWithin(800, 1201);
        expect(lost(events)[2]?.ending).toMatchObject({
          _tag: "Closed",
          code: 1006,
        });
        yield* Fiber.interrupt(fiber);
      }),
  );

  it.effect(
    "no pong in time drops the connection as dead, and connects again",
    () =>
      Effect.gen(function* () {
        const stand = yield* relay({
          onOpen: ({ socket }) => socket.send(welcome(1)),
          answersPing: (index) => index > 0,
        });
        const { events, fiber } = yield* listening(stand.url);
        yield* until("welcomed twice", () => welcomes(events).length === 2, {
          step: "500 millis",
        });
        expect(stand.connections[0]?.received).toContain(Relay.ping);
        expect(lost(events)[0]?.ending).toEqual({ _tag: "Silent" });
        yield* Fiber.interrupt(fiber);
      }),
  );

  it.effect("a 503 on the check before connecting again is waited out", () =>
    Effect.gen(function* () {
      let checks = 0;
      const check = Effect.suspend(() => {
        checks++;
        return checks === 2
          ? Effect.fail(new ServiceUnavailable({ message: "busy" }))
          : Effect.void;
      });
      const stand = yield* relay({
        onOpen: (connection, index) => {
          connection.socket.send(welcome());
          if (index === 0) connection.socket.close(4003, "aged");
        },
      });
      const { events, fiber } = yield* listening(stand.url, { check });
      yield* until("welcomed twice", () => welcomes(events).length === 2);
      expect(checks).toBe(3);
      expect(lost(events).map((event) => event.ending)).toEqual([
        { _tag: "NotOpened", why: "the API did not answer" },
      ]);
      yield* Fiber.interrupt(fiber);
    }),
  );

  it.effect("a check refused before connecting again stops it", () =>
    Effect.gen(function* () {
      class Refused extends Schema.TaggedError<Refused>()("Forbidden", {
        message: Schema.String,
      }) {}
      let checks = 0;
      const check = Effect.suspend(() => {
        checks++;
        return checks === 2
          ? Effect.fail(new Refused({ message: "not yours" }))
          : Effect.void;
      });
      const stand = yield* relay({
        onOpen: ({ socket }) => {
          socket.send(welcome());
          socket.close(4003, "aged");
        },
      });
      const { fiber } = yield* listening(stand.url, { check });
      yield* until("it stopped", () => fiber.pollUnsafe() !== undefined);
      const exit = yield* Fiber.await(fiber);
      expect(Exit.isFailure(exit)).toBe(true);
      expect(String(exit)).toContain("not yours");
      expect(stand.connections).toHaveLength(1);
    }),
  );

  it.effect(
    "an outcome made while disconnected is sent first on the next connection",
    () =>
      Effect.gen(function* () {
        // The app: it holds its answer until the test lets it go.
        let release = () => {};
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        let asked = 0;
        const app = yield* Effect.acquireRelease(
          Effect.sync(() =>
            Bun.serve({
              port: 0,
              async fetch() {
                asked++;
                await held;
                return new Response("ok");
              },
            }),
          ),
          (server) => Effect.promise(() => server.stop(true)),
        );
        let jobs = 0;
        const stand = yield* relay({
          onFrame: (connection, frame, index) => {
            if (frame._tag === "Take") {
              connection.socket.send(
                encodeDown(
                  index === 0 && jobs++ === 0
                    ? jobFor(1, `http://localhost:${app.port}/hook`, claimId)
                    : new Relay.Nothing({}),
                ),
              );
            }
            if (frame._tag === "Outcome") {
              connection.socket.send(
                encodeDown(
                  new Relay.Settled({
                    deliveryId: frame.deliveryId,
                    claimId: frame.claimId,
                    status: "delivered",
                  }),
                ),
              );
            }
          },
        });
        const { events, fiber } = yield* listening(stand.url);
        yield* until("the app was asked", () => asked === 1, {
          step: "1 millis",
        });
        stand.connections[0]?.socket.terminate();
        yield* until("the connection was lost", () => lost(events).length > 0, {
          step: "1 millis",
        });
        // The request finishes with no socket up.
        release();
        yield* settle(50);
        yield* until("welcomed again", () => welcomes(events).length === 2);
        yield* until(
          "settled",
          () => events.some((event) => event._tag === "Settled"),
          { step: "1 millis" },
        );

        expect(
          stand.connections[0]?.received.some((text) =>
            text.includes('"Outcome"'),
          ),
        ).toBe(false);
        const [first] = stand.connections[1]?.received ?? [];
        expect(decodeUp(first)).toMatchObject({
          _tag: "Outcome",
          deliveryId: deliveryId(1),
          claimId,
          outcome: { _tag: "Responded", status: 200 },
        });
        yield* Fiber.interrupt(fiber);
      }),
  );

  it.effect(
    "a defect while sending is an Unreachable outcome, and gives its place back",
    () =>
      Effect.gen(function* () {
        let jobs = 0;
        const outcomes: Array<Relay.Outcome> = [];
        const stand = yield* relay({
          onFrame: ({ socket }, frame) => {
            if (frame._tag === "Take") {
              jobs++;
              socket.send(
                encodeDown(jobs <= 8 ? jobFor(jobs) : new Relay.Nothing({})),
              );
            }
            if (frame._tag === "Outcome") {
              outcomes.push(frame);
              socket.send(
                encodeDown(
                  new Relay.Settled({
                    deliveryId: frame.deliveryId,
                    claimId: frame.claimId,
                    status: "failed",
                  }),
                ),
              );
            }
          },
        });
        const broken = Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make(() => Effect.die(new Error("the sender broke"))),
        );
        const { fiber } = yield* listening(stand.url, { http: broken });
        // More than six: each broken request gave its place back.
        yield* until("eight outcomes", () => outcomes.length === 8, {
          step: "1 millis",
        });
        for (const { outcome } of outcomes) {
          expect(outcome).toMatchObject({
            _tag: "Unreachable",
            reason:
              "dh could not make the request. Check the destination and request headers.",
          });
        }
        yield* Fiber.interrupt(fiber);
      }),
  );

  it.effect(
    "an outcome's reason omits the destination's credentials, query or fragment",
    () =>
      Effect.gen(function* () {
        // Nothing listens on port 9, so the request breaks as a transport
        // error, whose message names the whole URL; and a sender that dies
        // with the URL in its message.
        const secretUrl = (path: string) =>
          `http://user:pw@localhost:9/${path}?sample=left)synthetic_131'quoted#frag`;
        let jobs = 0;
        const outcomes: Array<Relay.Outcome> = [];
        const reported: Array<Listen.Event> = [];
        const stand = yield* relay({
          onFrame: ({ socket }, frame) => {
            if (frame._tag === "Take") {
              jobs++;
              socket.send(
                encodeDown(
                  jobs === 1
                    ? jobFor(1, secretUrl("hook"))
                    : new Relay.Nothing({}),
                ),
              );
            }
            if (frame._tag === "Outcome") {
              outcomes.push(frame);
              socket.send(
                encodeDown(
                  new Relay.Settled({
                    deliveryId: frame.deliveryId,
                    claimId: frame.claimId,
                    status: "failed",
                  }),
                ),
              );
            }
          },
        });
        const { events, fiber } = yield* listening(stand.url);
        yield* until("an outcome", () => outcomes.length === 1, {
          step: "1 millis",
        });
        yield* until(
          "settled",
          () => events.some((event) => event._tag === "Settled"),
          { step: "1 millis" },
        );
        reported.push(...events);
        yield* Fiber.interrupt(fiber);

        const dying = Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.die(new Error(`could not POST ${request.url}?token=t0k`)),
          ),
        );
        jobs = 0;
        const again = yield* listening(stand.url, { http: dying });
        yield* until("a second outcome", () => outcomes.length === 2, {
          step: "1 millis",
        });
        yield* Fiber.interrupt(again.fiber);

        const [transport, defect] = outcomes;
        expect(transport?.outcome).toMatchObject({ _tag: "Unreachable" });
        const reason = (outcome: Relay.Outcome | undefined) =>
          outcome?.outcome._tag === "Unreachable" ? outcome.outcome.reason : "";
        // Still says what failed and where.
        expect(reason(transport)).not.toBe("");
        expect(reason(defect)).toContain("dh could not make the request");
        expect(reason(defect)).not.toContain("localhost");
        for (const said of [reason(transport), reason(defect)])
          for (const secret of ["synthetic_131", "user:pw", "frag", "t0k"])
            expect(said).not.toContain(secret);
        // What the command prints is the same outcome: the reported one.
        const settled = reported.find((event) => event._tag === "Settled");
        expect(
          settled?._tag === "Settled" ? settled.report.outcome : undefined,
        ).toEqual(transport);
      }),
  );
});
