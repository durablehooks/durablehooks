/**
 * The Worker that hosts the spike's relay object, as `EnvironmentHost` hosts
 * the environment object. It serves nothing itself; the edge Worker binds
 * to the object with `RelayObject.from(RelayHost)`, so every upgrade the
 * spike makes crosses from one Worker's script to another's.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Config, Effect } from "effect";
import { HttpServerResponse } from "effect/http";
import { RelayObject } from "./RelayObject.ts";
import RelayObjectLive from "./RelayObjectLive.ts";

/**
 * The port this Worker is served on locally. It serves nothing, but Alchemy
 * gives every local Worker a port, and its default (1337) is shared by every
 * stack on the machine.
 */
const devPort = Config.Number("RELAY_SPIKE_HOST_PORT").pipe(
  Config.withDefault(4791),
);

export class RelayHost extends Cloudflare.Worker<
  RelayHost,
  // Alchemy's own spelling for "no bindings of its own".
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  {},
  RelayObject
>()("RelayHost") {}

export default RelayHost.make(
  { main: import.meta.url, dev: { port: devPort } },
  Effect.gen(function* () {
    yield* RelayObject;

    return {
      fetch: Effect.succeed(HttpServerResponse.empty({ status: 404 })),
    };
  }).pipe(Effect.provide(RelayObjectLive)),
);
