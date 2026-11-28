/**
 * The relay's socket against the stack booted in this process, sign-in off:
 * the upgrade through the API Worker to an environment's object, the
 * welcome, presence, the one-listener rule, the heartbeat, and what is left
 * after the object has been evicted with the socket open (docs/relay.md).
 *
 * Each test uses an environment of its own, so its object is its own. The
 * object's runtime handlers are not checked by the types, so each one is
 * reached here: `fetch` (every upgrade), `webSocketMessage` (a `ping` the
 * auto-response does not match), `webSocketClose` (a clean close).
 */
import { expect } from "bun:test";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Bun";
import { Api } from "@durablehooks/api/Api";
import { CloseCode, ping, pong } from "@durablehooks/api/Relay";
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import { Duration, Effect, Schedule } from "effect";
import { SecureRandom } from "effect/crypto";
import { HttpApiClient } from "effect/http-api";
import Stack from "../../alchemy.run.ts";
import * as RelaySocket from "./RelaySocket.ts";

// Ports of their own, so the suite can run while `bun run dev` is up.
process.env["DURABLEHOOKS_DEV_INGEST_PORT"] ??= "4500";
process.env["DURABLEHOOKS_DEV_API_PORT"] ??= "4501";
process.env["DURABLEHOOKS_DEV_WEB_PORT"] ??= "4502";
// Sign-in off, as `bun run dev` runs it: anyone may listen anywhere.
process.env["DURABLEHOOKS_AUTH"] = "false";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  dev: true,
});

const stack = beforeAll(deploy(Stack));
afterAll(destroy(Stack));

const random = <A, E>(effect: Effect.Effect<A, E, SecureRandom.SecureRandom>) =>
  Effect.provide(effect, SecureRandom.layerWebCrypto);

/** An environment of its own, the API, and a way to open relay sockets. */
const setUp = Effect.gen(function* () {
  const { apiUrl } = yield* stack;
  const environmentId = yield* random(EnvironmentId.generate);
  yield* Test.getWhenReady(
    `${apiUrl}/v1/environments/${environmentId}/presence`,
  );
  const api = yield* HttpApiClient.make(Api, { baseUrl: apiUrl });
  const base = `${apiUrl.replace(/^http/, "ws")}/v1/environments/${environmentId}/relay`;
  const presence = api.relay
    .presence({ params: { environmentId } })
    .pipe(Effect.map((found) => found.listening));
  const connect = (listener: string, machine: string, protocol?: string) =>
    RelaySocket.open(
      `${base}?${RelaySocket.query(listener, machine, protocol)}`,
    );
  return { environmentId, presence, connect };
});

const timeout = { timeout: 120_000 };

test(
  "Welcome is the first frame, and presence shows the machine online, as anyone",
  Effect.gen(function* () {
    const { presence, connect } = yield* setUp;
    expect(yield* presence).toBeNull();

    const listener = yield* random(RelaySocket.newListener);
    const socket = yield* connect(listener, "Mara's MacBook");
    const first = yield* socket.nextFrame;
    const listening = yield* presence;

    expect(first).toMatchObject({
      _tag: "Welcome",
      heartbeatSeconds: 30,
      reconnectWithinSeconds: 3600,
    });
    expect(listening).toMatchObject({
      listener,
      machine: "Mara's MacBook",
      principal: { _tag: "Anyone" },
      online: true,
    });
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "a second listener takes over: the first is told who, closed with 4001",
  Effect.gen(function* () {
    const { presence, connect } = yield* setUp;
    const [one, two] = yield* random(
      Effect.all([RelaySocket.newListener, RelaySocket.newListener]),
    );
    const desk = yield* connect(one, "desk");
    yield* desk.nextFrame;
    const laptop = yield* connect(two, "laptop");
    expect((yield* laptop.nextFrame)._tag).toBe("Welcome");

    expect(yield* desk.nextFrame).toMatchObject({
      _tag: "Superseded",
      machine: "laptop",
    });
    expect((yield* desk.closed).code).toBe(CloseCode.superseded);
    expect(yield* presence).toMatchObject({
      listener: two,
      machine: "laptop",
      online: true,
    });
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "the same listener connecting again replaces its old socket with 4004, quietly",
  Effect.gen(function* () {
    const { presence, connect } = yield* setUp;
    const listener = yield* random(RelaySocket.newListener);
    const old = yield* connect(listener, "desk");
    yield* old.nextFrame;
    const again = yield* connect(listener, "desk");
    expect((yield* again.nextFrame)._tag).toBe("Welcome");

    expect((yield* old.closed).code).toBe(CloseCode.replaced);
    expect(yield* old.pending).toEqual([]);
    expect(yield* presence).toMatchObject({ listener, online: true });
    expect(again.raw.readyState).toBe(WebSocket.OPEN);
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "after a clean close, nobody is listening",
  Effect.gen(function* () {
    const { presence, connect } = yield* setUp;
    const socket = yield* connect(yield* random(RelaySocket.newListener), "m");
    yield* socket.nextFrame;
    // The object completes the closing handshake (`webSocketClose`).
    const closed = yield* socket.close(1000);
    expect(closed.code).toBe(1000);
    // The object may take a moment to see its side closed.
    const nobody = yield* presence.pipe(
      Effect.repeat({
        until: (listening) => listening === null,
        schedule: Schedule.spaced(Duration.millis(100)),
        times: 50,
      }),
    );
    expect(nobody).toBeNull();
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "ping gets pong, from the runtime and from the handler alike",
  Effect.gen(function* () {
    const { connect } = yield* setUp;
    const socket = yield* connect(yield* random(RelaySocket.newListener), "m");
    yield* socket.nextFrame;

    yield* socket.send(ping);
    expect(yield* socket.nextText).toBe(pong);
    // As bytes the auto-response does not match it, so it reaches
    // `webSocketMessage`, which answers the same.
    yield* socket.send(new TextEncoder().encode(ping));
    expect(yield* socket.nextText).toBe(pong);
    // A frame this slice does not handle is set aside; the socket stays.
    yield* socket.send(JSON.stringify({ _tag: "Take" }));
    yield* socket.send(ping);
    expect(yield* socket.nextText).toBe(pong);
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "a protocol this object does not speak is closed with 4002",
  Effect.gen(function* () {
    const { presence, connect } = yield* setUp;
    const socket = yield* connect(
      yield* random(RelaySocket.newListener),
      "m",
      "2",
    );
    expect((yield* socket.closed).code).toBe(CloseCode.unsupported);
    expect(yield* presence).toBeNull();
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "after the object is evicted, the same socket is open and presence is right",
  Effect.gen(function* () {
    const { presence, connect } = yield* setUp;
    const listener = yield* random(RelaySocket.newListener);
    const socket = yield* connect(listener, "desk");
    yield* socket.nextFrame;

    // A timed wait is the point here: the local runtime evicts an idle
    // object after 10 seconds with a socket open (the spike measured it:
    // not at 9, at 10). Nothing is sent meanwhile, so nothing wakes it.
    yield* Effect.sleep(Duration.seconds(12));

    expect(socket.raw.readyState).toBe(WebSocket.OPEN);
    // The call wakes a fresh instance, which knows the socket from its tag
    // and attachment alone.
    expect(yield* presence).toMatchObject({
      listener,
      machine: "desk",
      principal: { _tag: "Anyone" },
      online: true,
    });
    yield* socket.send(ping);
    expect(yield* socket.nextText).toBe(pong);
    yield* socket.send(new TextEncoder().encode(ping));
    expect(yield* socket.nextText).toBe(pong);
  }).pipe(Effect.scoped),
  timeout,
);
