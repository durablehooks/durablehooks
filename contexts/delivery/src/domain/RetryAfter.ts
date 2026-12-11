/**
 * A destination's `Retry-After`, as a failed attempt's wait reads it
 * (docs/definition.md, "Product decisions"): honoured on any answer but a
 * 2xx, only to lengthen the schedule's wait, never to shorten it, and never
 * past `maxAsked`. The attempt uses up a retry like any other, so a
 * delivery with no retries left still fails, whatever the header asked.
 *
 * Read here, from the headers the attempt keeps, rather than by the sender:
 * the object decides every wait, a dispatcher's report and the sweep's
 * alike, and a header that cannot be read is no reason to fail anything.
 * A delivery a machine sends is never retried, so its `Retry-After` is
 * kept on its attempt and read by nothing.
 */
import { DateTime, Duration, Option } from "effect";
import { type AttemptOutcome, succeeded } from "./Attempt.ts";

/** The longest a `Retry-After` may make a wait. */
export const maxAsked = Duration.hours(24);

const seconds = /^\d+$/;
const httpDate = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)/;
/** The one form of an HTTP date a sender may write today (RFC 9110). */
const fixdate =
  /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/;

/**
 * How long a `Retry-After` value asks to wait, from `at`: whole seconds,
 * or an HTTP date (a date already past asks for no wait). `None` for a
 * value that is neither. Not capped: `asked` caps it.
 */
export const read = (
  value: string,
  at: DateTime.Utc,
): Option.Option<Duration.Duration> => {
  const text = value.trim();
  if (seconds.test(text)) {
    return Option.some(Duration.seconds(Number(text)));
  }
  // Every form of an HTTP date starts with the day's name, so anything
  // else the date parser would also take (an ISO date, a bare year) is
  // refused.
  if (!httpDate.test(text)) {
    return Option.none();
  }
  return DateTime.make(text).pipe(
    // The date parser moves a date the calendar does not have on to one
    // it does (31 February to March), and that would be a wait nobody
    // asked for: a date in today's form must be the one written.
    Option.filter(
      (date) =>
        !fixdate.test(text) || DateTime.toDateUtc(date).toUTCString() === text,
    ),
    Option.map((date) =>
      DateTime.isGreaterThan(date, at)
        ? DateTime.distance(at, date)
        : Duration.zero,
    ),
  );
};

/**
 * What an attempt's answer asks a retry to wait, capped at `maxAsked`:
 * `None` for an answer that succeeded, no answer, no `Retry-After` kept,
 * or one that cannot be read. An attempt keeps only so much of an
 * answer's headers (`keptHeaders`), and where that ran out the last one
 * kept may be the start of its value: `86400garbage` kept as `86400`. So
 * a `Retry-After` that is the last header of a list cut short is not
 * read, and one past the limit is not there to read.
 */
export const asked = (
  outcome: AttemptOutcome,
  at: DateTime.Utc,
): Option.Option<Duration.Duration> => {
  if (outcome._tag !== "Responded" || succeeded(outcome)) {
    return Option.none();
  }
  const kept = outcome.headers;
  const header = kept?.headers.find((one) => one.name === "retry-after");
  if (header === undefined || header.value === null) {
    return Option.none();
  }
  if (kept?.cut === true && kept.headers.at(-1) === header) {
    return Option.none();
  }
  return read(header.value, at).pipe(
    Option.map((wait) => Duration.min(wait, maxAsked)),
  );
};

/**
 * The wait before a retry: the schedule's, or what `Retry-After` asked
 * when that is longer. `byRetryAfter` says the header decided it.
 */
export const lengthened = (
  scheduled: Duration.Duration,
  askedFor: Option.Option<Duration.Duration>,
): { readonly wait: Duration.Duration; readonly byRetryAfter: boolean } =>
  Option.isSome(askedFor) && Duration.isGreaterThan(askedFor.value, scheduled)
    ? { wait: askedFor.value, byRetryAfter: true }
    : { wait: scheduled, byRetryAfter: false };
