/**
 * The headers a delivery carries for signatures, on top of the ones it
 * forwards: the table "What a delivery carries" in docs/signatures.md,
 * row by row, given every key it needs. Finding the keys is
 * `application/Signing.ts`'s; this decides and signs.
 *
 * - **Ours**, on every delivery but one whose sender sent `webhook-*`
 *   headers of its own that are not Standard Webhooks' (below):
 *   `webhook-id`, `webhook-timestamp`, `webhook-signature`
 *   (`OurSignature`), a signature per destination key in force, so a
 *   rolled secret overlaps. The id is the delivery's,
 *   which is one per request and destination for good, so a retry and a
 *   replay carry the same; the time is the hand-out's.
 * - **The provider's, made fresh**, only for a request we verified, whose
 *   source still verifies under the scheme it was verified as, whose
 *   scheme carries a time that goes stale and can sign, and for which the
 *   source has a key in force now (`remakes`, then the caller's keys).
 *   Every other provider header goes as it was sent: what was not
 *   verified is never signed again, so we never vouch for it.
 * - **A sender that signs with Standard Webhooks itself**, whose request
 *   carries all three `webhook-*` headers, well formed (`sendersOwn`),
 *   keeps its id and its timestamp, and its signature stays in the header
 *   beside ours, which is made over that same id and timestamp, so both
 *   checks pass. Verified as `standard-webhooks`, its headers have just
 *   been made fresh (its id as the check read it, now, the source's
 *   signatures), and ours goes beside those.
 * - **A sender that uses those names for anything else**: a request
 *   carrying any of the three that are not a complete, well-formed set
 *   (only `webhook-signature`, as some providers name theirs; an id with a
 *   space; a time that is not unix seconds) keeps every one as it sent
 *   it, and gets no signature of ours. We never replace or remove a
 *   header a sender sent, except to make fresh a signature we verified:
 *   ours in its place would break the destination's check of the
 *   sender's, and ours beside half a set would be made over an id or a
 *   time the receiver does not read. A destination that checks ours then
 *   reads the sender's value and refuses it, which is the safe failure.
 * - **`x-durablehooks-verified`**: `true` for a verified request, `false`
 *   for one that failed under `report`, absent when it was not checked.
 *   The verdict is the one stored with the request, whatever routing says
 *   of its source now.
 *
 * A body is signed as it is, never copied here; a scheme's `sign` joins
 * what it signs into one buffer, once per scheme, not once per key.
 */
import { type Array as Arr, DateTime, Effect, Option, Result } from "effect";
import type { Key } from "./Key.ts";
import * as OurSignature from "./OurSignature.ts";
import type { Scheme } from "./Scheme.ts";
import type { Headers, SignedRequest } from "./SignedRequest.ts";

/** What a delivery says of its request's verdict. */
export const verifiedHeader = "x-durablehooks-verified";

/**
 * A request's verdict as it was stored: whether it was verified, and the
 * name of the scheme it was checked as. `null` when it was not checked.
 */
export interface StoredVerdict {
  readonly status: "verified" | "failed";
  readonly scheme: string;
}

/** `x-durablehooks-verified`'s value, or `undefined` when it is absent. */
export const verifiedValue = (
  verdict: StoredVerdict | null,
): string | undefined =>
  verdict === null
    ? undefined
    : verdict.status === "verified"
      ? "true"
      : "false";

/**
 * The scheme a provider's signature is made fresh with, if one is: the
 * request was verified, the source still verifies as the scheme it was
 * verified as, and that scheme's signature goes stale and can be made
 * again. A source whose `verify` was removed or changed since gets none:
 * the request was never checked under the new one.
 */
export const remakes = (
  verdict: StoredVerdict | null,
  scheme: Scheme | undefined,
): Option.Option<Scheme> =>
  verdict !== null &&
  verdict.status === "verified" &&
  scheme !== undefined &&
  scheme.name === verdict.scheme &&
  scheme.goesStale &&
  Option.isSome(scheme.sign)
    ? Option.some(scheme)
    : Option.none();

/** A sender's own Standard Webhooks headers, read whole. */
export interface SendersOwn {
  readonly id: string;
  readonly at: DateTime.Utc;
  readonly signature: string;
}

/**
 * An id as a header carries one: printable, with no spaces, not too long.
 * Only for an id nobody checked: a verified one was read by its scheme
 * (`Hmac`'s reading, at receive and when it is made fresh alike), was
 * signed by the sender, and is signed again as it was read.
 */
