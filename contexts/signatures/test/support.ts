/**
 * What the signatures tests share: schemes and keys from plain text,
 * requests from text, and signatures made the way a provider makes them,
 * with `node:crypto`, apart from the code under test. Every HMAC the code
 * makes runs on `CryptoAtOnce`, since `it.effect` moves a `TestClock`.
 */
import { createHmac } from "node:crypto";
import { CryptoAtOnce } from "@durablehooks/testing/CryptoAtOnce";
import { Array as Arr, DateTime, Effect, Result, Schema } from "effect";
import type { Check } from "../src/domain/Check.ts";
import type { Key } from "../src/domain/Key.ts";
import type { Standing } from "../src/domain/KeyLabel.ts";
import * as Presets from "../src/domain/Presets.ts";
import type { Scheme } from "../src/domain/Scheme.ts";
import type { Headers } from "../src/domain/SignedRequest.ts";
import * as SigningSecret from "../src/domain/SigningSecret.ts";

export const at = (iso: string): DateTime.Utc => DateTime.makeUnsafe(iso);

/** A moment from unix seconds. */
export const atSeconds = (seconds: number): DateTime.Utc =>
  DateTime.makeUnsafe(seconds * 1000);

export const bytes = (text: string): Uint8Array =>
  new TextEncoder().encode(text);

/** The scheme a `verify` setting runs as, decoded first as a source's is. */
export const schemeOf = (verify: unknown): Scheme =>
  Presets.resolve(Schema.decodeUnknownSync(Presets.Verify)(verify));

/** A scheme's key of a secret's text. */
export const keyOf = (
  scheme: Scheme,
  secret: string,
  standing: Standing = "current",
): Key => Result.getOrThrow(scheme.key(SigningSecret.make(secret), standing));

/** Keys of each secret, the first current and the rest previous. */
export const keysOf = (
  scheme: Scheme,
  ...secrets: [string, ...Array<string>]
): Arr.NonEmptyReadonlyArray<Key> =>
  Arr.map(secrets, (secret, index) =>
    keyOf(scheme, secret, index === 0 ? "current" : "previous"),
  );

/** Checks a request with a scheme, on crypto that answers at once. */
export const check = (
  scheme: Scheme,
  request: { readonly headers: Headers; readonly body: string },
  keys: Arr.NonEmptyReadonlyArray<Key>,
  arrived: DateTime.Utc,
): Effect.Effect<Check> =>
  scheme
    .verify(
      { headers: request.headers, body: bytes(request.body) },
      keys,
      arrived,
    )
    .pipe(Effect.provide(CryptoAtOnce));

/** Signs a request with a scheme, on crypto that answers at once. */
export const sign = (
  scheme: Scheme,
  request: { readonly headers: Headers; readonly body: string },
  keys: Arr.NonEmptyReadonlyArray<Key>,
  when: DateTime.Utc,
) => {
  const signer = scheme.sign;
  if (signer._tag === "None") {
    return Effect.die(new Error(`${scheme.name} has no sign`));
  }
  return signer
    .value({ headers: request.headers, body: bytes(request.body) }, keys, when)
    .pipe(Effect.provide(CryptoAtOnce));
};

/** The HMAC a provider computes, with `node:crypto`. */
export const nodeHmac = (
  algorithm: "sha1" | "sha256" | "sha512",
  key: string | Uint8Array,
  data: string,
  encoding: "hex" | "base64",
): string => createHmac(algorithm, key).update(data).digest(encoding);

/** A `whsec_` secret's key bytes, as Standard Webhooks libraries read it. */
export const whsecBytes = (secret: string): Uint8Array =>
  new Uint8Array(Buffer.from(secret.replace(/^whsec_/, ""), "base64"));

/** The reason's tag of a failed check, or `Verified`. */
export const outcome = (check: Check): string =>
  check.verdict._tag === "Verified" ? "Verified" : check.verdict.reason._tag;

/** Each step's tag and whether it passed, in order. */
export const stepsOf = (check: Check): ReadonlyArray<string> =>
  check.steps.map((step) => `${step._tag}:${step.passed ? "ok" : "x"}`);
