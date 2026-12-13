/**
 * Exercise the real EnvironmentHost and WebSockets with a local directory
 * whose service response can fail or arrive after a concurrent purge.
 */
import { expect } from "bun:test";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Bun";
import { Take, UpFrame } from "@durablehooks/api/Relay";
import { DirectoryWorker } from "@durablehooks/environment/DirectoryWorker";
import EnvironmentHostLive from "@durablehooks/environment/EnvironmentHost";
import * as Alchemy from "alchemy";
import { Effect, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import DirectoryProbe from "./DirectoryProbe.ts";
import ObjectProbe from "./ObjectProbe.ts";
import * as RelaySocket from "./RelaySocket.ts";
import * as Stack from "./Stack.ts";

const local = Alchemy.Stack(
  "Durablehooks",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const directory = yield* DirectoryWorker;
    const probe = yield* ObjectProbe;
    return {
      directory: directory.url.as<string>(),
      probe: probe.url.as<string>(),
    };
  }).pipe(Effect.provide(EnvironmentHostLive), Effect.provide(DirectoryProbe)),
);
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  dev: true,
});
const stack = beforeAll(deploy(local));
afterAll(destroy(local));

const take = (id: string) =>
  Effect.gen(function* () {
    const { probe } = yield* stack;
    const listener = yield* RelaySocket.newListener.pipe(
      Effect.provide(SecureRandom.layerWebCrypto),
    );
    const socket = yield* RelaySocket.open(
      `${probe.replace(/^http/, "ws")}/v1/environments/${id}/relay?${RelaySocket.query(listener, "machine")}`,
    );
    expect((yield* socket.nextFrame)._tag).toBe("Welcome");
    yield* socket.send(Schema.encodeSync(UpFrame)(new Take({})));
    return socket;
  });

test(
  "an unavailable directory closes the listener instead of answering Take",
  Effect.gen(function* () {
    const socket = yield* take("env_00000000000000000000000001");
    expect((yield* socket.closed).code).toBe(1001);
    expect(yield* socket.pending).toEqual([]);
  }).pipe(Effect.scoped),
  Stack.timeout,
);

test(
  "a directory outage closes a watcher before catch-up rows are sent",
  Effect.gen(function* () {
    const { probe } = yield* stack;
    const id = "env_00000000000000000000000003";
    expect(
      (yield* Stack.probe(probe, `/environments/${id}/routing`, {
        destinations: { audit: { url: "https://audit.example.test/hook" } },
        connections: [{ source: "stripe", destination: "audit" }],
      })).status,
    ).toBe(200);
    const watcher = yield* RelaySocket.open(
      `${probe.replace(/^http/, "ws")}/v1/environments/${id}/relay?${RelaySocket.watchQuery(0)}`,
    );
    expect((yield* watcher.nextWatch)._tag).toBe("Watching");
    expect((yield* watcher.closed).code).toBe(1001);
    expect(yield* watcher.pending).toEqual([]);
  }).pipe(Effect.scoped),
  Stack.timeout,
);

test(
  "purge closes a listener while its directory check is still pending",
  Effect.gen(function* () {
    const { directory, probe } = yield* stack;
    const id = "env_00000000000000000000000002";
    const socket = yield* take(id);
    yield* Effect.addFinalizer(() => Stack.probe(directory, "/release"));
    yield* Stack.eventually(
      Stack.probe(directory, "/pending"),
      (r) => r.status === 204,
      "directory lookup pending",
    );
    expect(
      (yield* Stack.probe(probe, `/environments/${id}/purge`)).status,
    ).toBe(200);
    expect((yield* socket.closed).code).toBe(1001);
    expect(yield* socket.pending).toEqual([]);
    expect((yield* Stack.probe(directory, "/release")).status).toBe(204);
    expect(
      (yield* Stack.probe(probe, `/environments/${id}/routing`, {
        destinations: {},
        connections: [],
      })).status,
    ).toBe(410);
  }).pipe(Effect.scoped),
  Stack.timeout,
);
