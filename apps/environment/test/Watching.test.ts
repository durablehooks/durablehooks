/**
 * Watchers (docs/relay.md, section 1, "Watchers"), as the object keeps
 * them: welcomed with `Watching` after the newest row, never a listener;
 * the rows of the change log sent as they are written, those missed since
 * a sequence first, and past the replay bound told they missed them; a
 * watcher sends nothing but `ping` (1007); at most `watcherLimit` (4005);
 * one closed or cut stops nobody else; a listener beside a watcher, each
 * kept to its own; the signing secret a hand-out makes sent while the
 * attempt is under way; and `ListenerChanged`, told to every watcher when
 * a listener is let in, replaced, taken over from, or closes.
 *
 * On the harness (`support/ObjectHarness.ts`), each watcher a client of
 * its own. A watcher through the web origin, a webhook's rows through
 * ingest and the real dispatcher, and a watcher after the object was
 * evicted, are the integration layer's (`test/integration/relay.test.ts`).
 */
import { expect } from "bun:test";
import {
  type Change,
  CloseCode,
  eventOf,
  Outcome,
  ping,
  pong,
  replayLimit,
  Take,
  UpFrame,
  watcherLimit,
  type WatchDown,
  type Watching,
} from "@durablehooks/api/Relay";
import { Responded } from "@durablehooks/delivery/domain/Attempt";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { it } from "@durablehooks/testing/it";
import { TestClock } from "effect/testing";
import { Effect, Fiber, Latch, Option, Schema } from "effect";
import * as Destinations from "./support/Destinations.ts";
import * as ObjectHarness from "./support/ObjectHarness.ts";
import { routingTo, urlOf } from "./support/Routes.ts";
import type * as Sockets from "./support/Sockets.ts";

const encodeUp = Schema.encodeSync(UpFrame);

/** Where the machine's app is, as routing names it. */
const machineApp = "http://localhost:3000/webhooks/stripe";

/** The first frame on a watcher's socket, which must be `Watching`. */
const welcomed = (socket: Sockets.Client) =>
  Effect.gen(function* () {
    const first: WatchDown = yield* socket.nextWatch;
    expect(first._tag).toBe("Watching");
    return first as Watching;
  });

/** The next `count` frames on a watcher's socket, each a `Change`. */
const changes = (socket: Sockets.Client, count: number) =>
  Effect.gen(function* () {
    const found: Array<Change> = [];
    while (found.length < count) {
      const frame: WatchDown = yield* socket.nextWatch;
      expect(frame._tag).toBe("Change");
      found.push(frame as Change);
    }
    return found;
  });

/** `Change` frames up to and including the first of `kind`. */
const changesUntil = (socket: Sockets.Client, kind: string) =>
  Effect.gen(function* () {
    const found: Array<Change> = [];
    for (;;) {
      const frame: WatchDown = yield* socket.nextWatch;
      expect(frame._tag).toBe("Change");
      found.push(frame as Change);
      if ((frame as Change).kind === kind) return found;
    }
  });

const kinds = (found: ReadonlyArray<Change>) =>
  found.map((change) => change.kind);
const sequences = (found: ReadonlyArray<Change>) =>
  found.map((change) => change.sequence);
/** `from` up to `to`, both included. */
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index);

/**
 * An environment whose source `stripe` goes `via: "listen"` to the
 * machine's app, as `app`, and, if asked, to the dispatcher's destination
 * `audit` too. The routing is row 1.
 */
const routed = (
  options: {
    readonly alsoDispatched?: boolean;
    /** How `audit` answers; 200 unless said. */
    readonly audit?: Destinations.Reply;
  } = {},
) =>
  Effect.gen(function* () {
    const h = yield* ObjectHarness.make();
    yield* h.client.applyRouting(
      routingTo({
        app: { url: machineApp, via: "listen" },
        ...(options.alsoDispatched ? { audit: urlOf("audit") } : {}),
      }),
    );
    h.destinations.answer(urlOf("audit"), options.audit ?? Destinations.ok);
    return h;
  });

