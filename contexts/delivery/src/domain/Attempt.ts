/**
 * An attempt is one try at sending a delivery to its destination, and what
 * came of it. Attempts are facts: once recorded, one never changes.
 */
import { Schema } from "effect";
import { AttemptId } from "./AttemptId.ts";
import { DeliveryId } from "./DeliveryId.ts";

/**
 * How much of a destination's response body an attempt keeps: enough to read
 * an error message, without storing whatever a destination chooses to send.
 */
export const maxResponseExcerptBytes = 4096;

/** How long something took, in whole milliseconds: never less than none. */
export const DurationMillis = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
);

/** A status a server can answer with: 100 to 599. */
export const ResponseStatus = Schema.Int.check(
  Schema.isBetween({ minimum: 100, maximum: 599 }),
);

/** The most response headers an attempt keeps. */
export const maxResponseHeaders = 50;

/**
 * The most an attempt keeps of its response's header names and values, in
 * bytes as UTF-8 writes them: 8 KB, whatever the characters.
 */
export const maxResponseHeaderBytes = 8192;

/**
 * Headers whose value is never kept, only that the response carried one:
 * a cookie the destination sets is its own business, and may be a session.
 */
const withheld = new Set(["set-cookie"]);

/**
 * A response header as an attempt keeps it: its name in lower case, and
 * its value, or `null` for one whose value is not kept (`set-cookie`).
 */
export const ResponseHeader = Schema.Struct({
  name: Schema.String,
  value: Schema.NullOr(Schema.String),
});
export type ResponseHeader = typeof ResponseHeader.Type;

/**
 * The headers of a response, as far as an attempt keeps them: at most
 * `maxResponseHeaders`, and `maxResponseHeaderBytes` of names and values
 * in all, the last value kept cut to fit. `cut` says something was left
 * out or cut short. A destination chooses what it answers with, and the
 * attempt is written in one row, so what is kept is bounded.
 */
export const ResponseHeaders = Schema.Struct({
  headers: Schema.Array(ResponseHeader),
  cut: Schema.Boolean,
});
export type ResponseHeaders = typeof ResponseHeaders.Type;

/** How many bytes a character takes in UTF-8 (a lone surrogate as U+FFFD). */
const bytesOf = (character: string): number => {
  const point = character.codePointAt(0) ?? 0;
  return point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
};

const utf8Length = (text: string): number => {
  let size = 0;
  for (const character of text) {
    size += bytesOf(character);
  }
  return size;
};

/** As much of `text` as fits in `room` bytes, never splitting a character. */
const fitted = (text: string, room: number): string => {
  let size = 0;
  let end = 0;
  for (const character of text) {
    const next = size + bytesOf(character);
    if (next > room) {
      break;
    }
    size = next;
    end += character.length;
  }
  return text.slice(0, end);
};

/**
 * What an attempt keeps of a response's headers, in the order given. A
 * value given as `null` is kept as one: what a sender already kept
 * (`asKept`) goes through the same rule.
 */
export const keptHeaders = (
  entries: Iterable<readonly [string, string | null]>,
): ResponseHeaders => {
  const headers: Array<ResponseHeader> = [];
  let room = maxResponseHeaderBytes;
  let cut = false;
  for (const [given, text] of entries) {
    const name = given.toLowerCase();
    const value = withheld.has(name) ? null : text;
    const nameSize = utf8Length(name);
    if (headers.length === maxResponseHeaders || nameSize > room) {
      cut = true;
      break;
    }
    room -= nameSize;
    const valueSize = value === null ? 0 : utf8Length(value);
    if (value !== null && valueSize > room) {
      headers.push({ name, value: fitted(value, room) });
      cut = true;
      break;
    }
    room -= valueSize;
    headers.push({ name, value });
  }
  return { headers, cut };
};

/** The destination answered. Any status counts, including errors. */
export class Responded extends Schema.TaggedClass<Responded>()("Responded", {
  status: ResponseStatus,
  contentType: Schema.NullOr(Schema.String),
  /** The first bytes of the response body, up to the excerpt limit. */
  bodyExcerpt: Schema.Uint8Array,
  /**
   * The response's headers, as far as they are kept. Absent where they
   * were not: an attempt recorded before they were, one reported by a
   * `dh listen` from before, and an attempt read in a list, which leaves
   * them out to stay small (`DeliveryRepository.attempt` reads them).
   */
  headers: Schema.optionalKey(ResponseHeaders),
}) {}

/** No answer could be had: refused, unresolvable, or cut off. */
export class Unreachable extends Schema.TaggedClass<Unreachable>()(
  "Unreachable",
  {
    reason: Schema.String,
  },
) {}

/** The destination did not answer in time. */
export class TimedOut extends Schema.TaggedClass<TimedOut>()("TimedOut", {
  afterMillis: DurationMillis,
}) {}

export const AttemptOutcome = Schema.Union([Responded, Unreachable, TimedOut]);
export type AttemptOutcome = typeof AttemptOutcome.Type;

/** Which of the three an outcome is, for a row that keeps only that. */
export const OutcomeKind = Schema.Literals([
  "Responded",
  "Unreachable",
  "TimedOut",
]);
export type OutcomeKind = typeof OutcomeKind.Type;

/** A delivery is made when the destination answers with a 2xx status. */
export const succeeded = (outcome: AttemptOutcome): boolean =>
  outcome._tag === "Responded" && outcome.status >= 200 && outcome.status < 300;

/** The status the destination answered with, when it answered. */
export const responseStatus = (outcome: AttemptOutcome): number | null =>
  outcome._tag === "Responded" ? outcome.status : null;

/**
 * An outcome as an attempt keeps it, whoever reported it: the response's
 * headers by `keptHeaders` and its excerpt to `maxResponseExcerptBytes`.
 * `HttpSender` keeps no more than that already, but a machine reports
 * over the relay what it likes, so the rule is applied again where every
 * attempt is recorded (`settle`). Applied to what it already kept, it
 * changes nothing.
 */
export const asKept = (outcome: AttemptOutcome): AttemptOutcome => {
  if (outcome._tag !== "Responded") {
    return outcome;
  }
  const { headers } = outcome;
  const rekept =
    headers === undefined
      ? undefined
      : keptHeaders(
          headers.headers.map((header) => [header.name, header.value] as const),
        );
  return new Responded({
    status: outcome.status,
    contentType: outcome.contentType,
    bodyExcerpt:
      outcome.bodyExcerpt.length > maxResponseExcerptBytes
        ? outcome.bodyExcerpt.slice(0, maxResponseExcerptBytes)
        : outcome.bodyExcerpt,
    ...(headers === undefined || rekept === undefined
      ? {}
      : {
          headers: { headers: rekept.headers, cut: headers.cut || rekept.cut },
        }),
  });
};

export class Attempt extends Schema.Class<Attempt>(
  "@durablehooks/delivery/Attempt",
)({
  id: AttemptId,
  deliveryId: DeliveryId,
  /** 1 for a delivery's first attempt, 2 for its second, and so on. */
  number: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  /**
   * Where it was sent: the delivery's URL when it was made. `null` for
   * attempts recorded before this was kept.
   */
  url: Schema.NullOr(Schema.String),
  startedAt: Schema.DateTimeUtc,
  durationMillis: DurationMillis,
  outcome: AttemptOutcome,
}) {}
