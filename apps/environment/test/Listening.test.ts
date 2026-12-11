/**
 * The relay's socket as the object keeps it (docs/relay.md): one listener
 * per environment, a second machine taking over (4001) and the same `dh
 * listen` replacing its own socket (4004), nobody listening once it closes,
 * a protocol this object does not speak (4002), a frame that is not one
 * (1007), and what the object refuses before it accepts anything: a query
 * that is not the relay's, and a request that did not come through the API
 * Worker.
 *
 * On the harness (`support/ObjectHarness.ts`), its sockets as workerd's
 * hibernation API keeps them (`support/Sockets.ts`), each test's client in
 * the place of `dh listen`. The upgrade through the API Worker, the
 * runtime's own answer to `ping` and its close codes are the integration
 * layer's (`test/integration/relay.test.ts`).
 */
import { expect } from "bun:test";
import { CloseCode } from "@durablehooks/api/Relay";
import { it } from "@durablehooks/testing/it";
import { Effect } from "effect";
import * as ObjectHarness from "./support/ObjectHarness.ts";

it.effect(
  "a second listener takes over: the first is told who, closed with 4001",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const [one, two] = [
        yield* h.relay.newListener,
        yield* h.relay.newListener,
      ];
      const desk = yield* h.relay.listen({ listener: one, machine: "desk" });
      expect((yield* desk.nextFrame)._tag).toBe("Welcome");
      const laptop = yield* h.relay.listen({
        listener: two,
        machine: "laptop",
      });
      expect((yield* laptop.nextFrame)._tag).toBe("Welcome");

      expect(yield* desk.nextFrame).toMatchObject({
        _tag: "Superseded",
        machine: "laptop",
      });
      expect(desk.closed()?.code).toBe(CloseCode.superseded);
      expect((yield* h.client.presence()).listening).toMatchObject({
        listener: two,
        machine: "laptop",
        online: true,
      });
    }),
);

it.effect(
  "the same listener connecting again replaces its old socket with 4004, quietly",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const listener = yield* h.relay.newListener;
      const old = yield* h.relay.listen({ listener });
      yield* old.nextFrame;
      const again = yield* h.relay.listen({ listener });
      expect((yield* again.nextFrame)._tag).toBe("Welcome");

      expect(old.closed()?.code).toBe(CloseCode.replaced);
      expect(old.pending()).toEqual([]);
      expect((yield* h.client.presence()).listening).toMatchObject({
        listener,
        online: true,
      });
      expect(again.isOpen()).toBe(true);
    }),
);

it.effect("after a clean close, nobody is listening", () =>
  Effect.gen(function* () {
    const h = yield* ObjectHarness.make();
    const socket = yield* h.relay.listen({ machine: "m" });
    yield* socket.nextFrame;
    expect((yield* h.client.presence()).listening).not.toBeNull();

    // The object completes the closing handshake (`webSocketClose`).
    const closed = yield* socket.close(1000);

    expect(closed.code).toBe(1000);
    expect((yield* h.client.presence()).listening).toBeNull();
  }),
);

it.effect("a protocol this object does not speak is closed with 4002", () =>
  Effect.gen(function* () {
    const h = yield* ObjectHarness.make();
    const socket = yield* h.relay.listen({ machine: "m", protocol: "2" });

    expect(socket.closed()).toEqual({
      code: CloseCode.unsupported,
      reason: "This environment speaks relay protocol 1. Update dh.",
    });
    expect(socket.pending()).toEqual([]);
    expect((yield* h.client.presence()).listening).toBeNull();
  }),
);

it.effect(
  "a frame that is not one of the protocol's closes the socket with 1007, saying why",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const socket = yield* h.relay.listen();
      yield* socket.nextFrame;
      yield* socket.send(JSON.stringify({ _tag: "Gimme" }));

      expect(socket.closed()).toEqual({
        code: CloseCode.unreadable,
        reason: "Not a frame of relay protocol 1. Update dh.",
      });
      expect((yield* h.client.presence()).listening).toBeNull();
    }),
);

it.effect(
  "an upgrade with a query that is not the relay's is refused with 400 by the object",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();

      const refused = yield* h.relay.connect({
        protocol: "1",
        listener: "not-one",
        machine: "desk",
      });

      expect(refused).toEqual({
        status: 400,
        body: "The relay's query is not valid.",
        client: null,
      });
      expect((yield* h.client.presence()).listening).toBeNull();
    }),
);

it.effect(
  "the object accepts nothing that did not come through the API Worker: no principal, 400; not an upgrade, 426",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const query = {
        protocol: "1",
        listener: yield* h.relay.newListener,
        machine: "desk",
      };

      const unsigned = yield* h.relay.connect(query, { principal: null });
      const plain = yield* h.relay.connect(query, { upgrade: false });

      expect(unsigned).toEqual({
        status: 400,
        body: "The relay is reached through the API.",
        client: null,
      });
      expect(plain).toEqual({
        status: 426,
        body: "Expected a WebSocket upgrade.",
        client: null,
      });
      expect((yield* h.client.presence()).listening).toBeNull();
    }),
);
