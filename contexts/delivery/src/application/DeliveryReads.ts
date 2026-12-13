/**
 * The use cases that read deliveries back: a page of them, how many are in
 * a state now, one with its attempts, and those a request was given. They change nothing, so they
 * stand apart from those that hand deliveries out and settle them
 * (`Deliveries`), from the sweep (`Sweep`) and from replays (`Replays`).
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, Effect, Layer, Option } from "effect";
import {
  type DeliveryId,
  floor as firstDeliveryIdAt,
} from "../domain/DeliveryId.ts";
import type { RequestId } from "../domain/RequestId.ts";
import {
  type CountDeliveriesQuery,
  countCap,
  type DeliveryCount,
} from "./DeliveryCount.ts";
import { DeliveryDetail } from "./DeliveryDetail.ts";
import { DeliveryNotFound } from "./DeliveryNotFound.ts";
import type { DeliveryPage, ListDeliveriesQuery } from "./DeliveryPage.ts";
import { DeliveryRepository } from "./DeliveryRepository.ts";

export class DeliveryReads extends Context.Service<
  DeliveryReads,
  {
    /** One page of deliveries, newest first. */
    readonly list: (
      query: ListDeliveriesQuery,
    ) => Effect.Effect<DeliveryPage, PersistenceError>;

    /**
     * How many deliveries the query names are in its state now, counted
     * up to `countCap`.
     */
    readonly count: (
      query: CountDeliveriesQuery,
    ) => Effect.Effect<DeliveryCount, PersistenceError>;

    /** One delivery with its attempts. */
    readonly get: (
      id: DeliveryId,
    ) => Effect.Effect<DeliveryDetail, DeliveryNotFound | PersistenceError>;

    /**
     * Every delivery a request was given, each with its attempts, in the
     * order they were created. Empty for a request routing sent nowhere
     * that no replay has since given one, and for one that does not exist.
     */
    readonly ofRequest: (
      id: RequestId,
    ) => Effect.Effect<ReadonlyArray<DeliveryDetail>, PersistenceError>;
  }
>()("@durablehooks/delivery/application/DeliveryReads") {
  static readonly layer = Layer.effect(
    DeliveryReads,
    Effect.gen(function* () {
      const deliveries = yield* DeliveryRepository;

      const list = Effect.fn("DeliveryReads.list")(function* (
        query: ListDeliveriesQuery,
      ) {
        // One more than asked for says whether another page exists.
        const rows = yield* deliveries.list({
          limit: query.limit + 1,
          before: query.before,
          // Identifiers sort by time, so "since" is a bound on them.
          notBefore: query.since ? firstDeliveryIdAt(query.since) : undefined,
          status: query.status,
          direction: query.direction,
          destination: query.destination,
        });
        const items = rows.slice(0, query.limit);
        const last = items.at(-1);
        return {
          items,
          next: rows.length > query.limit && last ? last.id : null,
        };
      });

      const count = Effect.fn("DeliveryReads.count")(function* (
        query: CountDeliveriesQuery,
      ) {
        yield* Effect.annotateCurrentSpan({
          "durablehooks.delivery.status": query.status,
        });
        // One more than the cap says whether there are more.
        const counted = yield* deliveries.count({
          limit: countCap + 1,
          // Identifiers sort by time, so "since" is a bound on them.
          notBefore: query.since ? firstDeliveryIdAt(query.since) : undefined,
          status: query.status,
          direction: query.direction,
          destination: query.destination,
        });
        return {
          count: Math.min(counted, countCap),
          more: counted > countCap,
        };
      });

      const get = Effect.fn("DeliveryReads.get")(function* (id: DeliveryId) {
        yield* Effect.annotateCurrentSpan({ "durablehooks.delivery.id": id });
        const found = yield* deliveries.findById(id);
        if (Option.isNone(found)) {
          return yield* new DeliveryNotFound({ id });
        }
        const attempts = yield* deliveries.attemptsOf(id);
        return new DeliveryDetail({ delivery: found.value, attempts });
      });

      const ofRequest = Effect.fn("DeliveryReads.ofRequest")(function* (
        id: RequestId,
      ) {
        yield* Effect.annotateCurrentSpan({ "durablehooks.request.id": id });
        const owed = yield* deliveries.ofRequest(id);
        // One per destination the request was routed or replayed to: a
        // handful.
        return yield* Effect.forEach(owed, (delivery) =>
          Effect.map(
            deliveries.attemptsOf(delivery.id),
            (attempts) => new DeliveryDetail({ delivery, attempts }),
          ),
        );
      });

      return DeliveryReads.of({ list, count, get, ofRequest });
    }),
  );
}
