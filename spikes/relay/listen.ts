/**
 * The spike's listener as a command, for running it by hand against a stack
 * started with `bun alchemy dev spikes/relay/alchemy.run.ts` (see
 * `README.md`). It prints every event as one line of JSON.
 *
 * ```sh
 * bun spikes/relay/listen.ts <edge url> <object name> [heartbeat seconds]
 * ```
 */
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import { Effect } from "effect";
import * as Listener from "./Listener.ts";
import { ListenerId } from "./Protocol.ts";
import { spikeToken } from "./RelayEdge.ts";

const [edge = "http://localhost:4790", object = "manual", heartbeat = "30"] =
  process.argv.slice(2);

const main = Effect.gen(function* () {
  const handle = Listener.makeHandle();
  const reason = yield* Listener.run(
    {
      ...Listener.defaults,
      url: `${edge.replace(/^http/, "ws")}/relay/${object}`,
      token: spikeToken,
      listenerId: ListenerId.make(`lsn_manual${process.pid}`),
      machine: "manual",
      heartbeatMillis: Number(heartbeat) * 1000,
    },
    handle,
    (event) =>
      Effect.sync(() =>
        console.log(
          JSON.stringify(event, (_key, value: unknown) =>
            value instanceof Uint8Array ? `<${value.byteLength} bytes>` : value,
          ),
        ),
      ),
  );
  yield* Effect.sync(() => console.log(`stopped: ${reason}`));
});

BunRuntime.runMain(main);
