/**
 * What a fixture's body is built from: the moment it is sent, and fresh
 * identifiers, so two test events never share an identifier or a time,
 * as two real events would not.
 *
 * Made from random bytes the caller draws (`Fixtures.build` draws them
 * with `SecureRandom`, in a browser as in Bun), and pure from there, so a
 * test can build the same fixture twice from the same bytes.
 */
import { DateTime } from "effect";

export interface Fresh {
  /** When it is sent. */
  readonly at: DateTime.Utc;
  /** `at` in unix seconds, as Stripe writes a time. */
  readonly seconds: number;
  /** `at` as ISO 8601, as GitHub and Shopify write a time. */
  readonly iso: string;
  /**
   * A time `seconds` after `at`, in unix seconds: the end of a period, a
   * payment to be tried again.
   */
  readonly secondsAfter: (seconds: number) => number;
  /**
   * A time `seconds` before `at`, as ISO 8601 to the second, as GitHub
   * writes a run's times. Two builds a few milliseconds apart (a scenario's
   * steps) usually write the same.
   */
  readonly isoBefore: (seconds: number) => string;
  /** Letters and digits, `length` of them, after `prefix`: `pi_3Pq...`. */
  readonly id: (prefix: string, length?: number) => string;
  /** Digits, `length` of them, never starting with 0: a numeric id. */
  readonly digits: (length: number) => number;
  /** Hexadecimal, `length` characters: a commit's sha is 40. */
  readonly hex: (length: number) => string;
  /** A random UUID, as GitHub and Shopify name a delivery. */
  readonly uuid: () => string;
}

const alphabet =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/**
 * Fresh values from `bytes`, read in turn: each value takes the next of
 * them, and they are read again from the start if a fixture takes more,
 * mixed with how many were taken, so a value is never simply repeated.
 */
export const make = (at: DateTime.Utc, bytes: Uint8Array): Fresh => {
  let taken = 0;
  const next = (): number => {
    const byte = bytes[taken % bytes.length] ?? 0;
    const round = Math.floor(taken / bytes.length);
    taken += 1;
    return (byte + round * 31) % 256;
  };
  const pick = (from: string) => from[next() % from.length] ?? from[0];
  const millis = DateTime.toEpochMillis(at);
  const seconds = Math.floor(millis / 1000);
  const hex = (length: number) =>
    Array.from({ length }, () => pick("0123456789abcdef")).join("");
  return {
    at,
    seconds,
    iso: DateTime.formatIso(at),
    secondsAfter: (later) => seconds + later,
    isoBefore: (earlier) =>
      DateTime.formatIso(
        DateTime.makeUnsafe((seconds - earlier) * 1000),
      ).replace(/\.\d{3}Z$/, "Z"),
    id: (prefix, length = 24) =>
      `${prefix}${Array.from({ length }, () => pick(alphabet)).join("")}`,
    digits: (length) =>
      Number(
        pick("123456789") +
          Array.from({ length: length - 1 }, () => pick("0123456789")).join(""),
      ),
    hex,
    uuid: () =>
      `${hex(8)}-${hex(4)}-4${hex(3)}-${pick("89ab")}${hex(3)}-${hex(12)}`,
  };
};
