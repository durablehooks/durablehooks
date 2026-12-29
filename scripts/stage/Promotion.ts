/**
 * Asks Release dh to point `latest` at a version just approved. The
 * workflow waits for npm to list it, runs it, and only then moves the tag.
 * Its schedule does the same later, so a failure here only costs time.
 */
import { Context, Effect, Layer, Schema, SemVer, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export class PromotionError extends Schema.TaggedError<PromotionError>()(
  "PromotionError",
  { command: Schema.String, reason: Schema.String },
) {}

export class Promotion extends Context.Service<
  Promotion,
  {
    readonly request: (
      version: SemVer.SemVer,
    ) => Effect.Effect<void, PromotionError>;
  }
>()("durablehooks/scripts/stage/Promotion") {
  /** Where a maintainer sees whether it worked. */
  static readonly runs =
    "https://github.com/durablehooks/durablehooks/actions/workflows/release-dh.yml";

  static readonly layer = Layer.effect(
    Promotion,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const request = Effect.fn("Promotion.request")(function* (
        version: SemVer.SemVer,
      ) {
        const args = [
          "workflow",
          "run",
          "release-dh.yml",
          "--ref",
          "main",
          "-f",
          `promote=${SemVer.format(version)}`,
        ];
        const fail = (reason: string) =>
          new PromotionError({ command: `gh ${args.join(" ")}`, reason });
        yield* Effect.gen(function* () {
          const handle = yield* spawner.spawn(ChildProcess.make("gh", args));
          const [, stderr, exitCode] = yield* Effect.all(
            [
              Stream.runDrain(handle.stdout),
              Stream.mkString(Stream.decodeText(handle.stderr)),
              handle.exitCode,
            ],
            { concurrency: "unbounded" },
          );
          if (exitCode !== 0) {
            return yield* fail(stderr.trim() || `exited with code ${exitCode}`);
          }
        }).pipe(
          Effect.scoped,
          Effect.catchTag("PlatformError", (error) => fail(error.message)),
        );
      });
      return Promotion.of({ request });
    }),
  );
}
