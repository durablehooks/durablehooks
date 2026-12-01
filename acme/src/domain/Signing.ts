/**
 * Signatures as two real providers make them, over the exact bytes of the
 * body, and their checks.
 *
 * Stripe's `Stripe-Signature` is `t=<seconds>,v1=<hex>`, the HMAC-SHA256 of
 * `<seconds>.<body>`; GitHub's `X-Hub-Signature-256` is `sha256=<hex>`, the
 * HMAC-SHA256 of the body. The service forwards both untouched, and the
 * body byte for byte, so a receiver must be able to check them as the
 * provider's own library would. Only the signatures are modelled, on
 * WebCrypto through `effect/crypto`, as a Worker has no Node crypto.
 *
 * Beside the provider's signature, every webhook carries the event's token
 * (`eventToken`): the HMAC of the event's name alone. The receivers are
 * public and an event's name can be worked out from the clock, so the token
 * is what says an arrival is for a webhook Acme sent, whoever carried it.
 * It does not cover the body, on purpose: a body the service changed must
 * still be recorded, so the check can say it changed.
 *
 * A source the service verifies (the `verified` and `forged` scenarios) has
 * a secret of its own, which Acme sets on the source and signs that
 * source's webhooks with, as a provider signs with an endpoint's secret.
 * It is derived from Acme's signing secret and the source's name
 * (`sourceSecret`), so it is never a setting and never in the repository,
 * and every deploy that keeps the signing secret derives the same one. The
 * service makes a Stripe signature fresh at every attempt of a webhook it
 * verified, so a receiver checks it as Stripe's library does
 * (`stripeCheck`): any `v1` of the header, over `<t>.<body>`, with the
 * header's `t`; how old `t` may be is the check's to say.
 */
import { Effect, Option, Result } from "effect";
import { Mac } from "effect/crypto";
import { Hex } from "effect/encoding";
import type { Provider } from "./Plan.ts";

const encoder = new TextEncoder();

export const stripeHeader = "stripe-signature";
export const githubHeader = "x-hub-signature-256";

const keyOf = (secret: string) =>
  Mac.key(Mac.hmacSha256, encoder.encode(secret)).pipe(Effect.orDie);

const concat = (head: Uint8Array, body: Uint8Array): Uint8Array => {
  const joined = new Uint8Array(head.length + body.length);
  joined.set(head);
  joined.set(body, head.length);
  return joined;
};

/** What a provider signs: the body, after Stripe's timestamp and a dot. */
const signed = (
  provider: Provider,
  body: Uint8Array,
  seconds: number,
): Uint8Array =>
  provider === "stripe" ? concat(encoder.encode(`${seconds}.`), body) : body;

/** The signature header a provider sends with a body. */
export const sign = Effect.fn("Signing.sign")(function* (
  provider: Provider,
  secret: string,
  body: Uint8Array,
  seconds: number,
) {
  const mac = yield* Mac.Mac;
  const key = yield* keyOf(secret);
  const tag = yield* mac
    .sign(key, signed(provider, body, seconds))
    .pipe(Effect.orDie);
  const hex = Hex.encode(tag);
  return provider === "stripe"
    ? { name: stripeHeader, value: `t=${seconds},v1=${hex}` }
    : { name: githubHeader, value: `sha256=${hex}` };
});

/**
 * A source's secret, as Acme sets it on the source and signs its webhooks
 * with: `whsec_` and the hex of the HMAC of the source's name under Acme's
 * signing secret. The same for every deploy that keeps the signing secret.
 */
export const sourceSecret = Effect.fn("Signing.sourceSecret")(function* (
  signingSecret: string,
  source: string,
) {
  const mac = yield* Mac.Mac;
  const key = yield* keyOf(signingSecret);
  const tag = yield* mac
    .sign(key, encoder.encode(`acme-source-secret:${source}`))
    .pipe(Effect.orDie);
  return `whsec_${Hex.encode(tag)}`;
});

/**
 * What the service shows in a secret's place: its last four characters
 * ("only its last four characters", the API's documentation). Acme's
 * secrets are long, so it is always four.
 */
export const lastFour = (secret: string): string => secret.slice(-4);

/**
 * A body altered after it was signed: one field added, so the signature
 * the webhook carries is of other bytes. What a forger who changed an
 * amount would send.
 */
export const forge = (body: Uint8Array): Uint8Array => {
  const text = new TextDecoder().decode(body);
  const end = text.lastIndexOf("}");
  return encoder.encode(
    end < 0
      ? `${text} `
      : `${text.slice(0, end)},"amount":1000000${text.slice(end)}`,
  );
};

