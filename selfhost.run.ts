/** Entry point of the Apache distribution, with its own stack state. */
import * as Alchemy from "alchemy";
import { requireSignIn } from "@durablehooks/api-worker/SelfHostSettings";
import { Effect } from "effect";
import { core, options, provided } from "./Stack.ts";

const workers = Effect.gen(function* () {
  yield* requireSignIn((yield* Alchemy.AlchemyContext).dev).pipe(Effect.orDie);
  const { ingest, api, web } = yield* core(false);
  return {
    ingestUrl: ingest.url.as<string>(),
    apiUrl: api.url.as<string>(),
    webUrl: web.url.as<string>(),
  };
});
export default Alchemy.Stack(
  "DurablehooksSelfHosted",
  options,
  provided(workers),
);
