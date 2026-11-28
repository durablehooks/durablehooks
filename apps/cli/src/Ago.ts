/**
 * "How far back" as a person types it on a command line: a whole number
 * and a unit, such as `90m`, `24h` or `7d`.
 */
import { Duration, Schema } from "effect";

const pattern = /^([1-9]\d{0,4})([smhd])$/;

export const Ago = Schema.String.check(
  Schema.isPattern(pattern, {
    message:
      "Expected a number and a unit of s, m, h or d, such as 90m, 24h or 7d",
  }),
);

/** The length of time the text names. Zero for text `Ago` would refuse. */
export const toDuration = (text: string): Duration.Duration => {
  const [, count = "0", unit] = pattern.exec(text) ?? [];
  const amount = Number(count);
  switch (unit) {
    case "s":
      return Duration.seconds(amount);
    case "m":
      return Duration.minutes(amount);
    case "h":
      return Duration.hours(amount);
    case "d":
      return Duration.days(amount);
    default:
      return Duration.zero;
  }
};
