/**
 * What the alerter does with each message off the alerts queue: read the
 * alert, send it (`AlertDelivery`), then acknowledge the message or hand
 * it back to be tried again later. The Worker gives it the sending; this
 * decides what becomes of each message, so that is tested without a queue.
 *
 * Each message is one alert by one channel, settled on its own (five of a
 * batch at once): a webhook
 * that is down never sends the mail round again, nor one tenant's alert
 * another's.
 *
 * - Not an alert (it does not decode): our own wire format, so a bug;
 *   logged as an error and acked.
 * - Sent, or nothing to send (the webhook removed, no members, no mail on
 *   this deployment, the environment gone): acked.
 * - Refused for good (`Refused`: a 4xx, an address the deployment does
 *   not post to): logged at warning level and acked. It is the tenant's
 *   to put right, not whoever runs the service's, so never an error.
 * - Not sent now (`NotSentNow`), or anything else failed: retried, after
 *   `retryDelaySeconds`; out of tries, logged at warning level and acked.
 *
 * The numbers: an alert is news for an hour, not a day. Each try waits
 * twice as long as the one before: 15 s, 30 s, 1, 2 and 4 minutes, so five
 * retries (`maxRetries`, which is also the consumer's setting) give up
 * about eight minutes after the first. The queue has no dead-letter queue.
 */
import { AlertDelivery } from "@durablehooks/alerts/application/AlertDelivery";
import { AlertQueueMessage } from "@durablehooks/environment/AlertQueueResource";
import { Cause, Effect, Option, Result, Schema } from "effect";

/** A message as the queue hands it over. */
export interface Message {
  /** The queue's identifier of the message. */
  readonly id: string;
  readonly body: unknown;
  /** How many times it has been delivered, this time included: from 1. */
  readonly attempts: number;
  readonly ack: () => void;
  readonly retry: (options: { readonly delaySeconds: number }) => void;
}

/** How many times a message is tried again after its first delivery. */
export const maxRetries = 5;

/** The first wait before a message is tried again. */
const firstDelaySeconds = 15;

/** How long to wait before the next try, after the `attempts`-th failed. */
export const retryDelaySeconds = (attempts: number): number =>
  firstDelaySeconds * 2 ** Math.max(attempts - 1, 0);

const decodeAlert = Schema.decodeUnknownResult(AlertQueueMessage);

/** Handles one message: never fails, and always acks or retries it. */
export const make = (deliver: AlertDelivery["Service"]["deliver"]) =>
  Effect.fn("Alerter.message")(function* (message: Message) {
    yield* Effect.annotateCurrentSpan({
      "durablehooks.alert.message": message.id,
      "durablehooks.alert.attempts": message.attempts,
    });
    const decoded = decodeAlert(message.body);
    if (Result.isFailure(decoded)) {
      yield* Effect.logError(
        "a message on the alerts queue is not an alert; it is dropped",
      ).pipe(
        Effect.annotateLogs({
          "durablehooks.alert.message": message.id,
          "durablehooks.alert.reason": decoded.failure.message,
        }),
      );
      message.ack();
      return;
    }
    const alert = decoded.success;
    const annotations = {
      "durablehooks.alert.id": alert.id,
      "durablehooks.alert.channel": alert.channel,
      "durablehooks.environment.id": alert.environmentId,
    };
    yield* deliver(alert).pipe(
      Effect.matchCauseEffect({
        onSuccess: () => Effect.sync(() => message.ack()),
        onFailure: (cause) => {
          const failure = Cause.findErrorOption(cause);
          const reason = Option.match(failure, {
            onNone: () => Cause.pretty(cause),
            onSome: (error) => error.reason,
          });
          if (Option.isSome(failure) && failure.value._tag === "Refused") {
            return Effect.logWarning(
              `an alert was refused (${reason}); it is dropped`,
            ).pipe(
              Effect.annotateLogs(annotations),
              Effect.andThen(Effect.sync(() => message.ack())),
            );
          }
          if (message.attempts > maxRetries) {
            return Effect.logWarning(
              `an alert could not be sent in ${message.attempts} tries (${reason}); it is dropped`,
            ).pipe(
              Effect.annotateLogs(annotations),
              Effect.andThen(Effect.sync(() => message.ack())),
            );
          }
          return Effect.logWarning(
            `an alert could not be sent (${reason}); it will be tried again`,
          ).pipe(
            Effect.annotateLogs(annotations),
            Effect.andThen(
              Effect.sync(() =>
                message.retry({
                  delaySeconds: retryDelaySeconds(message.attempts),
                }),
              ),
            ),
          );
        },
      }),
    );
  });

/** Handles a batch, each message on its own. */
export const makeBatch = (deliver: AlertDelivery["Service"]["deliver"]) => {
  const handle = make(deliver);
  return (messages: Iterable<Message>) =>
    Effect.forEach(messages, handle, { concurrency: 5, discard: true });
};
