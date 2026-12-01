/**
 * `dh activity`: counts of what the environment received and delivered
 * over the last hour, day or week.
 */
import { ActivityGroup, defaultWindow } from "@durablehooks/api/Api";
import { Window } from "@durablehooks/delivery/domain/Stats";
import { Effect } from "effect";
import { Command, Flag } from "effect/cli";
import * as ActivityFormat from "../ActivityFormat.ts";
import { answerOf, client, environment, sessionEnded, show } from "../Dh.ts";

export const activity = Command.make(
  "activity",
  {
    window: Flag.Literals("window", Window.literals).pipe(
      Flag.withDescription("How far back to count"),
      Flag.withDefault(defaultWindow),
    ),
  },
  Effect.fn(function* ({ window }) {
    const environmentId = yield* environment;
    const api = yield* client;
    const counted = yield* api.activity.get({
      params: { environmentId },
      query: { window },
    });
    yield* show(
      answerOf(ActivityGroup.endpoints.get),
      counted,
      ActivityFormat.summary,
    );
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Count what the environment received, held and delivered lately",
  ),
);
