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
import { noDeliveries } from "../domain/DeliveryCounts.ts";
import {
  DeliveryCreated,
  type DeliveryEvent,
  RequestReceived,
} from "../domain/DeliveryEvent.ts";
import * as DeliveryId from "../domain/DeliveryId.ts";
import * as EventType from "../domain/EventType.ts";
import type { FieldValues } from "../domain/FieldPath.ts";
import { HttpMethod } from "../domain/HttpMethod.ts";
import {
  Headers,
  maxBodyBytes,
  ReceivedRequest,
  ReceivedRequestSummary,
} from "../domain/ReceivedRequest.ts";
import * as RequestId from "../domain/RequestId.ts";
import { isHeld, Verification } from "../domain/Verification.ts";
import * as Announce from "./Announce.ts";
import { DeliveryRepository } from "./DeliveryRepository.ts";
import { EnvironmentPaused } from "./EnvironmentPaused.ts";
import { PauseRepository } from "./PauseRepository.ts";
import { RequestNotFound } from "./RequestNotFound.ts";
import {
  type ListRequestsQuery,
  RequestListItem,
  type RequestPage,
} from "./RequestPage.ts";
import { RequestRepository } from "./RequestRepository.ts";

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
   * decide where a webhook goes: its caller does. A held request is given
   * none, whatever this says.
   */
  targets: Schema.Array(DeliveryTarget),
  /**
   * The verdict on who sent it, or `null` when its source does not verify.
   * Like the source, the caller's reading: this context keeps it, and acts
   * on it only to hold back a request that failed under `enforce`.
   */
  verification: Schema.NullOr(Verification),
  /** Whether it is a test event, sent by Durablehooks rather than a sender. */
  test: Schema.Boolean,
  /**
   * When it was received, if the caller read the moment to check a
   * signature against it, so the request is stored with the moment its
   * verdict was reached at. Absent: now.
   */
  receivedAt: Schema.optionalKey(Schema.DateTimeUtc),
});
export type ReceiveRequestInput = typeof ReceiveRequestInput.Type;

/**
 * What was recorded for one incoming webhook. The request's summary says
 * its verdict, and `held` whether it was held back, so the entry point can
 * answer the sender.
 */
export class Received extends Schema.Class<Received>(
  "@durablehooks/delivery/Received",
)({
  request: ReceivedRequestSummary,
  /**
   * The deliveries created for it, one per target, in the targets' order.
   * None for a held request.
   */
  deliveries: Schema.Array(DeliveryId.DeliveryId),
}) {
  /** Failed verification under `enforce`: stored, and given no delivery. */
  get held(): boolean {
    return this.request.held;
  }
}

/** The body is larger than a request may carry. Nothing was stored. */
export class PayloadTooLarge extends Schema.TaggedError<PayloadTooLarge>()(
  "PayloadTooLarge",
  {
    size: Schema.Int,
    limit: Schema.Int,
  },
) {}

export class Requests extends Context.Service<
  Requests,
  {
    /**
     * Stores an incoming webhook with a delivery for each of its targets,
     * then hands the dispatcher's deliveries to the dispatch queue, and
     * nudges the machine listening if any delivery is a machine's to send.
     *
     * It is stored with its verdict. A held one (failed under `enforce`)
     * is stored and given no delivery, whatever its targets: nothing is
     * delivered round a failed check.
     *
     * A paused environment (`PauseRepository`) refuses it with
     * `EnvironmentPaused`, and stores nothing.
     *
     * It succeeds once the webhook is stored. If the queue then refuses the
     * deliveries, they stay `pending`: the webhook is safe, it has not been
     * sent on yet, and the sweep (`Sweep`) queues them again. A nudge that
     * goes nowhere is the same: the delivery waits, and the sweep nudges.
     */
    readonly receive: (
      input: ReceiveRequestInput,
    ) => Effect.Effect<
      Received,
      PayloadTooLarge | EnvironmentPaused | PersistenceError
    >;

    /**
     * Whether a webhook would be taken now: `EnvironmentPaused` while the
     * environment is paused, as `receive` would refuse it. For a caller
     * with work to do before `receive` (checking a signature, which
     * decrypts the source's secrets), so a paused environment refuses
     * first and does none of it. `receive` still checks for itself.
     */
    readonly accepting: Effect.Effect<
      void,
      EnvironmentPaused | PersistenceError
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
      const pauses = yield* PauseRepository;
      const announce = yield* Announce.make;
      const random = yield* SecureRandom.SecureRandom;
      const withRandom = Effect.provideService(
        SecureRandom.SecureRandom,
        random,
      );

      const accepting = Effect.gen(function* () {
        if (Option.isSome(yield* pauses.pausedSince)) {
          return yield* new EnvironmentPaused({});
        }
      });

      const receive = Effect.fn("Requests.receive")(function* (
        input: ReceiveRequestInput,
      ) {
        yield* accepting;
        const size = input.body.byteLength;
        if (size > maxBodyBytes) {
          return yield* new PayloadTooLarge({ size, limit: maxBodyBytes });
        }

        const { targets, receivedAt: given, ...received } = input;
        const receivedAt = given ?? (yield* DateTime.now);
        const request = new ReceivedRequest({
          ...received,
          id: yield* withRandom(RequestId.generate),
          receivedAt,
          // Read once, here, where every request is made: a sender's, a
          // test event's, and so a held one released later too.
          eventType: EventType.read(received.headers, received.body),
        });
        // Held: stored, and sent nowhere, whatever the caller routed it to.
        const owed = isHeld(request.verification) ? [] : targets;
        const deliveries = yield* Effect.forEach(owed, (target) =>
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
          "durablehooks.request.verification":
            request.verification?.status ?? "none",
          "durablehooks.request.held": request.held,
        });

        const events: ReadonlyArray<DeliveryEvent> = [
          RequestReceived.of(request),
          ...deliveries.map((delivery) => DeliveryCreated.of(delivery)),
        ];
        yield* repository.add(request, deliveries, events);

        // The webhook is stored: from here on the sender must get a
        // success, so nothing that tells the senders may fail it.
        yield* announce(deliveries);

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
          // Identifiers sort by time, so "since" is a bound on them; and
          // on when each was received, which is what it means.
          notBefore: query.since ? RequestId.floor(query.since) : undefined,
          receivedSince: query.since,
          source: query.source,
          deliveries: query.deliveries,
          verification: query.verification,
        });
        const page = rows.slice(0, query.limit);
        const ids = page.map((request) => request.id);
        const counts = yield* deliveryRepository.countsByRequest(ids);
        // The columns asked for, read from the bodies of this page's rows
        // only, never the one read past it.
        const paths = query.fields ?? [];
        const values =
          paths.length === 0 || ids.length === 0
            ? new Map<RequestId.RequestId, FieldValues>()
            : yield* repository.fields(ids, paths);
        const items = page.map(
          (request) =>
            new RequestListItem({
              ...request,
              deliveries: counts.get(request.id) ?? noDeliveries,
              fields:
                paths.length === 0
                  ? {}
                  : (values.get(request.id) ??
                    Object.fromEntries(paths.map((path) => [path, null]))),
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

      return Requests.of({
        receive,
        accepting: accepting.pipe(Effect.withSpan("Requests.accepting")),
        list,
        get,
      });
    }),
  );
}
