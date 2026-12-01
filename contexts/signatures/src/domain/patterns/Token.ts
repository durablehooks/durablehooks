/**
 * The token pattern: the sender puts a shared secret, as it is, in a
 * header of its own (GitLab's `x-gitlab-token`).
 *
 * Nothing is signed and nothing goes stale, so a token proves only that
 * the sender holds the secret: a copy of a request carries it too. It is
 * compared in constant time (`SharedSecret.matches`). `sign` puts the
 * current secret in the header, which is how a test event is made; a
 * header carries one token, so a previous secret is not sent.
 */
import {
  type Array as Arr,
  type DateTime,
  Effect,
  Option,
  Redacted,
  Schema,
} from "effect";
import * as Check from "../Check.ts";
import type { Key } from "../Key.ts";
import type { Pattern } from "../Pattern.ts";
import {
  HeaderName,
  type Headers,
  headerOf,
  type SignedRequest,
} from "../SignedRequest.ts";
import * as SharedSecret from "./SharedSecret.ts";

export const fields = {
  /** The header the token is sent in, such as `x-gitlab-token`. */
  header: HeaderName,
};

export const Settings = Schema.Struct(fields);
export type Settings = typeof Settings.Type;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const verify = Effect.fn("Token.verify")(function* (
  settings: Settings,
  request: SignedRequest,
  keys: Arr.NonEmptyReadonlyArray<Key>,
  _at: DateTime.Utc,
) {
  const header = settings.header;
  const value = headerOf(request.headers, header);
  if (value === undefined) {
    return Check.missing([], header);
  }
  const steps: Array<Check.Step> = [
    new Check.HeaderFound({ header, passed: true }),
  ];
  if (value === "") {
    return Check.malformed(steps, header, "token", "it is empty");
  }
  steps.push(new Check.HeaderRead({ header, reading: "token", passed: true }));
  const match = yield* SharedSecret.firstMatching(encoder.encode(value), keys);
  return Check.matched(
    steps,
    "token",
    keys.map((key) => key.label),
    match?.label,
  );
});

/** A header carries one secret: the current one's. */
const signsWith = (
  keys: Arr.NonEmptyReadonlyArray<Key>,
): Arr.NonEmptyReadonlyArray<Key> => [keys[0]];

const sign = (
  settings: Settings,
  _request: SignedRequest,
  keys: Arr.NonEmptyReadonlyArray<Key>,
  _at: DateTime.Utc,
) =>
  Effect.succeed<Headers>({
    [settings.header]: decoder.decode(Redacted.value(signsWith(keys)[0].bytes)),
  });

export const Token: Pattern<Settings> = {
  name: "token",
  Settings,
  key: (_settings, secret, standing) => SharedSecret.textKey(secret, standing),
  verify,
  sign: Option.some(sign),
  signsWith: (_settings, keys) => signsWith(keys),
  goesStale: () => false,
  toleranceSeconds: () => undefined,
  requires: () => [],
  reads: (settings) => [settings.header],
};
