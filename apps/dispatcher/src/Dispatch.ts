/**
 * What the dispatcher does with one message off the queue: claim the
 * delivery from its environment, send it, report the attempt, and then
 * acknowledge the message, or hand it back to be tried again.
 *
 * The Worker gives it the environments' calls and the sender; this decides
 * what becomes of the message, so that is tested without a queue. Each
 * message is settled on its own, whatever happens to it: a batch is acked
 * or retried message by message, so one that breaks never sends the
 * others round again, the ones already recorded included.
 *
 * - Not one of ours (it does not decode): dropped, and logged. It never
 *   will be.
 * - Nothing to claim, because the delivery is no longer pending: acked. A
 *   message can arrive more than once, and a repeat finds nothing to send.
 *   A paused environment hands nothing out either, and its sweep queues
 *   the delivery again once it is resumed.
 * - The environment was deleted (`EnvironmentGone`): acked. It has nothing
 *   to send, now or ever.
 * - Sent and recorded: acked.
 * - Sent, and the delivery no longer there to record it on
 *   (`DeliveryNotFound`): acked, and said at info. Retention deletes only
 *   settled deliveries, so this is a claim that lapsed while the job was
 *   sent, the delivery settled by another hand meanwhile and then pruned
 *   (docs/definition.md, "Retention"): there is nothing left to record it on,
 *   and sending it again would deliver it twice.
 * - Its URL is one this deployment does not send to (`refuse`, on the
 *   hosted service an address that is not public): not sent, and recorded
 *   as an `Unreachable` attempt that says why (`notSent`, which the
 *   meters count as nothing sent), then acked. Routing is
 *   checked when it is applied, but routing stored before that, or under
 *   another setting, can still name such a URL. The delivery is retried on
 *   its schedule like any failed attempt, and since its URL follows
 *   routing at each hand-out, a retry after routing is put right goes
 *   where routing points then.
 * - The delivery could not be signed (`SigningUnavailable`): nothing was
 *   claimed, so it is retried like any failure. The sweep queues it too
 *   once it falls due, and nothing was sent unsigned.
 * - The environment could not be reached, or anything else failed or
 *   broke: retried. The queue sends it again, and the claim it may have
 *   made lapses before then (`claimLease`).
 */
import type { DispatchJob } from "@durablehooks/delivery/application/DispatchJob";
import { DispatchMessage } from "@durablehooks/delivery/application/DispatchQueue";
import type { RecordAttemptInput } from "@durablehooks/delivery/application/RecordAttemptInput";
import { Unreachable } from "@durablehooks/delivery/domain/Attempt";
import { notSent } from "@durablehooks/delivery/domain/Delivery";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { DeliveryNotFound } from "@durablehooks/delivery/application/DeliveryNotFound";
import { EnvironmentGone } from "@durablehooks/environment/EnvironmentRpc";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime, Effect, Option, Schema } from "effect";

/** A message as the queue hands it over. */
export interface Message {
  readonly body: unknown;
  readonly ack: () => void;
  readonly retry: () => void;
}

/**
 * The two calls the dispatcher makes of an environment, each with errors
 * of its own (`E` claiming, `EA` recording).
 */
export interface Environment<E, R, EA = E> {
  /** The job to send, or `None` when the delivery is not pending. */
  readonly claimDelivery: (
    id: DeliveryId,
  ) => Effect.Effect<Option.Option<DispatchJob>, E, R>;
  readonly recordAttempt: (
    input: RecordAttemptInput,
  ) => Effect.Effect<unknown, EA, R>;
}

const decodeMessage = Schema.decodeUnknownOption(DispatchMessage);
const isGone = Schema.is(EnvironmentGone);
const isNotFound = Schema.is(DeliveryNotFound);

export const make = <E, R, ES, RS, EA = E>(options: {
  readonly environment: (id: EnvironmentId) => Environment<E, R, EA>;
  /** Sends a job, and says what came of it. */
  readonly send: (
    job: DispatchJob,
    environmentId: EnvironmentId,
  ) => Effect.Effect<
    Omit<RecordAttemptInput, "deliveryId" | "claimId">,
    ES,
    RS
  >;
  /**
   * Why a URL is not sent to, or `None` when it may be. Asked of each job
   * before `send`, which is never called for one refused.
   */
  readonly refuse: (url: string) => Option.Option<string>;
}) => {
  /** The attempt a refused job is recorded as: no time, nothing sent. */
  const refused = Effect.fn("Dispatcher.refused")(function* (why: string) {
    yield* Effect.annotateCurrentSpan({
      "durablehooks.destination.refused": true,
      "durablehooks.attempt.outcome": "Unreachable",
    });
    return {
      startedAt: yield* DateTime.now,
      durationMillis: 0,
      outcome: new Unreachable({ reason: notSent(why) }),
    } satisfies Omit<RecordAttemptInput, "deliveryId" | "claimId">;
  });

  const dispatch = Effect.fn("Dispatcher.dispatch")(function* (
    message: DispatchMessage,
  ) {
    yield* Effect.annotateCurrentSpan({
      "durablehooks.environment.id": message.environmentId,
      "durablehooks.delivery.id": message.deliveryId,
    });
    const environment = options.environment(message.environmentId);
    // A deleted environment has nothing to send, now or ever.
    const job = yield* environment
      .claimDelivery(message.deliveryId)
      .pipe(
        Effect.catchIf(isGone, () =>
          Effect.succeed(Option.none<DispatchJob>()),
        ),
      );
    if (Option.isNone(job)) {
      return;
    }
    const sent = yield* Option.match(options.refuse(job.value.url), {
      onSome: refused,
      onNone: () => options.send(job.value, message.environmentId),
    });
    yield* environment
      .recordAttempt({
        ...sent,
        deliveryId: message.deliveryId,
        claimId: job.value.claimId,
      })
      .pipe(
        Effect.catchIf(isNotFound, () =>
          Effect.logInfo(
            "attempt not recorded: the delivery is no longer there",
          ),
        ),
      );
  });

  /** Settles one message: acked or retried, never left to the batch. */
  return (message: Message) => {
    const decoded = decodeMessage(message.body);
    if (Option.isNone(decoded)) {
      return Effect.logError(
        "dropped a malformed dispatch message",
        message.body,
      ).pipe(Effect.andThen(Effect.sync(() => message.ack())));
    }
    return dispatch(decoded.value).pipe(
      Effect.matchCauseEffect({
        onSuccess: () => Effect.sync(() => message.ack()),
        onFailure: (cause) =>
          Effect.logError("dispatch will be retried", cause).pipe(
            Effect.andThen(Effect.sync(() => message.retry())),
          ),
      }),
    );
  };
};
