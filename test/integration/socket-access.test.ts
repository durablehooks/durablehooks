/**
 * Exercise the real EnvironmentHost and WebSockets with a local directory
 * whose service response can fail or arrive after a concurrent purge.
 */
import { expect } from "bun:test";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Bun";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { Responded } from "@durablehooks/delivery/domain/Attempt";
import { Take, Outcome, UpFrame } from "@durablehooks/api/Relay";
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

for (const [id, status] of [
  ["env_00000000000000000000000009", 404],
  ["env_00000000000000000000000010", 503],
] as const) {
  test(
    `a watcher gets HTTP ${status} before any greeting when the directory refuses access`,
    Effect.gen(function* () {
      const { probe } = yield* stack;
      expect(
        (yield* Stack.probe(probe, `/environments/${id}/routing`, {
          destinations: { audit: { url: "https://audit.example.test/hook" } },
          connections: [{ source: "stripe", destination: "audit" }],
        })).status,
      ).toBe(200);
      const response = yield* RelaySocket.handshake(
        `${probe}/v1/environments/${id}/relay?${RelaySocket.watchQuery(0)}`,
      );
      expect(response.status).toBe(status);
      expect(response.body).not.toContain("Watching");
    }),
    Stack.timeout,
  );
}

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

test(
  "a failed watcher check still acknowledges a stored webhook",
  Effect.gen(function* () {
    const { probe } = yield* stack;
    const id = "env_00000000000000000000000004";
    const watcher = yield* RelaySocket.open(
      `${probe.replace(/^http/, "ws")}/v1/environments/${id}/relay?${RelaySocket.watchQuery("now")}`,
    );
    expect((yield* watcher.nextWatch)._tag).toBe("Watching");
    expect(
      (yield* Stack.probe(probe, `/environments/${id}/receive`)).status,
    ).toBe(200);
    expect((yield* watcher.closed).code).toBe(1001);
    expect(yield* watcher.pending).toEqual([]);
  }).pipe(Effect.scoped),
  Stack.timeout,
);

test(
  "the object refuses an upload that finished after revocation",
  Effect.gen(function* () {
    const { probe } = yield* stack;
    expect(
      (yield* Stack.probe(
        probe,
        "/environments/env_00000000000000000000000007/receive",
      )).status,
    ).toBe(410);
  }),
  Stack.timeout,
);

const queued = (id: string) =>
  Effect.gen(function* () {
    const { probe } = yield* stack;
    expect(
      (yield* Stack.probe(probe, `/environments/${id}/routing`, {
        destinations: {
          app: { url: "http://localhost:3000/webhooks", via: "listen" },
        },
        connections: [{ source: "stripe", destination: "app" }],
      })).status,
    ).toBe(200);
    expect(
      (yield* Stack.probe(probe, `/environments/${id}/receive`)).status,
    ).toBe(200);
    return yield* take(id);
  });

test(
  "revocation during Take withholds the job",
  Effect.gen(function* () {
    const socket = yield* queued("env_00000000000000000000000006");
    expect((yield* socket.closed).code).toBe(1001);
    expect(yield* socket.pending).toEqual([]);
  }).pipe(Effect.scoped),
  Stack.timeout,
);

test(
  "a directory outage allows the handed-out job to settle and stops the next Take",
  Effect.gen(function* () {
    const { directory } = yield* stack;
    const socket = yield* queued("env_00000000000000000000000005");
    const job = yield* socket.nextFrame;
    if (job._tag !== "Job") return yield* Effect.die(new Error("expected job"));
    expect((yield* Stack.probe(directory, "/offline")).status).toBe(204);
    const missing = DeliveryId.make("dlv_01M8F0TE5CYABT9AWXMDS4RYV2");
    yield* socket.send(
      Schema.encodeSync(UpFrame)(
        new Outcome({
          deliveryId: missing,
          durationMillis: 7,
          outcome: new Responded({
            status: 204,
            contentType: null,
            bodyExcerpt: new Uint8Array(),
          }),
        }),
      ),
    );
    expect(yield* socket.nextFrame).toEqual({
      _tag: "Forgotten",
      deliveryId: missing,
    });
    yield* socket.send(
      Schema.encodeSync(UpFrame)(
        new Outcome({
          deliveryId: job.job.deliveryId,
          durationMillis: 7,
          outcome: new Responded({
            status: 204,
            contentType: null,
            bodyExcerpt: new Uint8Array(),
          }),
        }),
      ),
    );
    expect(yield* socket.nextFrame).toMatchObject({
      _tag: "Settled",
      status: "delivered",
    });
    yield* socket.send(Schema.encodeSync(UpFrame)(new Take({})));
    expect((yield* socket.closed).code).toBe(1001);
    expect(yield* socket.pending).toEqual([]);
  }).pipe(Effect.scoped),
  Stack.timeout,
);

test(
  "a directory failure before handoff leaves the job for a legacy reconnect",
  Effect.gen(function* () {
    const id = "env_00000000000000000000000008";
    const original = yield* queued(id);
    expect((yield* original.closed).code).toBe(1001);
    expect(yield* original.pending).toEqual([]);
    const next = yield* take(id);
    expect((yield* next.nextFrame)._tag).toBe("Job");
  }).pipe(Effect.scoped),
  Stack.timeout,
);
