/**
 * A bulk replay: which deliveries it reopens, and what one call of it
 * reopened. In its own module so the API and its clients can name it
 * without loading `Replays`, which does it.
 */
import { Effect, Schema } from "effect";
import { DeliveryId } from "../domain/DeliveryId.ts";

/**
 * The most deliveries one bulk replay reopens. More are reopened by the
 * calls that follow, each given the last one's `next`. It is also the most
 * messages a queue accepts in one batch.
 */
export const replayBatchSize = 100;

/**
 * Which deliveries a bulk replay reopens. Only failed ones, for now: the
 * status is named, so another may be allowed later without changing what a
 * client that names `failed` is given.
 */
export const ReplayDeliveriesQuery = Schema.Struct({
  status: Schema.Literal("failed"),
  /** Only deliveries to this destination. */
  destination: Schema.optional(Schema.String),
  /** Only deliveries created at or after this time. */
  since: Schema.optional(Schema.DateTimeUtc),
  /** Only deliveries older than this one: the `next` of the call before. */
  before: Schema.optional(DeliveryId),
});
export type ReplayDeliveriesQuery = typeof ReplayDeliveriesQuery.Type;

/** What one call of a bulk replay reopened. */
export const ReplayedBatch = Schema.Struct({
  /** The deliveries reopened, newest first. */
  replayed: Schema.Array(DeliveryId),
  /**
   * Pass as `before` for the next batch. `null` when no delivery the query
   * names is left. A delivery reopened leaves the failed set, so the next
   * batch is found by identifier, not by counting.
   */
  next: Schema.NullOr(DeliveryId),
  /**
   * The failed deliveries the batch left alone because their requests'
   * source now enforces verification and they were never verified
   * (`ReplayConditions.ts`). They stay failed. Absent from an older
   * server's answer, which reads as none.
   */
  withheld: Schema.Array(DeliveryId).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([])),
  ),
  /**
   * The failed deliveries the batch left alone because they would not go
   * where routing points their destination now: routing removed it, or
   * moved it to the other sender (`DestinationMoved`), so a replay would
   * reach their old address. They stay failed. Absent from an older
   * server's answer, which reads as none.
   */
  moved: Schema.Array(DeliveryId).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([])),
  ),
});
export type ReplayedBatch = typeof ReplayedBatch.Type;
