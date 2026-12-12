/**
 * The `Notices` port on the notices queue: `send` puts the notice's JSON
 * form on it, and never fails its caller.
 *
 * A notice is worth less than whatever its producer is doing, so a send
 * that fails, or takes longer than `sendTimeout`, is logged as a warning
 * and dropped. A queue send is one binding call and takes milliseconds;
 * the bound is there so that a queue in trouble costs a sign-up a second
 * at most, never the sign-up.
 *
 * `bind` is for a Worker's outer Effect, with
 * `Cloudflare.Queues.WriteQueueBinding` provided: it binds the queue to the
 * Worker being built. `layer` is the same as the `Notices` service, for a
 * Worker where more than one part sends: the queue is bound once. `make`
 * is the same over any way of sending, for the tests.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Notices } from "@durablehooks/notices/application/Notices";
import type { Notice } from "@durablehooks/notices/domain/Notice";
import { RuntimeContext } from "alchemy";
import { Duration, Effect, Layer, Schema } from "effect";
import { NoticeMessage, NoticeQueue } from "./NoticeQueueResource.ts";

/** How long a send may take before the notice is given up on. */
export const sendTimeout = Duration.seconds(1);

const encode = Schema.encodeEffect(NoticeMessage);

/** `Notices` over a way of putting one message on the queue. */
export const make = <E>(
  send: (body: unknown) => Effect.Effect<void, E>,
): Notices["Service"] =>
  Notices.of({
    send: Effect.fn("Notices.send")(function* (notice: Notice) {
      yield* Effect.annotateCurrentSpan(
        "durablehooks.notice.kind",
        notice._tag,
      );
      yield* encode(notice).pipe(
        Effect.orDie,
        Effect.flatMap(send),
        Effect.timeoutOrElse({
          duration: sendTimeout,
          orElse: () => Effect.fail("the queue did not take it in time"),
        }),
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "a notice could not be put on the notices queue; it is dropped",
            cause,
          ).pipe(Effect.annotateLogs("durablehooks.notice.kind", notice._tag)),
        ),
      );
    }),
  });

/**
 * Binds the queue to the Worker being built and gives `Notices` on it.
 *
 * The binding's send only reads the Worker's environment, which the
 * binding captured when it was made, so it needs nothing of the request:
 * `RuntimeContext` is given only to satisfy its type, as the API Worker
 * does for Better Auth's calls.
 */
export const bind = Effect.gen(function* () {
  const queue = yield* Cloudflare.Queues.WriteQueue(NoticeQueue);
  return make((body) =>
    queue.send(body).pipe(Effect.provide(RuntimeContext.phantom)),
  );
});

/** `bind`, as the `Notices` service. */
export const layer = Layer.effect(Notices, bind);
