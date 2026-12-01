/**
 * How errors are grouped, and when each group is said (docs/notices.md,
 * "Errors"): pure rules over the errors the tail handler found
 * (`ErrorTrace.ts`) and what the control database keeps of each group
 * (`ErrorEntry`, a row of `notice_cooldowns`).
 *
 * - **A signature.** Errors are the same when their Worker, their kind and
 *   their message are, once what varies from one occurrence to the next
 *   (numbers, identifiers, hex, slugs in a path) is taken out
 *   (`normalized`). An error with no message is grouped by where it
 *   happened instead, so a 503 on one route is not a 503 on another. The
 *   signature is a short hash of that, and its row's key is
 *   `error:<signature>`.
 * - **New.** A signature with no row, or whose row has heard nothing for
 *   its cool-down (`errorCooldown`), is new: it is said at once, with how
 *   many times it happened in the batch it came in.
 * - **Still happening.** A signature seen again while its row is live is
 *   only counted on the row. Once an hour the counts since each was last
 *   said are said in one message (`rollUpOf`), and set back.
 * - **Forgotten.** A row with nothing counted and nothing heard for its
 *   cool-down goes, so the next time it is new.
 * - **A flood.** More than `floodLimit` new signatures at once are said in
 *   one message listing the most frequent (`newPostsOf`), never one
 *   message each.
 */
import { DateTime, Duration, Schema } from "effect";
import { ErrorSample } from "./ErrorTrace.ts";

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** A group of errors with one signature: how many, and one of them. */
export class ErrorGroup extends Schema.Class<ErrorGroup>(
  "@durablehooks/notices/ErrorGroup",
)({
  signature: Schema.NonEmptyString,
  sample: ErrorSample,
  count: Count,
}) {}

/** What the control database keeps of a signature (`notice_cooldowns`). */
export class ErrorEntry extends Schema.Class<ErrorEntry>(
  "@durablehooks/notices/ErrorEntry",
)({
  key: Schema.NonEmptyString,
  /** The error first said, or null when it could not be read back. */
  sample: Schema.NullOr(ErrorSample),
  /** When it was first said (new). */
  firstAt: Schema.DateTimeUtc,
  /** When it was last said, new or in a roll-up. */
  lastAt: Schema.DateTimeUtc,
  /** When it last happened. */
  seenAt: Schema.DateTimeUtc,
  /** How many times it has happened since it was last said. */
  pending: Count,
}) {}

/** How long a signature that stops happening is remembered. */
export const errorCooldown = Duration.hours(6);

/** More new signatures than this at once are one message. */
export const floodLimit = 10;

/** How many signatures a message lists at most; the rest are counted. */
export const listed = 10;

/** How many signatures one notice from the tail handler carries at most. */
export const perNotice = 20;

/** The prefix of an error's row key: the checks' keys never start so. */
export const keyPrefix = "error:";

/** A signature's row key. */
export const keyOf = (signature: string): string => `${keyPrefix}${signature}`;

/** A row key's signature. */
export const signatureOfKey = (key: string): string =>
  key.startsWith(keyPrefix) ? key.slice(keyPrefix.length) : key;

/**
 * A message or a place with what varies from one occurrence to the next
 * taken out: identifiers, hex, numbers, and a path's segments that carry
 * digits (a slug, an identifier).
 */
export const normalized = (text: string): string =>
  text
    .replace(/\b[a-z]{2,12}_[0-9A-HJKMNP-TV-Z]{26}\b/g, "<id>")
    .replace(
      /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
      "<id>",
    )
    .replace(/\/[^/\s]*[0-9][^/\s]*/g, "/<x>")
    .replace(/\b[0-9a-f]{8,}\b/gi, "<hex>")
    .replace(/\d+(\.\d+)?/g, "#")
    .replace(/\s+/g, " ")
    .trim();

/**
 * FNV-1a over a text's UTF-16 units, from a given basis: a short, stable
 * hash with no I/O and no WebCrypto, so it is the same everywhere and
 * immediate in tests.
 */
