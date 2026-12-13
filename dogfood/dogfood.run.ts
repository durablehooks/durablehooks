/** The GitHub destination has its own state, database and deployment.
 * Only local development can use a stand-in for Slack. */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import { Config, Effect, Layer, Option } from "effect";
import DogfoodWorker from "./src/DogfoodWorker.ts";

export default Alchemy.Stack(
  "Dogfood",
  {
    providers: Cloudflare.providers(),
    state: Layer.unwrap(
      Effect.map(Alchemy.Stage, (stage) =>
        stage === "prod" ? Cloudflare.state() : Alchemy.localState(),
      ),
    ),
  },
  Effect.gen(function* () {
    const dev = (yield* Alchemy.AlchemyContext).dev;
    const simulated = yield* Config.option(
      Config.String("DOGFOOD_SLACK_API_URL"),
    );
    if (dev !== Option.isSome(simulated)) {
      return yield* Effect.die(
        dev
          ? "Set DOGFOOD_SLACK_API_URL to a loopback Slack stand-in for alchemy dev."
          : "Unset DOGFOOD_SLACK_API_URL before deploying.",
      );
    }
    const worker = yield* DogfoodWorker;
    return { url: worker.url.as<string>() };
  }),
);