const idPattern = /^[\x21-\x7e]{1,256}$/;
/**
 * Unix seconds as Standard Webhooks writes them, with no leading zero:
 * ours is made over the time written back the same way, so it must read
 * back as the same digits.
 */
const secondsPattern = /^(0|[1-9]\d{0,11})$/;
/** One entry of a signature list: a version, a comma, the signature. */
const entryPattern = /^v[0-9a-z]+,[A-Za-z0-9+/=_-]+$/;

/** Whether the headers carry any of `webhook-id`, `-timestamp`, `-signature`. */
export const carriesAny = (headers: Headers): boolean =>
  [
    OurSignature.idHeader,
    OurSignature.timestampHeader,
    OurSignature.signatureHeader,
  ].some((name) => headers[name] !== undefined);

/**
 * The request's own `webhook-id`, `webhook-timestamp` and
 * `webhook-signature`, when it carries all three and each reads as
 * Standard Webhooks writes it; otherwise `undefined`. `idVerified` when
 * the id is one a check read and a fresh signature was just made over:
 * it is taken as it is.
 */
export const sendersOwn = (
  headers: Headers,
  options: { readonly idVerified?: boolean } = {},
): SendersOwn | undefined => {
  const id = headers[OurSignature.idHeader];
  const timestamp = headers[OurSignature.timestampHeader];
  const signature = headers[OurSignature.signatureHeader]?.trim();
  if (
    id === undefined ||
    timestamp === undefined ||
    signature === undefined ||
    id === "" ||
    (options.idVerified !== true && !idPattern.test(id)) ||
    !secondsPattern.test(timestamp)
  ) {
    return undefined;
  }
  const entries = signature.split(/ +/);
  if (
    entries.length === 0 ||
    !entries.every((entry) => entryPattern.test(entry))
  ) {
    return undefined;
  }
  return {
    id,
    at: DateTime.makeUnsafe(Number(timestamp) * 1000),
    signature: entries.join(" "),
  };
};

/** The headers to set, and whether a provider's signature was made fresh. */
export interface DeliveryHeaders {
  readonly headers: Headers;
  readonly fresh: boolean;
}

/**
 * The headers a delivery carries for signatures, to set over the ones it
 * forwards. `fresh` is the scheme and the source's keys in force, when
 * `remakes` gave a scheme and the source has keys; `ours` the
 * destination's keys, the current first.
 */
export const make = Effect.fn("DeliveryHeaders.make")(function* (input: {
  readonly deliveryId: string;
  readonly request: SignedRequest;
  readonly at: DateTime.Utc;
  readonly verdict: StoredVerdict | null;
  readonly fresh: Option.Option<{
    readonly scheme: Scheme;
    readonly keys: Arr.NonEmptyReadonlyArray<Key>;
  }>;
  readonly ours: Arr.NonEmptyReadonlyArray<Key>;
}) {
  let provider: Headers = {};
  if (Option.isSome(input.fresh)) {
    const { scheme, keys } = input.fresh.value;
    const sign = Option.getOrUndefined(scheme.sign);
    if (sign !== undefined) {
      const made = yield* Effect.result(sign(input.request, keys, input.at));
      if (Result.isSuccess(made)) {
        provider = made.success;
      } else {
        // It verified, so what it signs was there: a defect of the scheme
        // if not, and the header goes as it was sent rather than unsent.
        yield* Effect.logWarning(
          "a verified request's signature could not be made fresh",
          { scheme: scheme.name, message: made.failure.message },
        );
      }
    }
  }
  const carried = { ...input.request.headers, ...provider };
  const own = sendersOwn(carried, {
    idVerified: provider[OurSignature.idHeader] !== undefined,
  });
  const headers: Record<string, string> = { ...provider };
  // A sender's `webhook-*` that are not a whole Standard Webhooks set go
  // as they were sent, and ours is not added (the module's comment).
  if (own !== undefined || !carriesAny(carried)) {
    Object.assign(
      headers,
      yield* OurSignature.sign({
        id: own?.id ?? input.deliveryId,
        at: own?.at ?? input.at,
        body: input.request.body,
        keys: input.ours,
        ...(own === undefined ? {} : { alongside: own.signature }),
      }),
    );
  }
  const verified = verifiedValue(input.verdict);
  if (verified !== undefined) {
    headers[verifiedHeader] = verified;
  }
  return {
    headers,
    fresh: Object.keys(provider).length > 0,
  } satisfies DeliveryHeaders;
});