/** Who is listening, as presence says. */
const listening = (h: ObjectHarness.ObjectHarness) =>
  Effect.map(h.client.presence(), (presence) => presence.listening);

it.effect(
  "a watcher is welcomed with Watching, after the newest row, and is not a listener",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();

      const socket = yield* h.relay.watch();
      const first = yield* welcomed(socket);

      expect(first).toMatchObject({
        heartbeatSeconds: 30,
        reconnectWithinSeconds: 3600,
        after: 0,
        missed: false,
      });
      expect(yield* listening(h)).toBeNull();
      // `ping` as the runtime answers it, and as bytes, as the handler does.
      yield* socket.send(ping);
      expect(yield* socket.nextText).toBe(pong);
      yield* socket.send(new TextEncoder().encode(ping));
      expect(yield* socket.nextText).toBe(pong);
      expect(socket.isOpen()).toBe(true);
    }),
);

it.effect(
  "events=<sequence> replays the rows written since, then goes on live",
  () =>
    Effect.gen(function* () {
      const h = yield* routed();
      const first = yield* h.receive("/stripe");

      // Away since the routing, row 1: the webhook's two rows are owed.
      const socket = yield* h.relay.watch(1);
      expect(yield* welcomed(socket)).toMatchObject({
        after: 1,
        missed: false,
      });
      const missed = yield* changes(socket, 2);
      const second = yield* h.receive("/stripe");
      const live = yield* changes(socket, 2);
      // A watcher from `now` starts after all of them.
      const late = yield* h.relay.watch("now");

      expect(kinds(missed)).toEqual(["RequestReceived", "DeliveryCreated"]);
      expect(sequences(missed)).toEqual([2, 3]);
      expect(missed[0]!.subjectId).toBe(first.request.id);
      expect(sequences(live)).toEqual([4, 5]);
      expect(live[0]!.subjectId).toBe(second.request.id);
      expect(yield* welcomed(late)).toMatchObject({ after: 5, missed: false });
      expect(socket.pending()).toEqual([]);
    }),
);

it.effect(
  "past the replay bound a watcher is told it missed rows, and where the stream resumes; a live one is sent every row",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      // Each webhook makes a row for itself and one for each of its five
      // deliveries, which no machine takes.
      const names = ["a", "b", "c", "d", "e"];
      yield* h.client.applyRouting(
        routingTo(
          Object.fromEntries(
            names.map((name) => [name, { url: machineApp, via: "listen" }]),
          ),
        ),
      );
      const live = yield* h.relay.watch();
      expect((yield* welcomed(live)).after).toBe(1);

      const webhooks = Math.ceil((replayLimit + 1) / 6);
      for (const _ of range(1, webhooks)) {
        yield* h.receive("/stripe");
      }
      const latest = 1 + webhooks * 6;
      // A live watcher is sent every one, in order.
      const all = yield* changes(live, latest - 1);
      expect(sequences(all)).toEqual(range(2, latest));

      const behind = yield* h.relay.watch(0);
      const ahead = yield* h.relay.watch(latest + 1000);
      const atTheBound = yield* h.relay.watch(latest - replayLimit);

      expect(yield* welcomed(behind)).toMatchObject({
        after: latest,
        missed: true,
      });
      expect(yield* welcomed(ahead)).toMatchObject({
        after: latest,
        missed: true,
      });
      expect(yield* welcomed(atTheBound)).toMatchObject({
        after: latest - replayLimit,
        missed: false,
      });
      expect(sequences(yield* changes(atTheBound, replayLimit))).toEqual(
        range(latest - replayLimit + 1, latest),
      );
      // The stream resumes where `Watching` said: the next row is the next
      // one written.
      yield* h.client.applyRouting(RoutingDefinition.empty);
      const [next] = yield* changes(behind, 1);
      expect(next).toMatchObject({
        sequence: latest + 1,
        kind: "RoutingApplied",
      });
    }),
);

