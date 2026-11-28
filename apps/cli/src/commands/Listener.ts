/**
 * `dh listener`: which machine is listening to the environment with
 * `dh listen`, as whom, and whether it has been heard from lately.
 */
import { RelayGroup } from "@durablehooks/api/Api";
import { Effect } from "effect";
import { Command } from "effect/cli";
import { answerOf, client, environment, sessionEnded, show } from "../Dh.ts";
import * as ListenerFormat from "../ListenerFormat.ts";

export const listener = Command.make(
  "listener",
  {},
  Effect.fn(function* () {
    const environmentId = yield* environment;
    const api = yield* client;
    const found = yield* api.relay.presence({ params: { environmentId } });
    yield* show(
      answerOf(RelayGroup.endpoints.presence),
      found,
      ListenerFormat.presence,
    );
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Say which machine is listening to the environment with `dh listen`, and whether it is online",
  ),
);
