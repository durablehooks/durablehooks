/**
 * `dh deliveries`: requests on their way to a destination. `list` pages
 * through them newest first, narrowed by state or destination, `get` shows
 * one with every attempt, and `replay` attempts one again by hand, or every
 * failed one (`Replay.ts` decides which form was asked for).
 */
import { DeliveriesGroup } from "@durablehooks/api/Api";
import { DeliveryStatus } from "@durablehooks/delivery/domain/Delivery";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { Ago } from "../Ago.ts";
import * as DeliveryFormat from "../DeliveryFormat.ts";
import {
  actedOnEnvironment,
  answerOf,
  client,
  environment,
  sessionEnded,
  show,
} from "../Dh.ts";
import * as Paging from "../Paging.ts";
import * as Replay from "../Replay.ts";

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

const replay = Command.make(
  "replay",
  {
    id: Argument.String("delivery-id").pipe(
      Argument.withDescription(
        "The delivery to replay, such as dlv_01..., whatever its status",
      ),
      Argument.withSchema(DeliveryId),
      Argument.optional,
    ),
    failed: Flag.Boolean("failed").pipe(
      Flag.withDescription("Replay every failed delivery, instead of one"),
      Flag.withDefault(false),
    ),
    destination: Flag.String("destination").pipe(
      Flag.withDescription("With --failed: only those to this destination"),
      Flag.optional,
    ),
    since: Flag.String("since").pipe(
      Flag.withDescription(
        "With --failed: only those created in the last so long, such as 90m, 24h or 7d",
      ),
      Flag.withSchema(Ago),
      Flag.optional,
    ),
  },
  Effect.fn(function* (input) {
    const chosen = yield* Effect.fromResult(Replay.choose(input));
    const environmentId = yield* environment;
    const api = yield* client;

    if (chosen._tag === "One") {
      const delivery = yield* api.deliveries.replay({
        params: { environmentId, deliveryId: chosen.id },
      });
      yield* actedOnEnvironment(environmentId);
      return yield* show(
        answerOf(endpoints.replay),
        delivery,
        DeliveryFormat.summaryLine,
      );
    }

    // A batch at a time, until the API says none is left. Each batch
    // starts below the last one's oldest, so it ends.
    const from = yield* Paging.sinceTime(chosen.since);
    const replayed: Array<DeliveryId> = [];
    let before: DeliveryId | undefined;
    do {
      const batch = yield* api.deliveries.replayMatching({
        params: { environmentId },
        payload: {
          status: "failed",
          destination: Option.getOrUndefined(chosen.destination),
          since: from,
          before,
        },
      });
      replayed.push(...batch.replayed);
      before = batch.next ?? undefined;
    } while (before !== undefined);
    yield* actedOnEnvironment(environmentId);
    // Every batch, as one: what a single call would have answered had
    // there been no limit.
    yield* show(
      answerOf(endpoints.replayMatching),
      { replayed, next: null },
      (all) => Replay.replayedCount(all.replayed.length),
    );
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Replay a delivery, or every failed one with --failed: each is attempted again, as another attempt of its own",
  ),
);

export const deliveries = Command.make("deliveries").pipe(
  Command.withDescription(
    "Requests on their way to a destination, and what came of each attempt",
  ),
  Command.withSubcommands([list, get, replay]),
);
