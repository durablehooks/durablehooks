/**
 * How numbers, sizes, durations and times are written, in the dashboard and
 * the control plane alike. Pure functions of their arguments: the time
 * "now" is always passed in, so a view shows the same thing for the same
 * Model. It is here, beside `cn`, because both apps write them and neither
 * may import the other.
 */
import { DateTime } from "effect";

const grouped = new Intl.NumberFormat("en-US");

/** A whole number with thousands separated: `12,482`. */
export const count = (value: number): string => grouped.format(value);

/** A count that has to fit in a small space: `318`, `12.4k`, `1.2M`. */
export const compact = (value: number): string => {
  if (value < 1000) return String(value);
  if (value < 1_000_000) return `${(value / 1000).toFixed(1)}k`;
  return `${(value / 1_000_000).toFixed(1)}M`;
};

/**
 * A count that stopped at a cap: `37`, or `100+` when there are more than
 * it counted.
 */
export const capped = (counted: {
  readonly count: number;
  readonly more: boolean;
}): string => `${compact(counted.count)}${counted.more ? "+" : ""}`;

/** A size in bytes: `640 B`, `1.2 KB`, `4.8 MB`. */
export const bytes = (value: number): string => {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
};

/**
 * How much a database holds: `640 B`, `48.2 MB`, `10 GB`. In the decimal
 * units storage limits are stated in, so a database at its limit reads as
 * the limit does; a body's size is `bytes`, which counts as the CLI does.
 */
export const storage = (value: number): string => {
  const units = ["B", "KB", "MB", "GB", "TB"] as const;
  let scaled = value;
  let unit = 0;
  while (scaled >= 1000 && unit < units.length - 1) {
    scaled /= 1000;
    unit += 1;
  }
  // A tenth where it says something; never `10.0 GB`.
  const shown =
    unit === 0 || scaled >= 100 || Number.isInteger(Number(scaled.toFixed(1)))
      ? String(Math.round(scaled))
      : scaled.toFixed(1);
  return `${shown} ${units[unit]}`;
};

/** A length of time in milliseconds: `61 ms`, `1.4 s`, `30.0 s`. */
export const duration = (millis: number): string =>
  millis < 1000 ? `${millis} ms` : `${(millis / 1000).toFixed(1)} s`;

/** `part` as a share of `whole`: `99.7%`, or `100%` when nothing is lost. */
export const percent = (part: number, whole: number): string => {
  if (whole === 0) return "0%";
  if (part === whole) return "100%";
  // Never rounded up to 100: a failure must show.
  return `${Math.min(99.9, (part / whole) * 100).toFixed(1)}%`;
};

/** How one count compares with an earlier one: `+8.1%`, `-12.0%`. */
export const change = (now: number, before: number): string | null => {
  if (before === 0) return null;
  const delta = ((now - before) / before) * 100;
  return `${delta >= 0 ? "+" : "-"}${Math.abs(delta).toFixed(1)}%`;
};

const months = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const two = (value: number): string => String(value).padStart(2, "0");

/** A moment in full, in UTC: `27 Nov, 08:55:08 UTC`. */
export const moment = (time: DateTime.Utc): string => {
  const parts = DateTime.toPartsUtc(time);
  return `${parts.day} ${months[parts.month - 1] ?? ""}, ${two(parts.hour)}:${two(parts.minute)}:${two(parts.second)} UTC`;
};

/** A day, in UTC: `3 Nov 2026`. */
export const day = (time: DateTime.Utc): string => {
  const parts = DateTime.toPartsUtc(time);
  return `${parts.day} ${months[parts.month - 1] ?? ""} ${parts.year}`;
};

/** A day without its year, in UTC: `3 Nov`. */
export const dayOfMonth = (time: DateTime.Utc): string => {
  const parts = DateTime.toPartsUtc(time);
  return `${parts.day} ${months[parts.month - 1] ?? ""}`;
};

/** The time of day, in UTC: `08:55:09`. */
export const clock = (time: DateTime.Utc): string => {
  const parts = DateTime.toPartsUtc(time);
  return `${two(parts.hour)}:${two(parts.minute)}:${two(parts.second)}`;
};

/** The hour and minute, in UTC: `15:00`. */
export const hour = (time: DateTime.Utc): string => {
  const parts = DateTime.toPartsUtc(time);
  return `${two(parts.hour)}:${two(parts.minute)}`;
};

/**
 * How long ago a moment was, as of `now`: `just now`, `41s ago`, `3m ago`,
 * `2h ago`, `5d ago`, and the day itself once it is more than a month old.
 */
export const ago = (now: DateTime.Utc, time: DateTime.Utc): string => {
  const seconds = Math.floor(
    (DateTime.toEpochMillis(now) - DateTime.toEpochMillis(time)) / 1000,
  );
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 30 * 86_400) return `${Math.floor(seconds / 86_400)}d ago`;
  return day(time);
};

/**
 * A wait, in the unit a person would say it in: `30 s`, `4 min`, `2 h`,
 * `3 d`. Whole units: a wait is jittered, so a tenth more says nothing.
 * Never less than a second.
 */
export const span = (millis: number): string => {
  const seconds = Math.max(1, Math.round(millis / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.round(hours / 24)} d`;
};

/** How long from `from` to `to`, as `span` says it. */
export const between = (from: DateTime.Utc, to: DateTime.Utc): string =>
  span(DateTime.toEpochMillis(to) - DateTime.toEpochMillis(from));

/** An identifier cut to fit a table cell: `req_01M8E3EC4T…429G`. */
export const shortId = (id: string): string =>
  id.length <= 20 ? id : `${id.slice(0, 14)}…${id.slice(-4)}`;

const reasons: Readonly<Record<number, string>> = {
  200: "OK",
  201: "Created",
  202: "Accepted",
  204: "No Content",
  301: "Moved Permanently",
  302: "Found",
  304: "Not Modified",
  307: "Temporary Redirect",
  308: "Permanent Redirect",
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  408: "Request Timeout",
  409: "Conflict",
  410: "Gone",
  413: "Content Too Large",
  415: "Unsupported Media Type",
  422: "Unprocessable Content",
  429: "Too Many Requests",
  500: "Internal Server Error",
  501: "Not Implemented",
  502: "Bad Gateway",
  503: "Service Unavailable",
  504: "Gateway Timeout",
};

/** What a status code means, in the words HTTP gives it. Empty if unknown. */
export const reason = (status: number): string => reasons[status] ?? "";

/** The first letters of a name, for a person with no picture: `ML`. */
export const initials = (name: string): string =>
  name
    .split(/\s+/)
    .filter((word) => word !== "")
    .slice(0, 2)
    .map((word) => word.charAt(0).toUpperCase())
    .join("");