it.effect(
  "a watcher sends nothing but ping: any frame closes it with 1007",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const socket = yield* h.relay.watch();
      yield* welcomed(socket);

      yield* socket.send(JSON.stringify({ _tag: "Take" }));

      expect(socket.closed()).toEqual({
        code: CloseCode.unreadable,
        reason: "A watcher sends nothing but ping in relay protocol 1.",
      });
    }),
);

it.effect(
  `an environment holds ${watcherLimit} watchers; one more is opened only to be closed with 4005`,
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const watching = yield* Effect.forEach(range(1, watcherLimit), () =>
        Effect.tap(h.relay.watch(), welcomed),
      );

      const refused = yield* h.relay.watch();
      yield* h.receive("/stripe");

      expect(refused.closed()?.code).toBe(CloseCode.full);
      expect(refused.closed()?.reason).toContain(`${watcherLimit} watchers`);
      expect(refused.pending()).toEqual([]);
      // Those already there are left alone, every one.
      for (const socket of watching) {
        expect((yield* changes(socket, 1))[0]!.kind).toBe("RequestReceived");
      }
    }),
);

it.effect(
  "a watcher that closed, or was cut, does not stop the rest being sent rows",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const [closing, cut, staying] = yield* Effect.forEach([1, 2, 3], () =>
        Effect.tap(h.relay.watch(), welcomed),
      );

      // The object completes the closing handshake (`webSocketClose`).
      expect((yield* closing!.close(1000)).code).toBe(1000);
      yield* cut!.cut;
      const received = yield* h.receive("/stripe");

      expect(yield* changes(staying!, 1)).toMatchObject([
        {
          sequence: 1,
          kind: "RequestReceived",
          subjectId: received.request.id,
        },
      ]);
      expect(closing!.pending()).toEqual([]);
      expect(cut!.pending()).toEqual([]);
      // And the object is none the worse: the next watcher is welcomed.
      const next = yield* h.relay.watch(0);
      expect(yield* welcomed(next)).toMatchObject({ after: 0, missed: false });
      expect(sequences(yield* changes(next, 1))).toEqual([1]);
    }),
);

it.effect(
  "a listener and a watcher on one environment: each keeps to its own, and the watcher sees the machine's attempt",
  () =>
    Effect.gen(function* () {
      const h = yield* routed();
      const listener = yield* h.relay.listen({ machine: "desk" });
      expect((yield* listener.nextFrame)._tag).toBe("Welcome");
      const watcher = yield* h.relay.watch();
      yield* welcomed(watcher);
      // A watcher arriving takes nothing from the listener.
      expect(yield* listening(h)).toMatchObject({
        machine: "desk",
        online: true,
      });

      const received = yield* h.receive("/stripe");
      const deliveryId = received.deliveries[0]!;
      expect((yield* listener.nextFrame)._tag).toBe("Waiting");
      yield* listener.send(encodeUp(new Take({})));
      const job = yield* listener.nextFrame;
      // The machine's first `Take` made the destination's signing secret,
      // and the watcher is sent it before the machine has reported anything.
      const taken = yield* changesUntil(watcher, "SecretSet");
      expect(watcher.pending()).toEqual([]);
      yield* listener.send(
        encodeUp(
          new Outcome({
            deliveryId,
            durationMillis: 42,
            outcome: new Responded({
              status: 200,
              contentType: "text/plain",
              bodyExcerpt: new TextEncoder().encode("ok"),
            }),
          }),
        ),
      );
      expect(yield* listener.nextFrame).toMatchObject({
        _tag: "Settled",
        deliveryId,
        status: "delivered",
      });
      const found = [
        ...taken,
        ...(yield* changesUntil(watcher, "AttemptRecorded")),
      ];

      expect(job).toMatchObject({ _tag: "Job", job: { deliveryId } });
      expect(kinds(found)).toEqual([
        "RequestReceived",
        "DeliveryCreated",
        "SecretSet",
        "AttemptRecorded",
      ]);
      expect(Option.getOrThrow(eventOf(found[3]!))).toMatchObject({
        deliveryId,
        deliveryStatus: "delivered",
      });
      // The listener was never sent a watcher's frame, nor the watcher a
      // listener's.
      expect(listener.pending()).toEqual([]);
      expect(watcher.pending()).toEqual([]);
      expect(yield* listening(h)).toMatchObject({
        machine: "desk",
        online: true,
      });
    }),
);

