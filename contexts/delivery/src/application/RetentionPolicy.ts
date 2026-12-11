/**
 * The port through which the delivery context asks how long this
 * environment keeps its history: a duration, or nothing, when nothing is
 * ever pruned for age (docs/definition.md, "Retention").
 *
 * A port, not a setting read here, because two decide it: the deployment
 * (`DURABLEHOOKS_RETENTION_DAYS`, which the environment object reads), and
 * the terms the environment was last told (`Limits`, from a workspace's
 * plan where billing is on). `told` fills it from both, in one rule
 * (`Limits.keep`: the days told win, else the deployment's, else for
 * good); the rules of what is pruned, and when, are `Retention.ts` and
 * `Pruning`. `layerWith` is a fixed answer, for a test or a host with no
 * terms; `layer` keeps everything, as an environment always did.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type Duration, Effect, Layer, Option } from "effect";
import { LimitsRepository } from "./LimitsRepository.ts";

export class RetentionPolicy extends Context.Service<
  RetentionPolicy,
  {
    /** How long a request is kept once received, or none: kept for good. */
    readonly keep: Effect.Effect<
      Option.Option<Duration.Duration>,
      PersistenceError
    >;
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

  /**
   * The days the environment was last told, and where it was told none,
   * the deployment's retention (`deployment`, none when it sets none).
   * Read at each ask: the limits are kept in memory once read, so this
   * costs nothing after a webhook's first.
   */
  static readonly told = (
    deployment: Effect.Effect<Option.Option<Duration.Duration>>,
  ): Layer.Layer<RetentionPolicy, never, LimitsRepository> =>
    Layer.effect(
      RetentionPolicy,
      Effect.map(Effect.service(LimitsRepository), (limits) =>
        RetentionPolicy.of({
          keep: Effect.flatMap(limits.current, (told) =>
            Effect.map(deployment, (keep) => told.keep(keep)),
          ),
        }),
      ),
    );
}
