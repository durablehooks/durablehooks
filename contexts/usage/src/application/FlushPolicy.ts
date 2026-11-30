/**
 * The flush schedule the use cases run on. The same for every environment
 * and not in the config file: a deployment may replace it, which is how
 * the tests get an interval of a second. `layer` is the default schedule.
 */
import { Context, Layer } from "effect";
import * as FlushSchedule from "../domain/FlushSchedule.ts";

export class FlushPolicy extends Context.Service<
  FlushPolicy,
  FlushSchedule.FlushSchedule
>()("@durablehooks/usage/application/FlushPolicy") {
  /** The default schedule with these parts replaced. */
  static readonly layerWith = (
    overrides: Partial<FlushSchedule.FlushSchedule>,
  ): Layer.Layer<FlushPolicy> =>
    Layer.succeed(
      FlushPolicy,
      FlushPolicy.of({ ...FlushSchedule.defaults, ...overrides }),
    );

  /** The default schedule, `FlushSchedule.defaults`. */
  static readonly layer = FlushPolicy.layerWith({});
}
