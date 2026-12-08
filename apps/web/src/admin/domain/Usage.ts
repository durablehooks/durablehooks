/**
 * Usage as the control plane says it: a meter read out of the record the
 * ledger answers, the share of deliveries that failed, how a figure moved
 * against the window before, how full a database is, and the words for a
 * window. Pure functions, so every screen says these the same way and a
 * test checks them as plain values.
 *
 * The ledger answers meters as a record by name with the zeros left out,
 * so a meter missing from it is a count of nothing, never unknown.
 */
import { durableObjectStorageLimitBytes } from "@durablehooks/usage/domain/EnvironmentStorage";
import type { Grain } from "@durablehooks/usage/domain/UsageRange";
import type { UsageWindow } from "@durablehooks/usage/domain/UsageWindow";
import type { DateTime } from "effect";
import * as Format from "#lib/format";

/** Counts by meter name, as the admin API answers them. */
export type Meters = { readonly [name: string]: number };

/** A meter's count: zero when the record leaves it out. */
export const meter = (meters: Meters, name: string): number =>
  meters[name] ?? 0;

/**
 * Webhooks accepted and stored, and delivered or to be: a webhook held by
 * verification is not among them (`held`).
 */
export const received = (meters: Meters): number => meter(meters, "requests");

/**
 * Webhooks stored and held, because they failed verification under
 * `enforce` (the meter `requests_rejected`): counted apart from those
 * received, so billing can leave them out.
 */
export const held = (meters: Meters): number =>
  meter(meters, "requests_rejected");

export const delivered = (meters: Meters): number => meter(meters, "delivered");

export const failed = (meters: Meters): number => meter(meters, "failed");

/** Every attempt to send: the dispatcher's and a listening machine's. */
export const attempts = (meters: Meters): number =>
  meter(meters, "attempts") + meter(meters, "relay_attempts");

/** Of those, the attempts machines running `dh listen` made. */
export const relayAttempts = (meters: Meters): number =>
  meter(meters, "relay_attempts");

/** Deliveries that settled one way or the other. */
export const settled = (meters: Meters): number =>
  delivered(meters) + failed(meters);

/** Whether nothing at all was counted. */
export const isEmpty = (meters: Meters): boolean =>
  Object.values(meters).every((count) => count === 0);

/**
 * The share of settled deliveries that failed, as `Format.percent` says
 * it (`2.4%`), or `null` when none settled: no share of nothing.
 */
export const shareFailed = (meters: Meters): string | null => {
  const whole = settled(meters);
  return whole === 0 ? null : Format.percent(failed(meters), whole);
};

/**
 * How a count compares with the same count over the window before.
 * `Nothing` when both are zero, `New` when there was none before (a
 * percentage of nothing is not a number worth printing), `Same` when it
 * did not move, and otherwise up or down by `change` (`+12.5%`).
 */
export type Comparison =
  | { readonly _tag: "Nothing" }
  | { readonly _tag: "New" }
  | { readonly _tag: "Same" }
  | { readonly _tag: "Up"; readonly change: string }
  | { readonly _tag: "Down"; readonly change: string };

export const compare = (now: number, before: number): Comparison => {
  if (now === before) return now === 0 ? { _tag: "Nothing" } : { _tag: "Same" };
  if (before === 0) return { _tag: "New" };
  const change = Format.change(now, before) ?? "";
  return now > before ? { _tag: "Up", change } : { _tag: "Down", change };
};

/**
 * A comparison as a figure's note says it: the change alone (`+12.5%`),
 * `New` when there was none before, `No change`, or nothing at all when
 * there was nothing either time. What it is against is said in full by
 * `comparisonText`, for a pointer that rests on it.
 */
export const comparisonShort = (comparison: Comparison): string | null => {
  switch (comparison._tag) {
    case "Nothing":
      return null;
    case "New":
      return "New";
    case "Same":
      return "No change";
    case "Up":
    case "Down":
      return comparison.change;
  }
};

/** The words for a comparison, against `before` ("the 24 hours before"), in full. */
export const comparisonText = (comparison: Comparison, before: string) => {
  switch (comparison._tag) {
    case "Nothing":
      return `None in ${before} either`;
    case "New":
      return `None in ${before}`;
    case "Same":
      return `The same as ${before}`;
    case "Up":
    case "Down":
      return `${comparison.change} on ${before}`;
  }
};

/** Which way a comparison went, for the arrow beside it. */
export const directionOf = (comparison: Comparison): "up" | "down" | "flat" =>
  comparison._tag === "Up" || comparison._tag === "New"
    ? "up"
    : comparison._tag === "Down"
      ? "down"
      : "flat";

/** What a window covers, as the screens say it. */
export interface WindowWords {
  readonly window: UsageWindow;
  /** On its switch: `24h`. */
  readonly label: string;
  /** `the last 24 hours`. */
  readonly over: string;
  /** The window just before it, short enough for a figure's note: `the day before`. */
  readonly before: string;
  /** One step of its series: `hour`. */
  readonly step: string;
}

export const windows: ReadonlyArray<WindowWords> = [
  {
    window: "24h",
    label: "24h",
    over: "the last 24 hours",
    before: "the day before",
    step: "hour",
  },
  {
    window: "7d",
    label: "7d",
    over: "the last 7 days",
    before: "the week before",
    step: "day",
  },
  {
    window: "30d",
    label: "30d",
    over: "the last 30 days",
    before: "the 30 days before",
    step: "day",
  },
];

export const wordsOf = (window: UsageWindow): WindowWords =>
  windows.find((each) => each.window === window) ?? {
    window,
    label: window,
    over: "the window",
    before: "the window before",
    step: "step",
  };

/** When a step of a series starts, as an axis says it: `15:00`, `27 Nov`. */
export const stepLabel = (grain: Grain, start: DateTime.Utc): string =>
  grain === "hour"
    ? Format.hour(start)
    : Format.day(start).split(" ").slice(0, 2).join(" ");

/**
 * The most an environment's database may hold, as the ledger measures it
 * (`EnvironmentStorage.ts`). The Overview is told it by the API; the other
 * screens, which are not, read the same constant.
 */
export const storageLimitBytes = durableObjectStorageLimitBytes;

/** How full a database is, from 0 to 1 (and more, past the limit). */
export const storageShare = (bytes: number, limit: number): number =>
  limit <= 0 ? 0 : bytes / limit;

/**
 * How worried to be about a database's size: past 80% of the limit it is
 * nearing it, past 95% at it.
 */
export const storageTone = (
  share: number,
): "default" | "warning" | "destructive" =>
  share >= 0.95 ? "destructive" : share >= 0.8 ? "warning" : "default";

/**
 * The share of the limit a database holds: `86.0%`, and `under 0.1%`
 * rather than a `0.0%` that reads as empty.
 */
export const storagePercent = (bytes: number, limit: number): string =>
  bytes > 0 && storageShare(bytes, limit) < 0.001
    ? "under 0.1%"
    : Format.percent(bytes, limit);

/** "48.2 MB of 10 GB". */
export const storageText = (bytes: number, limit: number): string =>
  `${Format.storage(bytes)} of ${Format.storage(limit)}`;
