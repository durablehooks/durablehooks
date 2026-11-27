/**
 * Waiting for something to become true, without sleeping for a guessed time.
 *
 * `eventually(check, { within })` runs `check` again and again, a moment
 * apart, until it succeeds or the time is up, and then fails with the last
 * reason it gave. Journeys use it, or a wait the other side offers (Acme's
 * long poll, a process's next line), and never a bare sleep.
 */
import { Duration, Effect, Ref, Schedule, Schema } from "effect";

export class NotYet extends Schema.TaggedError<NotYet>()("NotYet", {
  what: Schema.String,
  within: Schema.String,
  last: Schema.String,
}) {
  override get message() {
    return `${this.what} did not happen within ${this.within}. Last: ${this.last}`;
  }
}

/** A check that fails, saying why, until something holds. */
export const holds = <A>(what: string, value: A, ok: (value: A) => boolean) =>
  ok(value)
    ? Effect.succeed(value)
    : Effect.fail(new NotYet({ what, within: "-", last: describe(value) }));

const describe = (value: unknown): string => {
  if (value instanceof Error) return value.message;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value)?.slice(0, 2000) ?? String(value);
  } catch {
    return String(value);
  }
};

export const eventually = <A, E, R>(
  check: Effect.Effect<A, E, R>,
  options: {
    readonly what: string;
    readonly within: Duration.Input;
    readonly every?: Duration.Input;
  },
): Effect.Effect<A, NotYet, R> =>
  Effect.gen(function* () {
    const last = yield* Ref.make("it was never checked");
    return yield* check.pipe(
      Effect.tapError((error) => Ref.set(last, describe(error))),
      Effect.retry(Schedule.spaced(options.every ?? "100 millis")),
      // Retried for ever: only the timeout below ends it.
      Effect.orDie,
      Effect.timeoutOrElse({
        duration: options.within,
        orElse: () =>
          Effect.flatMap(Ref.get(last), (reason) =>
            Effect.fail(
              new NotYet({
                what: options.what,
                within: Duration.format(
                  Duration.fromInputUnsafe(options.within),
                ),
                last: reason,
              }),
            ),
          ),
      }),
    );
  });
