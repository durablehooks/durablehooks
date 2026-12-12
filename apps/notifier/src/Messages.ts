/**
 * What the notifier does with one message off the notices queue: read the
 * notice, announce it (`Announcer`: look up, word, post), and then
 * acknowledge the message, or hand it back to be tried again later.
 *
 * The Worker gives it the announcer; this decides what becomes of each
 * message, so that is tested without a queue. Each message is settled on
 * its own, as the dispatcher settles its own: one notice Slack will not
 * take now never sends the others round again, the ones already posted
 * included, which would post them twice.
 *
 * - Not a notice (it does not decode): logged as an error and acked. It is
 *   our own wire format, so this is a bug, but a notice is never worth a
 *   message that comes round for ever.
 * - Posted, or refused by Slack for good (the announcer logs that): acked.
 * - Slack could not take it now (`SlackUnavailable`), or anything else
 *   failed or broke: retried, after `retryDelaySeconds`.
 * - Out of tries: logged as an error and acked, which is the end of it.
 *
 * A batch (`makeBatch`) takes the errors the tail handler saw together,
 * and every other notice one at a time, as above. Once Slack has asked to
 * be left alone for a while (a 429 with `Retry-After`), the remaining Slack
 * posts are handed back unasked, after at least that long: Slack would
 * answer each the same, and each answer would spend one of its tries.
 *
 * The numbers. Slack's Web API is down, or limiting a channel,
 * for minutes at a time, and now and then for an hour. Each try waits
 * twice as long as the one before, from 15 seconds to at most 15 minutes,
 * and never less than a 429's `Retry-After`, which Slack means as the
 * wait before asking again (held only to the queue's longest delay, 24
 * hours): 15 s, 30 s, 1, 2, 4 and 8 minutes, then 15 minutes four times. Ten retries (`maxRetries`, which
 * is also the consumer's setting) is about an hour and a quarter in all:
 * long enough to ride out most of Slack's incidents, short enough that a
 * notice that does arrive is still news. A notice is not worth keeping
 * past that, so the queue has no dead-letter queue.
 */
import { SlackUnavailable } from "@durablehooks/notices/application/Slack";
import {
  type ErrorGroup,
  merged,
} from "@durablehooks/notices/domain/ErrorGroups";
import type { ErrorsSeen } from "@durablehooks/notices/domain/Notice";
import { NoticeMessage } from "@durablehooks/notices-queue/NoticeQueueResource";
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
export const maxRetries = 10;

/** The shortest and the longest wait of our own before a message is tried again. */
const firstDelaySeconds = 15;
const longestDelaySeconds = 15 * 60;

/**
 * The longest delay Cloudflare Queues takes for a retry: 24 hours
 * (developers.cloudflare.com/queues/configuration/batching-retries). A
 * longer one is refused, so even Slack's `Retry-After` is held to it.
 */
export const queueLongestDelaySeconds = 24 * 60 * 60;

/**
 * How long to wait before the next try, after the `attempts`-th failed:
 * twice the last wait, from 15 seconds to 15 minutes, and never less than
 * Slack asked for, however long that is (up to the queue's longest).
 */
export const retryDelaySeconds = (
  attempts: number,
  retryAfterSeconds: number | null,
): number =>
  Math.min(
    Math.max(
      Math.min(
        firstDelaySeconds * 2 ** Math.max(attempts - 1, 0),
        longestDelaySeconds,
      ),
      retryAfterSeconds ?? 0,
    ),
    queueLongestDelaySeconds,
  );

const decodeNotice = Schema.decodeUnknownResult(NoticeMessage);

const isUnavailable = Schema.is(SlackUnavailable);

/** What Slack asked for, if the failure was Slack's and it asked. */
const retryAfterOf = (cause: Cause.Cause<unknown>): number | null =>
  Option.match(Cause.findErrorOption(cause), {
    onNone: () => null,
    onSome: (error) => (isUnavailable(error) ? error.retryAfterSeconds : null),
  });

/** The failure, if it was Slack asking to be left alone for a while. */
const askedToWait = (
  cause: Cause.Cause<unknown>,
): Cause.Cause<unknown> | null => (retryAfterOf(cause) === null ? null : cause);

/** Acks a message or hands it back, after `what` failed with `cause`. */
const failed = (
  message: Message,
  what: string,
  kind: string,
  cause: Cause.Cause<unknown>,
) =>
  message.attempts > maxRetries
    ? Effect.logError(
        `${what} could not be posted in ${message.attempts} tries; it is dropped`,
        cause,
      ).pipe(
        Effect.annotateLogs("durablehooks.notice.kind", kind),
        Effect.andThen(Effect.sync(() => message.ack())),
      )
    : Effect.logWarning(
        `${what} could not be posted; it will be tried again`,
        cause,
      ).pipe(
        Effect.annotateLogs("durablehooks.notice.kind", kind),
        Effect.andThen(
          Effect.sync(() =>
            message.retry({
              delaySeconds: retryDelaySeconds(
                message.attempts,
                retryAfterOf(cause),
              ),
            }),
          ),
        ),
      );

