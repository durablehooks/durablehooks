/**
 * The use cases for requests: receive one, list them, read one back.
 *
 * This is the only way into the delivery context for requests. Entry points
 * (the environment object, and later a local host) call it and translate its
 * typed errors into their own protocol.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { Delivery, DeliveryTarget } from "../domain/Delivery.ts";
import {
  DeliveryCreated,
  type DeliveryEvent,
  RequestReceived,
} from "../domain/DeliveryEvent.ts";
import * as DeliveryId from "../domain/DeliveryId.ts";
import { HttpMethod } from "../domain/HttpMethod.ts";
import {
  Headers,
  maxBodyBytes,
  ReceivedRequest,
  ReceivedRequestSummary,
} from "../domain/ReceivedRequest.ts";
import * as RequestId from "../domain/RequestId.ts";
import { DeliveryRepository } from "./DeliveryRepository.ts";
import { DispatchQueue } from "./DispatchQueue.ts";
import { Listeners } from "./Listeners.ts";
import { PauseRepository } from "./PauseRepository.ts";
import { RequestRepository } from "./RequestRepository.ts";
import { Wakeup } from "./Wakeup.ts";

/** One incoming webhook, as an entry point read it off the wire. */
export const IncomingRequest = Schema.Struct({
  environmentId: EnvironmentId,
  method: HttpMethod,
  path: Schema.String,
  query: Schema.String,
  headers: Headers,
  /** Not yet checked against the size limit: `receive` does that. */
  body: Schema.Uint8Array,
});
export type IncomingRequest = typeof IncomingRequest.Type;

/** An incoming webhook, with where routing says it goes. */
export const ReceiveRequestInput = Schema.Struct({
  ...IncomingRequest.fields,
  /**
   * The source the path names, or `null` when it names none. Like the
   * targets, it is the caller's reading of the request: this context keeps
   * it and never works it out.
   */
  source: Schema.NullOr(Schema.String),
  /**
   * One delivery is created for each target. The delivery context does not
   * decide where a webhook goes: its caller does.
   */
  targets: Schema.Array(DeliveryTarget),
});
export type ReceiveRequestInput = typeof ReceiveRequestInput.Type;

/** What was recorded for one incoming webhook. */
export class Received extends Schema.Class<Received>(
  "@durablehooks/delivery/Received",
)({
  request: ReceivedRequestSummary,
  /** The deliveries created for it, one per target, in the targets' order. */
  deliveries: Schema.Array(DeliveryId.DeliveryId),
}) {}

/** The largest page `list` returns, whatever the caller asks for. */
export const maxPageSize = 100;

/**
 * Which requests a list is narrowed to by what became of their deliveries:
 * those with a delivery that failed, those with one still pending, or those
 * routing sent nowhere.
 */
export const DeliveriesFilter = Schema.Literals(["failed", "pending", "none"]);
export type DeliveriesFilter = typeof DeliveriesFilter.Type;

export const ListRequestsQuery = Schema.Struct({
  limit: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: maxPageSize }),
  ),
  /** Return only requests older than this one. */
  before: Schema.optional(RequestId.RequestId),
  /** Return only requests from this source. */
  source: Schema.optional(Schema.String),
  /** Return only requests whose deliveries are in this state. */
  deliveries: Schema.optional(DeliveriesFilter),
  /** Return only requests received at or after this time. */
  since: Schema.optional(Schema.DateTimeUtc),
});
export type ListRequestsQuery = typeof ListRequestsQuery.Type;

/** How many of a request's deliveries are in each state. */
export const DeliveryCounts = Schema.Struct({
  pending: Schema.Int,
  delivered: Schema.Int,
  failed: Schema.Int,
});
export type DeliveryCounts = typeof DeliveryCounts.Type;

/**
 * A request as a list shows it: its summary, and where its deliveries
 * stand. The counts are read when the list is, because deliveries go on
 * changing after the request, which never does.
 */
export class RequestListItem extends Schema.Class<RequestListItem>(
  "@durablehooks/delivery/RequestListItem",
)({
  ...ReceivedRequestSummary.fields,
  deliveries: DeliveryCounts,
}) {}

export const RequestPage = Schema.Struct({
  items: Schema.Array(RequestListItem),
  /** Pass as `before` for the next page. `null` on the last page. */
  next: Schema.NullOr(RequestId.RequestId),
});
export type RequestPage = typeof RequestPage.Type;

/** The body is larger than a request may carry. Nothing was stored. */
export class PayloadTooLarge extends Schema.TaggedError<PayloadTooLarge>()(
  "PayloadTooLarge",
  {
    size: Schema.Int,
    limit: Schema.Int,
  },
) {}

/**
 * The environment is paused: it accepts no webhook until it is resumed.
 * Nothing was stored, so a sender that tries again later is not refused
 * then. It carries nothing: it crosses from the environment's object to
 * ingest as plain data, and nobody refused needs to know since when.
 */
export class EnvironmentPaused extends Schema.TaggedError<EnvironmentPaused>()(
  "EnvironmentPaused",
  {},
) {}

export class RequestNotFound extends Schema.TaggedError<RequestNotFound>()(
  "RequestNotFound",
  {
    id: RequestId.RequestId,
  },
) {}

const noDeliveries: DeliveryCounts = { pending: 0, delivered: 0, failed: 0 };

