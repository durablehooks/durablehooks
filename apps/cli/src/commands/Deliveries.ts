/**
 * `dh deliveries`: requests on their way to a destination. `list` pages
 * through them newest first, narrowed by state or destination, `get` shows
 * one with every attempt, `replay` attempts one again by hand, or every
 * failed one (`Replay.ts` decides which form was asked for), and `cancel`
 * stops a pending one nobody is sending.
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
  dh,
  environment,
  sessionEnded,
  show,
} from "../Dh.ts";
import * as NextCommand from "../NextCommand.ts";
import * as Paging from "../Paging.ts";
import * as Replay from "../Replay.ts";

const { endpoints } = DeliveriesGroup;

const list = Command.make(
  "list",
  {
    limit: Paging.limit,
    before: Paging.before("deliveries", DeliveryId),
    status: Flag.Literals("status", DeliveryStatus.literals).pipe(
      Flag.withDescription("Filter by status"),
      Flag.optional,
    ),
    destination: Flag.String("destination").pipe(
      Flag.withDescription("Filter by destination"),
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

const count = Command.make(
  "count",
  {
    status: Flag.Literals("status", DeliveryStatus.literals),
    destination: Flag.String("destination").pipe(Flag.optional),
    since: Paging.since,
  },
  Effect.fn(function* ({ status, destination, since }) {
    const api = yield* client;
    const value = yield* api.deliveries.count({
      params: { environmentId: yield* environment },
      query: {
        status,
        destination: Option.getOrUndefined(destination),
        since: yield* Paging.sinceTime(since),
      },
    });
    yield* show(
      answerOf(endpoints.count),
      value,
      (r) => String(r.count) + (r.more ? "+" : ""),
    );
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Count deliveries in a state, up to the service limit",
  ),
);
const get = Command.make(
  "get",
  {
    id: Argument.String("delivery-id").pipe(
      Argument.withDescription("Delivery ID (dlv_...)"),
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
).pipe(Command.withDescription("Show a delivery and its attempts"));

const replay = Command.make(
  "replay",
  {
    id: Argument.String("delivery-id").pipe(
      Argument.withDescription("Delivery ID (dlv_...)"),
      Argument.withSchema(DeliveryId),
      Argument.optional,
    ),
    failed: Flag.Boolean("failed").pipe(
      Flag.withDescription("Replay every failed delivery"),
      Flag.withDefault(false),
    ),
    destination: Flag.String("destination").pipe(
      Flag.withDescription("With --failed: only this destination"),
      Flag.optional,
    ),
    since: Flag.String("since").pipe(
      Flag.withDescription(
        "With --failed: only those created within, such as 24h",
      ),
      Flag.withSchema(Ago),
      Flag.optional,
    ),
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDescription(
        "With a delivery: say where it would go now and what it would do there; send nothing",
      ),
      Flag.withDefault(false),
    ),
  },
  Effect.fn(function* (input) {
    const chosen = yield* Effect.fromResult(Replay.choose(input));
    const environmentId = yield* environment;
    const api = yield* client;

    if (chosen._tag === "One" && chosen.dryRun) {
      const plan = yield* api.deliveries.replayPlan({
        params: { environmentId, deliveryId: chosen.id },
      });
      return yield* show(
        answerOf(endpoints.replayPlan),
        plan,
        Replay.deliveryPlanned,
      );
    }
    if (chosen._tag === "One") {
      const delivery = yield* api.deliveries.replay({
        params: { environmentId, deliveryId: chosen.id },
        payload: {},
      });
      yield* actedOnEnvironment(environmentId);
      const next = NextCommand.forEnvironment(environmentId, yield* dh);
      return yield* show(answerOf(endpoints.replay), delivery, (reopened) =>
        Replay.accepted(reopened, next.deliveryGet(reopened.id)),
      );
    }

    // A batch at a time, until the API says none is left. Each batch
    // starts below the last one's oldest, so it ends.
    const from = yield* Paging.sinceTime(chosen.since);
    const replayed: Array<DeliveryId> = [];
    const withheld: Array<DeliveryId> = [];
    const moved: Array<DeliveryId> = [];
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
      withheld.push(...batch.withheld);
      moved.push(...batch.moved);
      before = batch.next ?? undefined;
    } while (before !== undefined);
    yield* actedOnEnvironment(environmentId);
    // Every batch, as one: what a single call would have answered had
    // there been no limit.
    yield* show(
      answerOf(endpoints.replayMatching),
      { replayed, next: null, withheld, moved },
      (all) =>
        Replay.replayedCount(
          all.replayed.length,
          all.withheld.length,
          all.moved.length,
        ),
    );
  }, sessionEnded),
).pipe(Command.withDescription("Replay a delivery, or every failed one"));

const cancel = Command.make(
  "cancel",
  {
    id: Argument.String("delivery-id").pipe(
      Argument.withDescription("Delivery ID (dlv_...)"),
      Argument.withSchema(DeliveryId),
    ),
  },
  Effect.fn(function* ({ id }) {
    const environmentId = yield* environment;
    const api = yield* client;
    const delivery = yield* api.deliveries.cancel({
      params: { environmentId, deliveryId: id },
    });
    yield* actedOnEnvironment(environmentId);
    yield* show(
      answerOf(endpoints.cancel),
      delivery,
      DeliveryFormat.summaryLine,
    );
  }, sessionEnded),
).pipe(Command.withDescription("Cancel a pending delivery"));

export const deliveries = Command.make("deliveries").pipe(
  Command.withDescription("Inspect, replay and cancel deliveries"),
  Command.withSubcommands([list, count, get, replay, cancel]),
);
