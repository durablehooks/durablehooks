/** Production only. Tests use the same routes with local SQLite and an
 * isolated in-process transport, never the hosted service. */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import { Effect } from "effect";
import ProbeWorker from "./ProbeWorker.ts";

export default Alchemy.Stack(
  "McpProbe",
  {
    providers: Cloudflare.providers(),
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    if (
      (yield* Alchemy.AlchemyContext).dev ||
      (yield* Alchemy.Stage) !== "prod"
    )
      return yield* Effect.die(
        "MCP probe requires production. Run bun test dogfood/probe for isolated checks.",
      );
    const worker = yield* ProbeWorker;
    return { url: worker.url.as<string>() };
  }),
);