it.effect(
  "the dispatcher's first hand-out makes the destination's signing secret, and a watcher is sent it while the attempt is under way",
  () =>
    Effect.gen(function* () {
      const release = yield* Latch.make(false);
      const h = yield* routed({
        alsoDispatched: true,
        audit: Destinations.held(release, Destinations.ok),
      });
      const watcher = yield* h.relay.watch();
      yield* welcomed(watcher);

      const received = yield* h.receive("/stripe");
      const forDispatcher = received.deliveries[1]!;
      // The dispatcher has the delivery at the destination, which holds it.
      yield* h.drain;
      expect(h.destinations.arrivalsOf(forDispatcher)).toHaveLength(1);
      // `claimDelivery` is published: the row comes before any attempt.
      const found = yield* changesUntil(watcher, "SecretSet");
      expect(kinds(found)).toEqual([
        "RequestReceived",
        "DeliveryCreated",
        "DeliveryCreated",
        "SecretSet",
      ]);
      expect(found.at(-1)?.subjectId).toBe("destination/audit");
      expect(watcher.pending()).toEqual([]);

      yield* release.open;
      expect((yield* h.settled(forDispatcher)).delivery.status).toBe(
        "delivered",
      );
      expect(kinds(yield* changesUntil(watcher, "AttemptRecorded"))).toEqual([
        "AttemptRecorded",
      ]);
    }),
);

/**
 * The next `count` frames a watcher is sent, each of which must be
 * `ListenerChanged`. A step that lets a listener in announces it once;
 * one that also retires a socket (replaced, taken over) announces that
 * socket's close too, once its machine answers the close: two.
 */
const listenerChanges = (socket: Sockets.Client, count: number) =>
  Effect.gen(function* () {
    for (let n = 0; n < count; n++) {
      expect((yield* socket.nextWatch)._tag).toBe("ListenerChanged");
    }
    expect(socket.pending()).toEqual([]);
  });

it.effect(
  "every watcher is told when who is listening changes: let in, replaced, taken over, closed",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const [one, two] = yield* Effect.forEach([1, 2], () =>
        Effect.tap(h.relay.watch(), welcomed),
      );
      const desk = yield* h.relay.newListener;
      const laptop = yield* h.relay.newListener;

      // A machine is let in: `fetch`.
      const first = yield* h.relay.listen({ listener: desk, machine: "desk" });
      yield* first.nextFrame;
      yield* listenerChanges(one!, 1);
      yield* listenerChanges(two!, 1);
      expect(yield* listening(h)).toMatchObject({
        machine: "desk",
        online: true,
      });

      // The same `dh listen` replaces its socket: let in, and the old one's
      // close.
      const again = yield* h.relay.listen({ listener: desk, machine: "desk" });
      yield* again.nextFrame;
      expect(first.closed()?.code).toBe(CloseCode.replaced);
      yield* listenerChanges(one!, 2);
      yield* listenerChanges(two!, 2);

      // Another machine takes over: let in, and the one it took over from
      // closes.
      const other = yield* h.relay.listen({
        listener: laptop,
        machine: "laptop",
      });
      yield* other.nextFrame;
      expect(again.closed()?.code).toBe(CloseCode.superseded);
      yield* listenerChanges(one!, 2);
      yield* listenerChanges(two!, 2);
      expect(yield* listening(h)).toMatchObject({ machine: "laptop" });

      // It closes: `webSocketClose`, and nobody is listening.
      yield* other.close(1000);
      yield* listenerChanges(one!, 1);
      yield* listenerChanges(two!, 1);
      expect(yield* listening(h)).toBeNull();

      // A watcher's own close is no change of listener.
      yield* two!.close(1000);
      expect(one!.pending()).toEqual([]);
      // And the stream of rows goes on as before.
      const received = yield* h.receive("/stripe");
      expect(yield* changes(one!, 1)).toMatchObject([
        { kind: "RequestReceived", subjectId: received.request.id },
      ]);
      expect(one!.pending()).toEqual([]);
    }),
);