export class Requests extends Context.Service<
  Requests,
  {
    /**
     * Stores an incoming webhook with a delivery for each of its targets,
     * then hands the dispatcher's deliveries to the dispatch queue, and
     * nudges the machine listening if any delivery is a machine's to send.
     *
     * A paused environment refuses it with `EnvironmentPaused`, and stores
     * nothing. It succeeds once the webhook is stored. If the queue then refuses the
     * deliveries, they stay `pending`: the webhook is safe, it has not been
     * sent on yet, and `Deliveries.sweep` queues them again. A nudge that
     * goes nowhere is the same: the delivery waits, and the sweep nudges.
     */
    readonly receive: (
      input: ReceiveRequestInput,
    ) => Effect.Effect<
      Received,
      PayloadTooLarge | EnvironmentPaused | PersistenceError
    >;

    /** One page of requests, newest first. */
    readonly list: (
      query: ListRequestsQuery,
    ) => Effect.Effect<RequestPage, PersistenceError>;

    /** One request with its headers and body. */
    readonly get: (
      id: RequestId.RequestId,
    ) => Effect.Effect<ReceivedRequest, RequestNotFound | PersistenceError>;
  }
>()("@durablehooks/delivery/application/Requests") {
  static readonly layer = Layer.effect(
    Requests,
    Effect.gen(function* () {
      const repository = yield* RequestRepository;
      const deliveryRepository = yield* DeliveryRepository;
      const queue = yield* DispatchQueue;
      const listeners = yield* Listeners;
      const wakeup = yield* Wakeup;
      const pause = yield* PauseRepository;
      const random = yield* SecureRandom.SecureRandom;
      const withRandom = Effect.provideService(
        SecureRandom.SecureRandom,
        random,
      );

      const receive = Effect.fn("Requests.receive")(function* (
        input: ReceiveRequestInput,
      ) {
        const paused = yield* pause.pausedSince;
        if (Option.isSome(paused)) {
          return yield* new EnvironmentPaused({});
        }
        const size = input.body.byteLength;
        if (size > maxBodyBytes) {
          return yield* new PayloadTooLarge({ size, limit: maxBodyBytes });
        }

        const { targets, ...received } = input;
        const receivedAt = yield* DateTime.now;
        const request = new ReceivedRequest({
          ...received,
          id: yield* withRandom(RequestId.generate),
          receivedAt,
        });
        const deliveries = yield* Effect.forEach(targets, (target) =>
          Effect.map(withRandom(DeliveryId.generate), (id) =>
            Delivery.create({
              id,
              environmentId: request.environmentId,
              requestId: request.id,
              source: request.source,
              target,
              at: receivedAt,
            }),
          ),
        );
        yield* Effect.annotateCurrentSpan({
          "durablehooks.environment.id": request.environmentId,
          "durablehooks.request.id": request.id,
          "durablehooks.request.body_size": size,
          "durablehooks.request.deliveries": deliveries.length,
        });

        const events: ReadonlyArray<DeliveryEvent> = [
          RequestReceived.of(request),
          ...deliveries.map((delivery) => DeliveryCreated.of(delivery)),
        ];
        yield* repository.add(request, deliveries, events);

        // Only the dispatcher's go on the queue. A machine's delivery waits,
        // pending, for a machine to ask for it, which it is nudged to below.
        const dispatched = deliveries.filter(
          (delivery) => delivery.isDispatched,
        );
        if (dispatched.length > 0) {
          // The webhook is stored: from here on the sender must get a
          // success. A queue failure leaves the deliveries pending, and the
          // sweep queues them again when they fall due.
          yield* queue
            .enqueue(
              dispatched.map((delivery) => ({
                environmentId: delivery.environmentId,
                deliveryId: delivery.id,
              })),
            )
            .pipe(
              Effect.catch((error) =>
                Effect.logError(
                  "deliveries not queued: left to the sweep",
                  error,
                ),
              ),
            );
        }

        if (deliveries.some((delivery) => !delivery.isDispatched)) {
          // The webhook is stored, so nothing here may fail the receive;
          // whether a machine heard is the sweep's concern, not this one's.
          yield* listeners.nudge.pipe(
            Effect.catchCause((cause) =>
              Effect.logError("could not nudge the listener", cause),
            ),
          );
        }

        const [first] = deliveries;
        if (first !== undefined) {
          // All of them were created together, so they fall due together.
          if (first.dueAt !== null) {
            yield* wakeup.noLaterThan(first.dueAt);
          }
        }

        return new Received({
          request: request.summary,
          deliveries: deliveries.map((delivery) => delivery.id),
        });
      });

      const list = Effect.fn("Requests.list")(function* (
        query: ListRequestsQuery,
      ) {
        // One more than asked for says whether another page exists, without
        // a second query.
        const rows = yield* repository.list({
          limit: query.limit + 1,
          before: query.before,
          // Identifiers sort by time, so "since" is a bound on them.
          notBefore: query.since ? RequestId.floor(query.since) : undefined,
          source: query.source,
          deliveries: query.deliveries,
        });
        const page = rows.slice(0, query.limit);
        const counts = yield* deliveryRepository.countsByRequest(
          page.map((request) => request.id),
        );
        const items = page.map(
          (request) =>
            new RequestListItem({
              ...request,
              deliveries: counts.get(request.id) ?? noDeliveries,
            }),
        );
        const last = items.at(-1);
        return {
          items,
          next: rows.length > query.limit && last ? last.id : null,
        };
      });

      const get = Effect.fn("Requests.get")(function* (
        id: RequestId.RequestId,
      ) {
        yield* Effect.annotateCurrentSpan({ "durablehooks.request.id": id });
        const found = yield* repository.findById(id);
        if (Option.isNone(found)) {
          return yield* new RequestNotFound({ id });
        }
        return found.value;
      });

      return Requests.of({ receive, list, get });
    }),
  );
}