const fnv1a = (text: string, basis: number): string => {
  let hash = basis >>> 0;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
};

/** An error's signature: sixteen hex digits. See this file's comment. */
export const signatureOf = (sample: ErrorSample): string => {
  const what =
    sample.message === null
      ? `at ${normalized(sample.where ?? "")}`
      : normalized(sample.message);
  const text = `${sample.worker}\n${sample.kind}\n${what}`;
  return `${fnv1a(text, 0x811c9dc5)}${fnv1a(text, 0x01000193)}`;
};

/**
 * Errors grouped by signature, each with how many times and the first of
 * them, most first (in the order first seen when as many), at most
 * `limit`.
 */
export const groupsOf = (
  samples: ReadonlyArray<ErrorSample>,
  limit: number = perNotice,
): ReadonlyArray<ErrorGroup> =>
  merged(
    samples.map(
      (sample) =>
        new ErrorGroup({ signature: signatureOf(sample), sample, count: 1 }),
    ),
    limit,
  );

/**
 * Groups from several notices as one: counts of one signature added, the
 * first sample kept, most first, at most `limit`.
 */
export const merged = (
  groups: ReadonlyArray<ErrorGroup>,
  limit: number = Number.POSITIVE_INFINITY,
): ReadonlyArray<ErrorGroup> => {
  const bySignature = new Map<string, ErrorGroup>();
  for (const group of groups) {
    const before = bySignature.get(group.signature);
    bySignature.set(
      group.signature,
      before === undefined
        ? group
        : new ErrorGroup({ ...before, count: before.count + group.count }),
    );
  }
  return mostFirst([...bySignature.values()]).slice(0, limit);
};

/** Most first; as many keep their order (`Array.sort` is stable). */
const mostFirst = (
  groups: ReadonlyArray<ErrorGroup>,
): ReadonlyArray<ErrorGroup> => [...groups].sort((a, b) => b.count - a.count);

/** What one message about new errors lists, and how many it leaves out. */
export interface NewPost {
  readonly groups: ReadonlyArray<ErrorGroup>;
  readonly more: number;
}

/**
 * The messages to say new signatures in: one each, or, past `floodLimit`,
 * one listing the `listed` most frequent and counting the rest.
 */
export const newPostsOf = (
  fresh: ReadonlyArray<ErrorGroup>,
): ReadonlyArray<NewPost> => {
  if (fresh.length === 0) return [];
  if (fresh.length <= floodLimit) {
    return fresh.map((group) => ({ groups: [group], more: 0 }));
  }
  const sorted = mostFirst(fresh);
  return [{ groups: sorted.slice(0, listed), more: sorted.length - listed }];
};

/** What the hourly roll-up says and forgets. */
export interface RollUp {
  /** Every signature that happened since it was last said, most first. */
  readonly still: ReadonlyArray<ErrorGroup>;
  /** Rows of signatures silent for their cool-down, to forget. */
  readonly forget: ReadonlyArray<string>;
}

/** A row whose error could not be read back, said as what it is known by. */
const unknownSample = new ErrorSample({
  worker: "a Worker",
  kind: "error",
  where: null,
  message: null,
});

/** The roll-up at `now`, from every error's row. */
export const rollUpOf = (
  entries: ReadonlyArray<ErrorEntry>,
  now: DateTime.Utc,
): RollUp => {
  const staleBefore = DateTime.toEpochMillis(
    DateTime.subtractDuration(now, errorCooldown),
  );
  const still: Array<ErrorGroup> = [];
  const forget: Array<string> = [];
  for (const entry of entries) {
    if (entry.pending > 0) {
      still.push(
        new ErrorGroup({
          signature: signatureOfKey(entry.key),
          sample: entry.sample ?? unknownSample,
          count: entry.pending,
        }),
      );
    } else if (DateTime.toEpochMillis(entry.seenAt) < staleBefore) {
      forget.push(entry.key);
    }
  }
  return { still: mostFirst(still), forget };
};
