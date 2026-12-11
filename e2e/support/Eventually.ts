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

/**
 * How often a check runs when the caller does not say: 10 ms after the
 * first try, half as long again each time, and never more than 100 ms
 * apart. What usually holds within a moment is seen within a moment, and
 * a long wait costs no more checks than it did at a fixed 100 ms.
 */
const promptly = Schedule.min([
  Schedule.exponential("10 millis", 1.5),
  Schedule.spaced("100 millis"),
]);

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
    const schedule: Schedule.Schedule<unknown> =
      options.every === undefined ? promptly : Schedule.spaced(options.every);
    return yield* check.pipe(
      Effect.tapError((error) => Ref.set(last, describe(error))),
      Effect.retry(schedule),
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
