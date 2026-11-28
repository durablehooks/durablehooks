/**
 * The relay spike's own stack: the object's host Worker and the edge Worker.
 * It has its own stack name, so it shares no state with `Durablehooks`, and
 * the root `alchemy.run.ts` never references it, so a deploy of the product
 * cannot ship it. It is only ever run locally:
 *
 * ```sh
 * bun alchemy dev spikes/relay/alchemy.run.ts --stage spike_relay_<you>
 * ```
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import { Effect } from "effect";
import RelayEdge from "./RelayEdge.ts";
import RelayHostLive, { RelayHost } from "./RelayHost.ts";

export default Alchemy.Stack(
  "RelaySpike",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    yield* RelayHost;
    const edge = yield* RelayEdge;
    return { edgeUrl: edge.url.as<string>() };
  }).pipe(Effect.provide(RelayHostLive)),
);
