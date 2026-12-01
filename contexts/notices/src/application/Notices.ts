/**
 * The port a producer sends a notice through: `send(notice)`, which puts it
 * on its way to Slack and never fails.
 *
 * Nothing a person does may fail, or wait long, because a notice could not
 * be sent: a sign-up goes through whether or not Slack, or the queue in
 * front of it, can be reached. So an implementation logs a notice it could
 * not send and drops it, and bounds how long it tries. The one deployed is
 * the notices queue (`adapters/notices-queue`); the notifier Worker takes
 * notices off it and posts them.
 */
import { Context, Effect, Layer } from "effect";
import type { Notice } from "../domain/Notice.ts";

export class Notices extends Context.Service<
  Notices,
  {
    /** Sends a notice on its way. Never fails: one that cannot go is logged. */
    readonly send: (notice: Notice) => Effect.Effect<void>;
  }
>()("@durablehooks/notices/application/Notices") {
  /** Sends nothing: for a test, or a host that has no queue. */
  static readonly none = Layer.succeed(
    Notices,
    Notices.of({ send: () => Effect.void }),
  );
}
