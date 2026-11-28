/**
 * The dispatcher Worker: it takes deliveries off the queue, sends each one to
 * its destination, and reports the attempt back to the environment.
 *
 * Sending happens here, never in an environment object, because an
 * invocation may hold only six outgoing connections at once. A queue
 * consumer scales out by invocation; an object is a single thread that also
 * has to keep receiving.
 *
 * A message can arrive more than once. That is safe: an environment only
 * hands out a job for a delivery that is still pending, so a repeat finds
 * nothing to send.
 *
 * Where it may send is the stack's destination policy, read from
 * `DURABLEHOOKS_ALLOW_PRIVATE_DESTINATIONS` when the Worker is built: unset,
 * only public addresses. A value that does not read fails the Worker, so a
 * deploy with a mistyped setting fails instead of sending anywhere.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { DispatchMessage } from "@durablehooks/delivery/application/DispatchQueue";
import { DeliveryDispatch } from "@durablehooks/environment/DispatchQueueResource";
import { Environment } from "@durablehooks/environment/Environment";
import * as EnvironmentClient from "@durablehooks/environment/EnvironmentClient";
import { EnvironmentHost } from "@durablehooks/environment/EnvironmentHost";
import * as HttpSender from "@durablehooks/http/HttpSender";
import * as DestinationPolicy from "@durablehooks/routing/domain/DestinationPolicy";
import { Effect, Option, Schema, Stream } from "effect";
import { FetchHttpClient } from "effect/http";

/** Cloudflare allows an invocation six outgoing connections at once. */
const maxConcurrentSends = 6;

const decodeMessage = Schema.decodeUnknownOption(DispatchMessage);

/** Where this stack may send: public addresses only, unless this says otherwise. */
const destinationPolicy = DestinationPolicy.fromConfig(
  "DURABLEHOOKS_ALLOW_PRIVATE_DESTINATIONS",
);

export default class DispatcherWorker extends Cloudflare.Worker<DispatcherWorker>()(
  "Dispatcher",
  { main: import.meta.url },
  Effect.gen(function* () {
    const environments = yield* Environment.from(EnvironmentHost);
    const queue = yield* DeliveryDispatch;
    const policy = yield* destinationPolicy;

    const dispatch = Effect.fn("Dispatcher.dispatch")(function* (
      message: DispatchMessage,
    ) {
      yield* Effect.annotateCurrentSpan({
        "durablehooks.environment.id": message.environmentId,
        "durablehooks.delivery.id": message.deliveryId,
      });
      const environment = EnvironmentClient.make(
        environments,
        message.environmentId,
      );

      const job = yield* environment.claimDelivery(message.deliveryId);
      if (Option.isNone(job)) {
        return;
      }
      const sent = yield* HttpSender.send(job.value, policy).pipe(
        Effect.provide(FetchHttpClient.layer),
      );
      yield* environment.recordAttempt({
        deliveryId: message.deliveryId,
        ...sent,
      });
    });

    yield* Cloudflare.Queues.consumeQueueMessages(
      queue,
      { batchSize: 10, maxWaitTime: "1 second", maxRetries: 10 },
      (messages) =>
        messages.pipe(
          Stream.mapEffect(
            (message) => {
              const decoded = decodeMessage(message.body);
              if (Option.isNone(decoded)) {
                // Not one of ours and never will be: drop it.
                return Effect.logError(
                  "dropped a malformed dispatch message",
                  message.body,
                ).pipe(Effect.andThen(Effect.sync(() => message.ack())));
              }
              // Acknowledge once the attempt is recorded. If the
              // environment could not be reached, hand the message back to
              // be tried again.
              return dispatch(decoded.value).pipe(
                Effect.matchEffect({
                  onSuccess: () => Effect.sync(() => message.ack()),
                  onFailure: (error) =>
                    Effect.logError("dispatch will be retried", error).pipe(
                      Effect.andThen(Effect.sync(() => message.retry())),
                    ),
                }),
              );
            },
            { concurrency: maxConcurrentSends },
          ),
          Stream.runDrain,
        ),
    );

    return {};
  }).pipe(Effect.provide(Cloudflare.Queues.EventSourceLive)),
) {}
