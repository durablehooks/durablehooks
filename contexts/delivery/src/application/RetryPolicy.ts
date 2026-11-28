/**
 * The retry schedule the use cases run on. The same for every environment
 * and not in the config file: a deployment may replace it, which is how
 * the tests get waits of seconds. `layer` is the default schedule.
 */
import { Context, type Duration, Layer } from "effect";
import * as RetrySchedule from "../domain/RetrySchedule.ts";

export class RetryPolicy extends Context.Service<
  RetryPolicy,
  {
    /** The wait before each retry, first to last. Empty: no retries. */
    readonly waits: ReadonlyArray<Duration.Duration>;
  }
>()("@durablehooks/delivery/application/RetryPolicy") {
  /** A policy with these waits. */
  static readonly layerWith = (
    waits: ReadonlyArray<Duration.Duration>,
  ): Layer.Layer<RetryPolicy> =>
    Layer.succeed(RetryPolicy, RetryPolicy.of({ waits }));

  /** The default schedule, `RetrySchedule.defaultWaits`. */
  static readonly layer = RetryPolicy.layerWith(RetrySchedule.defaultWaits);
}
