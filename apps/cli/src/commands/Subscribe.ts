/** Add a single HTTP subscriber without reading or replacing other routing. */
import { RoutingGroup } from "@durablehooks/api/Api";
import { Recipient, Topic } from "@durablehooks/routing/domain/Names";
import { SubscriberUrl } from "@durablehooks/routing/domain/RoutingDefinition";
import { Array as Arr, Effect } from "effect";
import { problem } from "../CommandResult.ts";
import { Argument, Command, Flag } from "effect/cli";
import {
  actedOnEnvironment,
  answerOf,
  client,
  environment,
  sessionEnded,
  show,
} from "../Dh.ts";

export const subscribe = Command.make(
  "subscribe",
  {
    recipient: Argument.String("recipient").pipe(
      Argument.withSchema(Recipient),
    ),
    url: Argument.String("url").pipe(Argument.withSchema(SubscriberUrl)),
    endpoint: Flag.String("name").pipe(
      Flag.withSchema(Recipient),
      Flag.withDefault(Recipient.make("main")),
    ),
    events: Flag.String("event").pipe(Flag.withSchema(Topic), Flag.atLeast(1)),
  },
  Effect.fn(function* ({ recipient, endpoint, url, events }) {
    if (!Arr.isReadonlyArrayNonEmpty(events))
      return yield* problem("Choose at least one --event.");
    const environmentId = yield* environment;
    const api = yield* client;
    const result = yield* api.routing.subscribe({
      params: { environmentId },
      payload: { recipient, endpoint, url, events },
    });
    yield* actedOnEnvironment(environmentId);
    yield* show(
      answerOf(RoutingGroup.endpoints.subscribe),
      result,
      ({ destination }) => destination + " subscribes to " + events.join(", "),
    );
  }, sessionEnded),
).pipe(
  Command.withShortDescription("Add a customer webhook endpoint"),
  Command.withDescription(
    "Subscribe one recipient endpoint without replacing existing routing. Repeat --event for each event type. Use --name for a second endpoint.",
  ),
);
