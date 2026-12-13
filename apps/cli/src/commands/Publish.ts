/** Publish a customer event through the authenticated API. A caller-supplied
 * ID makes retrying an ambiguous response safe across program restarts. */
import { RequestsGroup } from "@durablehooks/api/Api";
import { Recipient, Topic } from "@durablehooks/routing/domain/Names";
import { EventKey } from "@durablehooks/routing/domain/Publication";
import { Effect, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import * as Body from "../Body.ts";
import { problem } from "../CommandResult.ts";
import { current } from "../DevelopmentProject.ts";
import {
  actedOnEnvironment,
  answerOf,
  client,
  dh,
  environmentOf,
  sessionEnded,
  show,
  target,
} from "../Dh.ts";
import * as NextCommand from "../NextCommand.ts";
import { bodySource } from "../Send.ts";

const parse = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json));
export const publish = Command.make(
  "publish",
  {
    type: Argument.String("event").pipe(Argument.withSchema(Topic)),
    recipient: Flag.String("to").pipe(
      Flag.withSchema(Recipient),
      Flag.withDescription("Recipient whose endpoints subscribe to this event"),
    ),
    id: Flag.String("id").pipe(
      Flag.withSchema(EventKey),
      Flag.withDescription(
        "Unique event ID within this recipient. Reuse for safe retries",
      ),
    ),
    data: Flag.String("data").pipe(
      Flag.withAlias("d"),
      Flag.withDescription("JSON data, @file or - for stdin"),
    ),
    hosted: Flag.Boolean("hosted").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Use the configured API even in a dh dev project"),
    ),
  },
  Effect.fn(function* ({ type, recipient, id, data, hosted }) {
    const where = yield* target;
    if (!where.api.local && !hosted && (yield* current))
      return yield* problem(
        "Local project detected. Use --local for the local stack or --hosted for the configured API.",
      );
    const environmentId = yield* environmentOf(where);
    const bytes = yield* Body.read(bodySource(data), Effect.succeed("{}"));
    const value = yield* Effect.try({
      try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      catch: () => problem("Expected UTF-8 JSON data."),
    }).pipe(
      Effect.flatMap(parse),
      Effect.mapError(() => problem("Expected UTF-8 JSON data.")),
    );
    const api = yield* client;
    const result = yield* api.requests
      .publish({
        params: { environmentId },
        payload: { type, recipient, id, data: value },
      })
      .pipe(
        Effect.catchTags({
          EventConflict: () =>
            problem(
              "This ID already identifies a different event for this recipient.",
            ),
          AllowanceReached: () =>
            problem(
              "Delivery allowance reached. Retry later with the same ID.",
            ),
          HeldNotKept: () =>
            problem("This environment cannot accept the event."),
        }),
      );
    yield* actedOnEnvironment(environmentId);
    const next = NextCommand.forEnvironment(environmentId, yield* dh);
    yield* show(answerOf(RequestsGroup.endpoints.publish), result, (receipt) =>
      [
        `${receipt.duplicate ? "Already accepted" : "Accepted"} ${receipt.id} for ${recipient}`,
        ...receipt.deliveries,
        next.requestDeliveries(receipt.id),
      ].join("\n"),
    );
    if (!result.deliveries.length)
      return yield* problem(
        "No matching subscriptions. Check dh routing and publish with a new ID.",
      );
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Publish JSON to every matching recipient.endpoint subscription. Repeat the same ID and data to recover a lost response. Example: dh publish invoice.paid --to acme --id inv_42 -d @event.json",
  ),
  Command.withShortDescription(
    "Send a signed event to a recipient's subscribed endpoints",
  ),
);