/** What a Stripe signature header says, and whether one of its signatures is good. */
export interface StripeChecked {
  /** Its `t`, in unix seconds, or `null` when it carries none that reads. */
  readonly timestamp: number | null;
  /** One of its `v1` signatures is the HMAC of `<t>.<body>` under the secret. */
  readonly matches: boolean;
}

/**
 * A `Stripe-Signature` checked as Stripe's own libraries check it: the
 * header is `k=v` items separated by commas; `t` is the timestamp, and
 * every `v1` is a signature, any one of which may match (two while a
 * secret is rolled); any other item (`v0`) is passed over. Each is
 * compared in constant time. How old `t` may be is not decided here.
 */
export const stripeCheck = Effect.fn("Signing.stripeCheck")(function* (
  secret: string,
  header: string | undefined,
  body: Uint8Array,
) {
  const items = (header ?? "").split(",").map((item) => {
    const at = item.indexOf("=");
    return at < 0
      ? { key: item.trim(), value: "" }
      : { key: item.slice(0, at).trim(), value: item.slice(at + 1).trim() };
  });
  const t = items.find((item) => item.key === "t")?.value;
  const timestamp = t !== undefined && /^\d{1,12}$/.test(t) ? Number(t) : null;
  if (timestamp === null) {
    return { timestamp: null, matches: false } satisfies StripeChecked;
  }
  const mac = yield* Mac.Mac;
  const key = yield* keyOf(secret);
  const signedBytes = signed("stripe", body, timestamp);
  let matches = false;
  for (const item of items) {
    if (item.key !== "v1") {
      continue;
    }
    const tag = Hex.decode(item.value);
    if (Result.isFailure(tag)) {
      continue;
    }
    if (yield* mac.verify(key, tag.success, signedBytes).pipe(Effect.orDie)) {
      matches = true;
    }
  }
  return { timestamp, matches } satisfies StripeChecked;
});

/** What an event's token is the HMAC of: never a body, never a provider's form. */
const tokenInput = (eventId: string): Uint8Array =>
  encoder.encode(`acme-event-token:${eventId}`);

/** An event's token, in hex: what `x-acme-token` carries. */
export const eventToken = Effect.fn("Signing.eventToken")(function* (
  secret: string,
  eventId: string,
) {
  const mac = yield* Mac.Mac;
  const key = yield* keyOf(secret);
  const tag = yield* mac.sign(key, tokenInput(eventId)).pipe(Effect.orDie);
  return Hex.encode(tag);
});

/**
 * Whether `token` is the event's, compared in constant time. With no
 * secret nothing verifies: an empty key would make every token one anybody
 * can compute.
 */
export const verifyEventToken = Effect.fn("Signing.verifyEventToken")(
  function* (secret: string, eventId: string, token: string | undefined) {
    if (secret === "" || token === undefined) {
      return false;
    }
    const tag = Hex.decode(token);
    if (Result.isFailure(tag)) {
      return false;
    }
    const mac = yield* Mac.Mac;
    const key = yield* keyOf(secret);
    return yield* mac
      .verify(key, tag.success, tokenInput(eventId))
      .pipe(Effect.orDie);
  },
);

/** The timestamp and the tag a header carries, if it is well formed. */
const parse = (
  provider: Provider,
  header: string,
): Option.Option<{ readonly seconds: number; readonly tag: Uint8Array }> => {
  const parts =
    provider === "stripe"
      ? /^t=(\d+),v1=([0-9a-f]+)$/.exec(header)
      : /^sha256=([0-9a-f]+)$/.exec(header);
  if (parts === null) {
    return Option.none();
  }
  const hex = provider === "stripe" ? parts[2] : parts[1];
  const tag = Hex.decode(hex ?? "");
  if (Result.isFailure(tag)) {
    return Option.none();
  }
  return Option.some({
    seconds: provider === "stripe" ? Number(parts[1]) : 0,
    tag: tag.success,
  });
};

/**
 * Whether the signature header that arrived is the provider's signature of
 * the body that arrived, compared in constant time.
 */
export const verify = Effect.fn("Signing.verify")(function* (
  provider: Provider,
  secret: string,
  headers: Readonly<Record<string, string>>,
  body: Uint8Array,
) {
  const header = headers[provider === "stripe" ? stripeHeader : githubHeader];
  const parsed = header === undefined ? Option.none() : parse(provider, header);
  if (Option.isNone(parsed)) {
    return false;
  }
  const mac = yield* Mac.Mac;
  const key = yield* keyOf(secret);
  return yield* mac
    .verify(key, parsed.value.tag, signed(provider, body, parsed.value.seconds))
    .pipe(Effect.orDie);
});
