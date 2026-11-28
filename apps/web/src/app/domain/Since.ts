/**
 * How far back a list goes, as the dashboard's address carries it: one of
 * a few spans, or everything.
 */
import { DateTime, Duration, Schema } from "effect";

export const Since = Schema.Literals(["1h", "24h", "7d", "all"]);
export type Since = typeof Since.Type;

export const labels: Readonly<Record<Since, string>> = {
  "1h": "Last hour",
  "24h": "Last 24 hours",
  "7d": "Last 7 days",
  all: "Any time",
};

const spans: Readonly<Record<Exclude<Since, "all">, Duration.Duration>> = {
  "1h": Duration.hours(1),
  "24h": Duration.hours(24),
  "7d": Duration.days(7),
};

/** The moment a span starts at, counted back from `now`. None for `all`. */
export const start = (
  since: Since,
  now: DateTime.Utc,
): DateTime.Utc | undefined =>
  since === "all" ? undefined : DateTime.subtractDuration(now, spans[since]);