/** The notice a message carries, or null when it is none (logged, acked). */
const noticeOf = (message: Message) =>
  Effect.gen(function* () {
    const decoded = decodeNotice(message.body);
    if (Result.isSuccess(decoded)) {
      return decoded.success;
    }
    yield* Effect.logError(
      "a message on the notices queue is not a notice; it is dropped",
    ).pipe(
      Effect.annotateLogs({
        "durablehooks.notice.message": message.id,
        // Schema diagnostics may include the raw message or a cleanup ticket.
        "durablehooks.notice.reason": "Invalid notice payload",
      }),
    );
    message.ack();
    return null;
  });

/**
 * Handles one message, and says whether Slack asked to be left alone for a
 * while: the failure that asked, or null.
 */
export const make = <E>(options: {
  /** Looks up, words and posts a notice: `Announcer.announce`. */
  readonly announce: (notice: NoticeMessage) => Effect.Effect<void, E>;
}) => {
  const handle = Effect.fn("Notifier.message")(function* (
    message: Message,
  ): Effect.fn.Return<Cause.Cause<unknown> | null> {
    yield* Effect.annotateCurrentSpan({
      "durablehooks.notice.message": message.id,
      "durablehooks.notice.attempts": message.attempts,
    });
    const notice = yield* noticeOf(message);
    if (notice === null) {
      return null;
    }
    return yield* options.announce(notice).pipe(
      Effect.matchCauseEffect({
        onSuccess: () =>
          Effect.sync(() => {
            message.ack();
            return null;
          }),
        onFailure: (cause) =>
          failed(message, "a notice", notice._tag, cause).pipe(
            Effect.as(askedToWait(cause)),
          ),
      }),
    );
  });
  return handle;
};

/** What is held back once Slack has asked to wait, as `failed` says it. */
const heldBack = "held back while Slack asks to wait,";

/**
 * What the notifier does with a batch off the queue: every notice but the
 * errors the tail handler saw is handled on its own, as `make` does. The
 * errors (`ErrorsSeen`) are taken together: their groups merged into one
 * list (`ErrorGroups.merged`), so a flood of new errors across the batch is
 * one message, and given to `seen` (`ErrorAlerts.seen`) once. They are
 * acknowledged, or handed back, together: `seen` gives up what it claimed
 * when it fails, so the batch's next delivery says it.
 *
 * Once a notice's post is answered with a 429 and `Retry-After`, every
 * subsequent Slack post in the batch, the errors included, is handed back
 * without asking Slack, after at least as long as it asked (`failed`, with
 * that answer): asked now, each would be refused the same and spend a try.
 * A message not a notice is still dropped at once.
 */
export const makeBatch = <E, F>(options: {
  readonly announce: (notice: NoticeMessage) => Effect.Effect<void, E>;
  readonly seen: (
    groups: ReadonlyArray<ErrorGroup>,
  ) => Effect.Effect<unknown, F>;
}) => {
  const handle = make({ announce: options.announce });
  return Effect.fn("Notifier.batch")(function* (
    messages: ReadonlyArray<Message>,
  ) {
    const errors: Array<{
      readonly message: Message;
      readonly notice: ErrorsSeen;
    }> = [];
    let waiting: Cause.Cause<unknown> | null = null;
    for (const message of messages) {
      const decoded = decodeNotice(message.body);
      if (Result.isSuccess(decoded) && decoded.success._tag === "ErrorsSeen") {
        errors.push({ message, notice: decoded.success });
      } else if (
        Result.isSuccess(decoded) &&
        decoded.success._tag === "RetireDeploy"
      ) {
        // This only touches D1. Preserve any wait for subsequent Slack posts.
        yield* handle(message);
      } else if (waiting === null) {
        waiting = yield* handle(message);
      } else if (Result.isSuccess(decoded)) {
        yield* failed(
          message,
          `a notice ${heldBack}`,
          decoded.success._tag,
          waiting,
        );
      } else {
        yield* noticeOf(message);
      }
    }
    if (errors.length === 0) {
      return;
    }
    if (waiting !== null) {
      const cause = waiting;
      yield* Effect.forEach(
        errors,
        ({ message }) =>
          failed(message, `errors seen ${heldBack}`, "ErrorsSeen", cause),
        { discard: true },
      );
      return;
    }
    const groups = merged(errors.flatMap(({ notice }) => notice.groups));
    yield* Effect.annotateCurrentSpan(
      "durablehooks.notice.errors",
      groups.length,
    );
    yield* options.seen(groups).pipe(
      Effect.matchCauseEffect({
        onSuccess: () =>
          Effect.sync(() => {
            for (const { message } of errors) message.ack();
          }),
        onFailure: (cause) =>
          Effect.forEach(
            errors,
            ({ message }) =>
              failed(message, "errors seen", "ErrorsSeen", cause),
            { discard: true },
          ),
      }),
    );
  });
};
