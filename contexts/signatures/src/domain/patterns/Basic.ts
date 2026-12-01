/**
 * The basic pattern: HTTP basic authentication. The secret is
 * `user:password`, and the sender puts it in `authorization` as
 * `Basic <base64>`, as a URL's `https://user:password@host` makes a client
 * do.
 *
 * As with a token, nothing is signed and nothing goes stale. The
 * credentials are compared whole, in constant time
 * (`SharedSecret.matches`). `sign` writes the current secret's header,
 * for a test event.
 */
import {
  type Array as Arr,
  type DateTime,
  Effect,
  Option,
  Redacted,
  Result,
  Schema,
} from "effect";
import { Base64 } from "effect/encoding";
import * as Check from "../Check.ts";
import type { Key } from "../Key.ts";
import { InvalidSecret, type Pattern } from "../Pattern.ts";
import {
  headerOf,
  type Headers,
  type SignedRequest,
} from "../SignedRequest.ts";
import * as SharedSecret from "./SharedSecret.ts";

/** Nothing to fill in: the header and its form are HTTP's. */
export const fields = {};

export const Settings = Schema.Struct(fields);
export type Settings = typeof Settings.Type;

export const header = "authorization";

const scheme = /^basic\s+(\S+)\s*$/i;

const verify = Effect.fn("Basic.verify")(function* (
  _settings: Settings,
  request: SignedRequest,
  keys: Arr.NonEmptyReadonlyArray<Key>,
  _at: DateTime.Utc,
) {
  const value = headerOf(request.headers, header);
  if (value === undefined) {
    return Check.missing([], header);
  }
  const steps: Array<Check.Step> = [
    new Check.HeaderFound({ header, passed: true }),
  ];
  const encoded = scheme.exec(value)?.[1];
  if (encoded === undefined) {
    return Check.malformed(
      steps,
      header,
      "credentials",
      "it is not Basic followed by base64",
    );
  }
  const credentials = Base64.decode(encoded);
  if (Result.isFailure(credentials)) {
    return Check.malformed(
      steps,
      header,
      "credentials",
      "what follows Basic is not base64",
    );
  }
  if (!new TextDecoder().decode(credentials.success).includes(":")) {
    return Check.malformed(
      steps,
      header,
      "credentials",
      "the credentials are not user:password",
    );
  }
  steps.push(
    new Check.HeaderRead({ header, reading: "credentials", passed: true }),
  );
  const match = yield* SharedSecret.firstMatching(credentials.success, keys);
  return Check.matched(
    steps,
    "credentials",
    keys.map((key) => key.label),
    match?.label,
  );
});

/** A header carries one secret: the current one's. */
const signsWith = (
  keys: Arr.NonEmptyReadonlyArray<Key>,
): Arr.NonEmptyReadonlyArray<Key> => [keys[0]];

const sign = (
  _settings: Settings,
  _request: SignedRequest,
  keys: Arr.NonEmptyReadonlyArray<Key>,
  _at: DateTime.Utc,
) =>
  Effect.succeed<Headers>({
    [header]: `Basic ${Base64.encode(Redacted.value(signsWith(keys)[0].bytes))}`,
  });

export const Basic: Pattern<Settings> = {
  name: "basic",
  Settings,
  key: (_settings, secret, standing) =>
    Redacted.value(secret).includes(":")
      ? SharedSecret.textKey(secret, standing)
      : Result.fail(
          new InvalidSecret({ message: "The secret is not user:password." }),
        ),
  verify,
  sign: Option.some(sign),
  signsWith: (_settings, keys) => signsWith(keys),
  goesStale: () => false,
  toleranceSeconds: () => undefined,
  requires: () => [],
  reads: () => [header],
};
