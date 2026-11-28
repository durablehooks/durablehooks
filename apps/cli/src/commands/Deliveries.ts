/**
 * `dh deliveries`: requests on their way to a destination. `list` pages
 * through them newest first, narrowed by state or destination, and `get`
 * shows one with every attempt.
 */
import { DeliveriesGroup } from "@durablehooks/api/Api";
import { DeliveryStatus } from "@durablehooks/delivery/domain/Delivery";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import * as DeliveryFormat from "../DeliveryFormat.ts";
import { answerOf, client, environment, sessionEnded, show } from "../Dh.ts";
import * as Paging from "../Paging.ts";

const { endpoints } = DeliveriesGroup;

const list = Command.make(
  "list",
  {
    limit: Paging.limit,
    before: Paging.before("deliveries", DeliveryId),
    status: Flag.Literals("status", DeliveryStatus.literals).pipe(
      Flag.withDescription("Show only deliveries in this state"),
      Flag.optional,
    ),
    destination: Flag.String("destination").pipe(
      Flag.withDescription("Show only deliveries to this destination"),
      Flag.optional,
    ),
    since: Paging.since,
  },
  Effect.fn(function* ({ limit, before, status, destination, since }) {
    const environmentId = yield* environment;
    const api = yield* client;
    const page = yield* api.deliveries.list({
      params: { environmentId },
      query: {
        limit,
        before: Option.getOrUndefined(before),
        status: Option.getOrUndefined(status),
        destination: Option.getOrUndefined(destination),
        since: yield* Paging.sinceTime(since),
      },
    });
    yield* show(answerOf(endpoints.list), page, (shown) =>
      Paging.lines(shown, DeliveryFormat.summaryLine, "No deliveries yet."),
    );
  }, sessionEnded),
).pipe(
  Command.withDescription("List deliveries, newest first"),
  Command.withAlias("ls"),
);

const get = Command.make(
  "get",
  {
    id: Argument.String("delivery-id").pipe(
      Argument.withDescription("The delivery to show, such as dlv_01..."),
      Argument.withSchema(DeliveryId),
    ),
  },
  Effect.fn(function* ({ id }) {
    const environmentId = yield* environment;
    const api = yield* client;
    const detail = yield* api.deliveries.get({
      params: { environmentId, deliveryId: id },
    });
    yield* show(answerOf(endpoints.get), detail, DeliveryFormat.detail);
  }, sessionEnded),
).pipe(Command.withDescription("Show one delivery with its attempts"));

export const deliveries = Command.make("deliveries").pipe(
  Command.withDescription(
    "Requests on their way to a destination, and what came of each attempt",
  ),
  Command.withSubcommands([list, get]),
);
