/**
 * The port through which the delivery context asks how long this
 * environment keeps its history: a duration, or nothing, when nothing is
 * ever pruned (docs/definition.md, "Retention").
 *
 * A port, not a setting read here, because who decides changes: today the
 * deployment does (`DURABLEHOOKS_RETENTION_DAYS`, which the environment
 * object reads and gives `layerWith`), and later the workspace's plan
 * will. Only the Layer that fills this changes then; the rules of what is
 * pruned, and when, are `Retention.ts` and `Pruning`. `layer` keeps
 * everything, as an environment always did.
 */
import { Context, type Duration, Effect, Layer, Option } from "effect";

export class RetentionPolicy extends Context.Service<
  RetentionPolicy,
  {
    /** How long a request is kept once received, or none: kept for good. */
    readonly keep: Effect.Effect<Option.Option<Duration.Duration>>;
  }
>()("@durablehooks/delivery/application/RetentionPolicy") {
  /** A policy that keeps history this long, or for good with none. */
  static readonly layerWith = (
    keep: Option.Option<Duration.Duration>,
  ): Layer.Layer<RetentionPolicy> =>
    Layer.succeed(
      RetentionPolicy,
      RetentionPolicy.of({ keep: Effect.succeed(keep) }),
    );

  /** Everything is kept for good: nothing is ever pruned. */
  static readonly layer = RetentionPolicy.layerWith(Option.none());
}
