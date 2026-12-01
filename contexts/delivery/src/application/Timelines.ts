/**
 * The use cases that read a request's timeline (docs/timeline.md): the
 * whole of it, folded (`RequestTimeline.fold`), and one attempt whole,
 * read when a person chooses it, so a lane of many attempts stays a small
 * answer. They change nothing.
 *
 * Everything is read from the environment's own database, in one call:
 * the request's summary (never its body, of up to 5 MiB, which a timeline
 * does not show), its deliveries and their attempts, the change log's events
 * about them (`DeliveryHistory`, a hundred identifiers a statement), and
 * whether the environment is paused now. A request has at most as many
 * deliveries as routing allows a source, so this is a few reads.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, Effect, Layer, Option } from "effect";
import type { AttemptId } from "../domain/AttemptId.ts";
import type { DeliveryId } from "../domain/DeliveryId.ts";
import type { RequestId } from "../domain/RequestId.ts";
import { fold, type RequestTimeline } from "../domain/RequestTimeline.ts";
import { AttemptDetail } from "./AttemptDetail.ts";
import { AttemptNotFound } from "./AttemptNotFound.ts";
import { DeliveryHistory } from "./DeliveryHistory.ts";
import { DeliveryRepository } from "./DeliveryRepository.ts";
import { PauseRepository } from "./PauseRepository.ts";
import { RequestNotFound } from "./RequestNotFound.ts";
import { RequestRepository } from "./RequestRepository.ts";

export class Timelines extends Context.Service<
  Timelines,
  {
    /** The request's timeline: its stages, and a lane per delivery. */
    readonly read: (
      id: RequestId,
    ) => Effect.Effect<RequestTimeline, RequestNotFound | PersistenceError>;

    /** One attempt of a delivery, whole. */
    readonly attempt: (
      deliveryId: DeliveryId,
      attemptId: AttemptId,
    ) => Effect.Effect<AttemptDetail, AttemptNotFound | PersistenceError>;
  }
>()("@durablehooks/delivery/application/Timelines") {
  static readonly layer = Layer.effect(
    Timelines,
    Effect.gen(function* () {
      const requests = yield* RequestRepository;
      const deliveries = yield* DeliveryRepository;
      const history = yield* DeliveryHistory;
      const pauses = yield* PauseRepository;

      const read = Effect.fn("Timelines.read")(function* (id: RequestId) {
        yield* Effect.annotateCurrentSpan({ "durablehooks.request.id": id });
        const found = yield* requests.findSummary(id);
        if (Option.isNone(found)) {
          return yield* new RequestNotFound({ id });
        }
        const owed = yield* deliveries.ofRequest(id);
        const withAttempts = yield* Effect.forEach(owed, (delivery) =>
          Effect.map(deliveries.attemptsOf(delivery.id), (attempts) => ({
            delivery,
            attempts,
          })),
        );
        const events = yield* history.about([
          id,
          ...owed.map((delivery) => delivery.id),
        ]);
        const pausedSince = yield* pauses.pausedSince;
        return fold({
          request: found.value,
          deliveries: withAttempts,
          events,
          pausedSince: Option.getOrNull(pausedSince),
        });
      });

      const attempt = Effect.fn("Timelines.attempt")(function* (
        deliveryId: DeliveryId,
        attemptId: AttemptId,
      ) {
        yield* Effect.annotateCurrentSpan({
          "durablehooks.delivery.id": deliveryId,
          "durablehooks.attempt.id": attemptId,
        });
        const found = yield* deliveries.attempt(deliveryId, attemptId);
        if (Option.isNone(found)) {
          return yield* new AttemptNotFound({ deliveryId, id: attemptId });
        }
        return new AttemptDetail(found.value);
      });

      return Timelines.of({ read, attempt });
    }),
  );
}
