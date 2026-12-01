/**
 * The port through which use cases store and read requests. An adapter
 * implements it for one database; use cases never see which.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type Effect, type Option } from "effect";
import type { DeliveriesFilter } from "../domain/DeliveriesFilter.ts";
import type { Delivery } from "../domain/Delivery.ts";
import type { DeliveryEvent } from "../domain/DeliveryEvent.ts";
import type {
  ReceivedRequest,
  ReceivedRequestSummary,
} from "../domain/ReceivedRequest.ts";
import type { RequestId } from "../domain/RequestId.ts";
import type { VerificationFilter } from "../domain/Verification.ts";
import type { LastFailure } from "./SourceVerdicts.ts";

export class RequestRepository extends Context.Service<
  RequestRepository,
  {
    /**
     * Stores a new request, the deliveries it is owed, and the events that
     * record them. Either all of it is stored or none of it is: a request is
     * never kept without the deliveries routing gave it.
     */
    readonly add: (
      request: ReceivedRequest,
      deliveries: ReadonlyArray<Delivery>,
      events: ReadonlyArray<DeliveryEvent>,
    ) => Effect.Effect<void, PersistenceError>;

    /**
     * The newest requests first. With `before`, only requests older than that
     * one, so the last item of a page is the `before` of the next. With
     * `notBefore`, none older than that identifier. `deliveries` keeps the
     * requests with a delivery in that state, or with none at all.
     * `verification` keeps the requests with that verdict, or with none.
     */
    readonly list: (query: {
      readonly limit: number;
      readonly before: RequestId | undefined;
      readonly notBefore: RequestId | undefined;
      readonly source: string | undefined;
      readonly deliveries: DeliveriesFilter | undefined;
      readonly verification: VerificationFilter | undefined;
    }) => Effect.Effect<
      ReadonlyArray<ReceivedRequestSummary>,
      PersistenceError
    >;

    readonly findById: (
      id: RequestId,
    ) => Effect.Effect<Option.Option<ReceivedRequest>, PersistenceError>;

    /** The newest request from a source that failed verification. */
    readonly lastFailure: (
      source: string,
    ) => Effect.Effect<Option.Option<LastFailure>, PersistenceError>;
  }
>()("@durablehooks/delivery/application/RequestRepository") {}
