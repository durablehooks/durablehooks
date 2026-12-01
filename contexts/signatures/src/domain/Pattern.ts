/**
 * A pattern: one way of proving who sent a request (an HMAC, a shared
 * token, basic authentication), as code, filled in by data.
 *
 * Patterns are few and presets many. Each pattern is one module that
 * gives this interface and nothing else, and nothing outside it branches
 * on which pattern it is: the object, the CLI and the dashboard run any
 * of them the same way, through `Scheme.ts`.
 *
 * The HMAC is made with `effect/crypto`'s `Mac`, which is in the
 * requirements of `verify` and `sign` rather than handed in: a Worker
 * provides it on WebCrypto, a test at once (`@durablehooks/testing/
 * CryptoAtOnce`). A pattern that needs no HMAC still asks for it, so all
 * patterns have one type and a caller provides one thing.
 */
import {
  type Array as Arr,
  type DateTime,
  type Effect,
  type Option,
  type Result,
  Schema,
} from "effect";
import type { Mac } from "effect/crypto";
import type { Check } from "./Check.ts";
import type { Key } from "./Key.ts";
import type { Standing } from "./KeyLabel.ts";
import type { Headers, SignedRequest } from "./SignedRequest.ts";
import type { SigningSecret } from "./SigningSecret.ts";

/**
 * A secret this pattern cannot make a key of, such as a Standard Webhooks
 * secret that is not base64 after `whsec_`. Its message never holds the
 * secret.
 */
export class InvalidSecret extends Schema.TaggedError<InvalidSecret>()(
  "InvalidSecret",
  { message: Schema.String },
) {}

/**
 * The headers cannot be made for this request: a part of what is signed,
 * such as the sender's message id, is not in it.
 */
export class CannotSign extends Schema.TaggedError<CannotSign>()("CannotSign", {
  message: Schema.String,
}) {}

export interface Pattern<Settings> {
  /** How a config file names it: `{ as: "hmac", ... }`. */
  readonly name: string;
  /** What a preset, or a config file, fills in. */
  readonly Settings: Schema.Codec<Settings>;
  /**
   * How a secret becomes this pattern's key: refused when it would make
   * none, so a secret can be checked when it is set rather than when the
   * first webhook arrives.
   */
  readonly key: (
    settings: Settings,
    secret: SigningSecret,
    standing: Standing,
  ) => Result.Result<Key, InvalidSecret>;
  /**
   * Every step taken, and the verdict. Never fails: a bad request is a
   * failed verdict. `at` is when the request arrived, which a timestamp is
   * checked against; it is never read from the clock here, so checking a
   * request again a week later reads it as it arrived.
   */
  readonly verify: (
    settings: Settings,
    request: SignedRequest,
    keys: Arr.NonEmptyReadonlyArray<Key>,
    at: DateTime.Utc,
  ) => Effect.Effect<Check, never, Mac.Mac>;
  /**
   * The headers a sender holding `keys` would have sent with this request
   * at `at`, with a signature for every key where the scheme can carry
   * several (so a rolled secret overlaps), else the first. Absent where a
   * signature cannot be made again, as with a private key.
   */
  readonly sign: Option.Option<
    (
      settings: Settings,
      request: SignedRequest,
      keys: Arr.NonEmptyReadonlyArray<Key>,
      at: DateTime.Utc,
    ) => Effect.Effect<Headers, CannotSign, Mac.Mac>
  >;
  /**
   * The keys `sign` signs with, of `keys`: every one where the scheme can
   * carry several, else the first. `sign` signs with exactly these, so
   * what a hand-out says it was signed with (`DeliveryHeaders`) is never
   * a secret that did not sign.
   */
  readonly signsWith: (
    settings: Settings,
    keys: Arr.NonEmptyReadonlyArray<Key>,
  ) => Arr.NonEmptyReadonlyArray<Key>;
  /**
   * Whether what `sign` makes carries a time a receiver checks, so that a
   * copy sent later must be made again rather than sent as it arrived.
   */
  readonly goesStale: (settings: Settings) => boolean;
  /**
   * How far a signed time may be from the arrival, in seconds, either
   * way: `undefined` for settings that sign no time.
   */
  readonly toleranceSeconds: (settings: Settings) => number | undefined;
  /**
   * What `sign` reads from the request and does not make: a value the
   * sender chose and signs (Standard Webhooks' message id), by where it is
   * read. None for a pattern that signs only what it makes. A test event
   * that lacks one is given a fresh one (`TestEvents`), so it can be
   * signed whatever its pattern.
   */
  readonly requires: (settings: Settings) => ReadonlyArray<ValueRead>;
  /**
   * Every header `verify` reads, by name: what a request copied to be
   * checked elsewhere (`dh verify`) must carry, whether or not a check of
   * it ever ran (one with no secret took no step).
   */
  readonly reads: (settings: Settings) => ReadonlyArray<string>;
}

/** Where a value is read from a request: a header, or a field of one. */
export interface ValueRead {
  readonly header: string;
  /** The field of a `k=v,k=v` header that holds it, if it is one. */
  readonly field?: string;
}
