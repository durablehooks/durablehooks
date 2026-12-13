/**
 * The port through which use cases store and read requests. An adapter
 * implements it for one database; use cases never see which.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Effect, type Option } from "effect";
import type { RequestOrigin } from "../domain/RequestOrigin.ts";
import type { DeliveriesFilter } from "../domain/DeliveriesFilter.ts";
import type { ClaimId } from "../domain/ClaimId.ts";
import type { DeliveryId } from "../domain/DeliveryId.ts";
import type { Delivery } from "../domain/Delivery.ts";
import type { DeliveryEvent } from "../domain/DeliveryEvent.ts";
import type { FieldPath, FieldValues } from "../domain/FieldPath.ts";
import type {
  ReceivedRequest,
  ReceivedRequestSummary,
} from "../domain/ReceivedRequest.ts";
import type { RequestId } from "../domain/RequestId.ts";
import type { Cutoffs } from "../domain/Retention.ts";
import type { SearchTerms } from "../domain/SearchQuery.ts";
import type {
  Verification,
  VerificationFilter,
} from "../domain/Verification.ts";
import type { LastFailure } from "./SourceVerdicts.ts";

/** A route may publish only while it owns the incoming delivery. */
export interface PublicationClaim {
  readonly parent: RequestId;
  readonly deliveryId: DeliveryId;
  readonly claimId: ClaimId;
  /** Targets covered only by this authority, never by the alternate key. */
  readonly exclusive: readonly string[];
}

/** Two authorities may share subscribers for one logical event. */
export interface PriorPublication {
  readonly key: string;
  readonly parent: RequestId;
}