it.effect(
  "a watcher's query that is not the relay's is refused with 400 by the object",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();

      const refused = yield* h.relay.connect({
        protocol: "1",
        events: "later",
      });

      expect(refused).toEqual({
        status: 400,
        body: "The relay's query is not valid.",
        client: null,
      });
    }),
);

for (const mode of ["revoked", "unavailable"] as const) {
  it.effect(
    `a watcher upgrade exposes no cursor when the directory is ${mode}`,
    () =>
      Effect.gen(function* () {
        const h = yield* ObjectHarness.make({
          directoryAccess: () =>
            mode === "revoked"
              ? Effect.succeed(false)
              : Effect.fail(
                  new PersistenceError({
                    operation: "directory",
                    cause: "offline",
                  }),
                ),
        });
        yield* h.client.applyRouting(routingTo({ audit: urlOf("audit") }));
        const response = yield* h.relay.connect({ protocol: "1", events: "0" });
        expect(response.status).toBe(mode === "revoked" ? 404 : 503);
        expect(response.client).toBeNull();
      }),
  );

  it.effect(
    `a directory that is ${mode} closes watchers and listeners before sending data`,
    () =>
      Effect.gen(function* () {
        let allowed = true;
        const h = yield* ObjectHarness.make({
          directoryAccess: () =>
            allowed || mode === "revoked"
              ? Effect.succeed(allowed)
              : Effect.fail(
                  new PersistenceError({
                    operation: "directory",
                    cause: "offline",
                  }),
                ),
        });
        yield* h.receive("/stripe");
        const listener = yield* h.relay.listen();
        yield* listener.nextFrame;
        const watcher = yield* h.relay.watch();
        yield* welcomed(watcher);
        allowed = false;
        yield* h.client.applyRouting(routingTo({ audit: urlOf("audit") }));
        expect(watcher.pending()).toEqual([]);
        expect(watcher.closed()?.code).toBe(1001);
        yield* listener.send(encodeUp(new Take({})));
        expect(listener.closed()?.code).toBe(1001);
        expect(listener.pending()).toEqual([]);
      }),
  );
}

it.effect(
  "a positive directory reply cannot revive a listener after purge",
  () =>
    Effect.gen(function* () {
      let purge: Effect.Effect<void> = Effect.void;
      const h = yield* ObjectHarness.make({
        directoryAccess: () => Effect.as(purge, true),
      });
      yield* h.receive("/stripe");
      const listener = yield* h.relay.listen();
      yield* listener.nextFrame;
      purge = h.purgeDuringLookup().pipe(Effect.orDie);
      yield* listener.send(encodeUp(new Take({})));
      expect(listener.closed()?.code).toBe(1001);
      expect(listener.pending()).toEqual([]);
    }),
);

it.effect(
  "a stalled publication check closes the watcher without holding a stored webhook",
  () =>
    Effect.gen(function* () {
      const started = yield* Latch.make(false);
      const unblock = yield* Latch.make(false);
      let checks = 0;
      const h = yield* ObjectHarness.make({
        directoryAccess: () =>
          ++checks <= 3
            ? Effect.succeed(true)
            : started.open.pipe(Effect.andThen(unblock.await), Effect.as(true)),
      });
      const watcher = yield* h.relay.watch();
      yield* welcomed(watcher);
      const receive = yield* h.receive("/stripe").pipe(Effect.forkChild);
      yield* started.await;
      yield* TestClock.adjust("1 second");
      const finished = receive.pollUnsafe() !== undefined;
      yield* unblock.open;
      const stored = yield* Fiber.join(receive);
      expect(stored.request.path).toBe("/stripe");
      expect(finished).toBe(true);
      expect(watcher.closed()?.code).toBe(1001);
      expect(watcher.pending()).toEqual([]);
    }),
);
