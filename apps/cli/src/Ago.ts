/**
 * "How far back" as a person types it on a command line: a whole number
 * and a unit, such as `90m`, `24h` or `7d`, decoded to the `Duration` it
 * names. The text is checked first, so a mistake is told in those words
 * rather than in the parts' own; then its parts are parsed by a Schema, so
 * nothing can be read as some other length.
 */
import { Duration, Schema, SchemaTransformation } from "effect";

const Count = Schema.NumberFromString.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 1, maximum: 99_999 }),
);
const Unit = Schema.Literals(["s", "m", "h", "d"]);
type Unit = typeof Unit.Type;

const Parts = Schema.TemplateLiteralParser([Count, Unit]);

const length: Record<Unit, (count: number) => Duration.Duration> = {
  s: Duration.seconds,
  m: Duration.minutes,
  h: Duration.hours,
  d: Duration.days,
};

/** The largest unit a duration is a whole number of, for encoding it. */
const largestWhole = (duration: Duration.Duration): readonly [number, Unit] => {
  const seconds = Math.round(Duration.toSeconds(duration));
  for (const [unit, size] of [
    ["d", 86_400],
    ["h", 3_600],
    ["m", 60],
  ] as const) {
    if (seconds % size === 0 && seconds >= size) {
      return [seconds / size, unit];
    }
  }
  return [seconds, "s"];
};

export const Ago = Schema.String.check(
  Schema.isPattern(/^[1-9]\d{0,4}[smhd]$/, {
    message:
      "Expected a number and a unit of s, m, h or d, such as 90m, 24h or 7d",
  }),
).pipe(
  Schema.decodeTo(Parts),
  Schema.decodeTo(
    Schema.Duration,
    SchemaTransformation.transform({
      decode: ([count, unit]) => length[unit](count),
      encode: largestWhole,
    }),
  ),
);