export class RequestRepository extends Context.Service<
  RequestRepository,
  {
    /** Read an already committed publication without admitting a new one. */
    readonly publication: (
      key: string,
      prior?: PriorPublication,
    ) => Effect.Effect<
      | {
          readonly request: ReceivedRequest;
          readonly deliveries: ReadonlyArray<DeliveryId>;
        }
      | undefined,
      PersistenceError
    >;
    /**
     * Stores a new request, the deliveries it is owed, and the events that
     * record them. Either all of it is stored or none of it is: a request is
     * never kept without the deliveries routing gave it.
     */
    readonly add: (
      request: ReceivedRequest,
      deliveries: ReadonlyArray<Delivery>,
      events: ReadonlyArray<DeliveryEvent>,
      publishKey?: string,
      prior?: PriorPublication,
      claim?: PublicationClaim,
    ) => Effect.Effect<
      | "lost"
      | {
          readonly inserted: ReadonlyArray<Delivery>;
          readonly sharedConflict: boolean;
        }
      | {
          readonly request: ReceivedRequest;
          readonly deliveries: ReadonlyArray<DeliveryId>;
        },
      PersistenceError
    >;

    /**
     * The newest requests first. With `before`, only requests older than that
     * one, so the last item of a page is the `before` of the next. With
     * `notBefore`, none older than that identifier, and with
     * `receivedSince`, none received before that moment (an identifier is
     * made once a request is stored, a little after it was received, so
     * the two together bound "since" by the index and keep it exact).
     * `deliveries` keeps the
     * requests with a delivery in that state, or with none at all.
     * `verification` keeps the requests with that verdict, or with none.
     */
    readonly list: (query: {
      readonly limit: number;
      readonly before: RequestId | undefined;
      readonly notBefore: RequestId | undefined;
      readonly receivedSince?: DateTime.Utc | undefined;
      readonly source: string | undefined;
      readonly origin?: RequestOrigin | undefined;
      readonly deliveries: DeliveriesFilter | undefined;
      readonly verification: VerificationFilter | undefined;
    }) => Effect.Effect<
      ReadonlyArray<ReceivedRequestSummary>,
      PersistenceError
    >;

    /**
     * The value at each of `paths` in the JSON body of each of `requests`
     * (`FieldPath.ts`): compact JSON text, cut to 200 characters, `null`
     * where there is nothing or the body is not JSON. For one page of a
     * list, so the bodies are read where they are stored and never
     * brought out whole.
     */
    readonly fields: (
      requests: ReadonlyArray<RequestId>,
      paths: ReadonlyArray<FieldPath>,
    ) => Effect.Effect<ReadonlyMap<RequestId, FieldValues>, PersistenceError>;

    /**
     * Which of `requests` every term of a search matches (`SearchQuery.ts`),
     * read where the bodies are stored: of each body, its first
     * `bodyBytes` as text, and its fields only when it is no larger. For a
     * bounded handful of requests at a time, never a whole list.
     */
    readonly matching: (
      requests: ReadonlyArray<RequestId>,
      terms: SearchTerms,
    ) => Effect.Effect<ReadonlySet<RequestId>, PersistenceError>;

    readonly findById: (
      id: RequestId,
    ) => Effect.Effect<Option.Option<ReceivedRequest>, PersistenceError>;

    /**
     * One request without its headers and body, as a list shows it: for a
     * read that needs only what it is (a timeline), never a body of up to
     * 5 MiB it would not use.
     */
    readonly findSummary: (
      id: RequestId,
    ) => Effect.Effect<Option.Option<ReceivedRequestSummary>, PersistenceError>;

    /** The newest request from a source that failed verification. */
    readonly lastFailure: (
      source: string,
    ) => Effect.Effect<Option.Option<LastFailure>, PersistenceError>;

    /**
     * The held requests (failed under `enforce`), newest first, no more
     * than `limit`: older than `before`, and from `source`, when given.
     */
    readonly held: (query: {
      readonly limit: number;
      readonly before: RequestId | undefined;
      readonly source: string | undefined;
    }) => Effect.Effect<ReadonlyArray<RequestId>, PersistenceError>;

    /**
     * How many requests from `source` are held now, but no more than
     * `limit`: the count stops there, never reading on.
     */
    readonly heldCount: (query: {
      readonly source: string;
      readonly limit: number;
    }) => Effect.Effect<number, PersistenceError>;

    /**
     * Stores what checking a held request again reached: its verdict now,
     * the deliveries it is given (none if it is still held), and the events
     * that record them, at `at`. Only over a request still held: one that
     * is not any more (another check released it meanwhile) is left as it
     * is, nothing is stored, and the answer is `false`. A request released
     * is counted then, as one stored and not held is when it arrives (its
     * usage; a test event's is not counted). Either all of it is stored or
     * none of it is.
     */
    readonly recheck: (input: {
      readonly request: ReceivedRequestSummary;
      readonly verification: Verification | null;
      readonly deliveries: ReadonlyArray<Delivery>;
      readonly events: ReadonlyArray<DeliveryEvent>;
      readonly at: DateTime.Utc;
    }) => Effect.Effect<boolean, PersistenceError>;

    /**
     * Deletes the oldest requests that have aged out (`Retention.ts`):
     * received at or before `cutoffs.all`, or held and received at or
     * before `cutoffs.held`, with no pending delivery. Each goes whole, in one
     * transaction: its row, its deliveries, their attempts, the change
     * log's rows whose subject is the request or one of its deliveries,
     * and the rows a live issue keeps of which deliveries it counted. No
     * more than `limit` requests; nothing is logged or counted for it.
     */
    readonly prune: (
      cutoffs: Cutoffs,
      limit: number,
    ) => Effect.Effect<
      { readonly requests: number; readonly deliveries: number },
      PersistenceError
    >;

    /**
     * What is left to age out, at these cutoffs: whether any request has
     * aged out and could be pruned now (`prunable`), whether any has aged
     * out and waits on a pending delivery (`waiting`), and when the oldest
     * request, and the oldest held one, not yet aged out were received.
     */
    readonly remaining: (cutoffs: Cutoffs) => Effect.Effect<
      {
        readonly prunable: boolean;
        readonly waiting: boolean;
        readonly oldest: DateTime.Utc | null;
        readonly oldestHeld: DateTime.Utc | null;
      },
      PersistenceError
    >;
  }
>()("@durablehooks/delivery/application/RequestRepository") {}
