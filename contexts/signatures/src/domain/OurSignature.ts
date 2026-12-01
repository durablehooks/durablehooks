/**
 * The signature Durablehooks adds to every delivery: Standard Webhooks',
 * made with the destination's own secret, so a destination checks it
 * with any Standard Webhooks library.
 *
 * It is the `standard-webhooks` preset's `sign`, and nothing of its own:
 * `webhook-id` (the delivery's identifier, one per request and
 * destination for good, so a retry and a replay carry the same one),
 * `webhook-timestamp` (unix seconds) and `webhook-signature`, a
 * `v1,<base64>` per key, separated by spaces, each the HMAC-SHA256 of
 * `<id>.<timestamp>.<body>`. Every key signs, so while a secret is rolled
 * the old and the new are both accepted.
 *
 * A request that already carries Standard Webhooks headers keeps them:
 * its id and timestamp are signed over, and its own signature stays
 * beside ours in the one header (`alongside`), so the sender's check and
 * ours both pass (docs/signatures.md, "What a delivery carries").
 */
import {
  type Array as Arr,
  type DateTime,
  Effect,
  Option,
  type Result,
} from "effect";
import type { Key } from "./Key.ts";
import type { Standing } from "./KeyLabel.ts";
import type { InvalidSecret } from "./Pattern.ts";
import * as Presets from "./Presets.ts";
import type { Headers } from "./SignedRequest.ts";
import type { SigningSecret } from "./SigningSecret.ts";

export const idHeader = "webhook-id";
export const timestampHeader = "webhook-timestamp";
export const signatureHeader = "webhook-signature";

const scheme = Presets.resolve("standard-webhooks");

/** A destination's secret as the key ours is made with. */
export const key = (
  secret: SigningSecret,
  standing: Standing,
): Result.Result<Key, InvalidSecret> => scheme.key(secret, standing);

// The preset is an HMAC, which always signs.
const signWith = Option.getOrThrow(scheme.sign);

/**
 * The keys ours is made with, of a destination's in force: every one, as
 * Standard Webhooks carries several.
 */
export const signsWith = (
  keys: Arr.NonEmptyReadonlyArray<Key>,
): Arr.NonEmptyReadonlyArray<Key> => scheme.signsWith(keys);

/**
 * Our three headers for a delivery: a signature for every key over `id`,
 * `at` and `body`. With `alongside`, a `webhook-signature` the request
 * already carried, which ours is put after; `id` and `at` are then the
 * request's own `webhook-id` and `webhook-timestamp`.
 */
export const sign = Effect.fn("OurSignature.sign")(function* (options: {
  /** Never empty: the delivery's identifier, or the sender's id. */
  readonly id: string;
  readonly at: DateTime.Utc;
  readonly body: Uint8Array;
  readonly keys: Arr.NonEmptyReadonlyArray<Key>;
  readonly alongside?: string;
}) {
  const made = yield* signWith(
    { headers: { [idHeader]: options.id }, body: options.body },
    options.keys,
    options.at,
  ).pipe(Effect.orDie);
  const ours = made[signatureHeader] ?? "";
  const alongside = options.alongside?.trim() ?? "";
  const headers: Headers = {
    [idHeader]: options.id,
    [timestampHeader]: made[timestampHeader] ?? "",
    [signatureHeader]: alongside === "" ? ours : `${alongside} ${ours}`,
  };
  return headers;
});
