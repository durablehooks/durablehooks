/**
 * Question 13 of the spike: does a WebSocket to a Worker work when the stack
 * is booted in-process with `@alchemy.run/test/Bun`, the way the product's
 * integration layer boots it (`test/integration/*.test.ts`)?
 *
 * It is a `bun:test` file in all but name: `bun test ./spikes/relay/inprocess.ts`
 * runs it (`run.ts` does), and the name keeps the unit layer from finding
 * it. It deploys the spike's stack in local mode on the stage and ports in
 * `RELAY_SPIKE_STAGE`, `RELAY_SPIKE_EDGE_PORT` and `RELAY_SPIKE_HOST_PORT`,
 * connects once with the bearer token, waits for `Welcome`, asks `presence`
 * over RPC, and prints one `INPROCESS-RESULT` line for `run.ts` to read.
 */
import { expect } from "bun:test";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Bun";
import * as BunSocket from "@effect/platform-bun/BunSocket";
import { Clock, Duration, Effect, Schema } from "effect";
import * as Socket from "effect/socket/Socket";
import { DownFrame } from "./Protocol.ts";
import { spikeToken } from "./RelayEdge.ts";
import Stack from "./alchemy.run.ts";

const stage = process.env["RELAY_SPIKE_STAGE"] ?? "spike_relay_inprocess";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  dev: true,
  stage,
});

const stack = beforeAll(deploy(Stack), { timeout: 180_000 });
afterAll(destroy(Stack), { timeout: 60_000 });

test(
  "a WebSocket through the edge Worker to the relay object, in-process",
  Effect.gen(function* () {
    const { edgeUrl } = yield* stack;
    yield* Test.getWhenReady(edgeUrl);
    const started = yield* Clock.currentTimeMillis;
    const socket = yield* Socket.makeWebSocket(
      `${edgeUrl.replace(/^http/, "ws")}/relay/inprocess?protocol=1&listener=lsn_inprocess&machine=inprocess`,
      { headers: { authorization: `Bearer ${spikeToken}` } },
    );
    const pull = yield* Socket.readerString(socket);
    const [first] = yield* pull;
    const frame = Schema.decodeUnknownSync(DownFrame)(first);
    const welcomedAfter = (yield* Clock.currentTimeMillis) - started;
    const presence: unknown = yield* Effect.promise(() =>
      fetch(`${edgeUrl}/presence/inprocess`).then(
        (response): Promise<unknown> => response.json(),
      ),
    );
    yield* Effect.sync(() =>
      console.log(
        `INPROCESS-RESULT ${JSON.stringify({
          edgeUrl,
          first: frame._tag,
          welcomedAfter,
          presence,
        })}`,
      ),
    );
    expect(frame._tag).toBe("Welcome");
  }).pipe(
    Effect.scoped,
    Effect.timeout(Duration.seconds(60)),
    Effect.provide(BunSocket.layerWebSocketConstructor),
  ),
  { timeout: 90_000 },
);
