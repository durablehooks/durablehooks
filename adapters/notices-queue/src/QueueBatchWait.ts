/**
 * How long a queue's consumer gathers a batch before it is handed one.
 * Each consumer has its own wait (a second for deliveries and alerts, two
 * for usage reports, five for notices), which a deployed stage always
 * keeps. A local stack may give every consumer another with
 * `DURABLEHOOKS_QUEUE_BATCH_WAIT`, a duration such as `0 millis`: the
 * integration and end-to-end stacks set none at all, so a message is
 * handed over as soon as it is sent and no test waits out a batch.
 * `alchemy.run.ts` refuses the setting on a stage that is deployed.
 *
 * Read in each consumer's outer Effect, where the consumer is made: only
 * the deploy reads it. It lives beside the notices queue for the reason
 * `ErrorTail` does: every consumer binds both, and an app is where neither
 * can go.
 */
import { Config, type Duration } from "effect";

/** The variable a local stack sets every consumer's wait with. */
export const setting = "DURABLEHOOKS_QUEUE_BATCH_WAIT";

/** The local stack's wait, if it sets one. */
export const override = Config.Duration(setting).pipe(Config.option);

/** A consumer's wait: its own, unless a local stack says otherwise. */
export const batchWait = (own: Duration.Duration) =>
  Config.Duration(setting).pipe(Config.withDefault(own));
