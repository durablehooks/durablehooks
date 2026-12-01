/**
 * The webhook Acme sends for an event: its body and headers, as a provider
 * would send them, with the event's name in both (the `x-acme-event`
 * header and the body), so an arrival can be tied back to its event, and
 * the event's token beside it (`x-acme-token`), so a receiver knows the
 * arrival is for a webhook Acme sent.
 *
 * Bodies are made from the event's name, not drawn at random, and cheaply:
 * a tick has little CPU to spend. The binary body is bytes that are not
 * text (zeroes, `0xff`, broken UTF-8), the large one about 512 KB of JSON;
 * both must arrive byte for byte.
 */
import { DateTime, Effect } from "effect";
import { Digest } from "effect/crypto";
import type { BodyKind, Provider } from "./Plan.ts";
import { acmeEventHeader, acmeTokenHeader, hopHeader } from "./Scenario.ts";
import * as Signing from "./Signing.ts";

export interface Webhook {
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

const encoder = new TextEncoder();

/** About 512 KB: the size the large body is padded to. */
export const largeBytes = 512 * 1024;

/** The size of the binary body, after its line naming the event. */
export const binaryBytes = 64 * 1024;

/** The value Acme gives the hop's header. A placeholder host, never a real one. */
export const hopValue = "acme.invalid";

/** A string's hash, as a small seed for the binary body. */
const seedOf = (text: string): number => {
  let seed = 2_166_136_261;
  for (let index = 0; index < text.length; index++) {
    seed = Math.imul(seed ^ text.charCodeAt(index), 16_777_619);
  }
  return seed >>> 0 || 1;
};

/** Bytes from a xorshift seeded by the event, every value from 0 to 255. */
const binary = (eventId: string): Uint8Array => {
  const head = encoder.encode(`acme:${eventId}\n`);
  const bytes = new Uint8Array(head.length + binaryBytes);
  bytes.set(head);
  let state = seedOf(eventId);
  for (let index = head.length; index < bytes.length; index++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    bytes[index] = state & 0xff;
  }
  // Never valid text: a lone continuation byte, and a byte UTF-8 never uses.
  bytes[head.length] = 0x80;
  bytes[head.length + 1] = 0xff;
  return bytes;
};

/** The event as a provider's JSON payload. */
const payload = (
  provider: Provider,
  eventId: string,
  scenario: string,
  seconds: number,
) =>
  provider === "stripe"
    ? {
        id: eventId,
        object: "event",
        type: `acme.${scenario}`,
        created: seconds,
        livemode: false,
        data: { object: { id: eventId, object: "canary", scenario } },
      }
    : {
        action: scenario,
        acme: { event: eventId, scenario, sent: seconds },
        repository: { full_name: "acme/canary" },
      };

/** The body of an event. */
export const bodyOf = (input: {
  readonly kind: BodyKind;
  readonly provider: Provider;
  readonly eventId: string;
  readonly scenario: string;
  readonly seconds: number;
}): Uint8Array => {
  const event = payload(
    input.provider,
    input.eventId,
    input.scenario,
    input.seconds,
  );
  switch (input.kind) {
    case "json":
      return encoder.encode(JSON.stringify(event));
    case "large":
      return encoder.encode(
        JSON.stringify({
          ...event,
          padding: "acme-canary-".repeat(Math.ceil(largeBytes / 12)),
        }),
      );
    case "binary":
      return binary(input.eventId);
  }
};

/** SHA-256 of a body, in hex: what is stored and compared, never the body. */
export const hashOf = Effect.fn("Webhook.hashOf")(function* (body: Uint8Array) {
  const digest = yield* Digest.Digest;
  return yield* digest.digestHex(Digest.sha256, body);
});

/**
 * The webhook of an event, signed with the provider's secret: Acme's
 * signing secret, or the secret of a source the service verifies
 * (`providerSecret`). A forged one's body is changed after it is signed.
 * The event's token is always made with Acme's signing secret.
 */
export const build = Effect.fn("Webhook.build")(function* (input: {
  readonly kind: BodyKind;
  readonly provider: Provider;
  readonly eventId: string;
  readonly scenario: string;
  readonly sentAt: DateTime.Utc;
  readonly secret: string;
  readonly providerSecret?: string;
  readonly forged?: boolean;
}) {
  const seconds = Math.floor(DateTime.toEpochMillis(input.sentAt) / 1000);
  const signedBody = bodyOf({ ...input, seconds });
  const signature = yield* Signing.sign(
    input.provider,
    input.providerSecret ?? input.secret,
    signedBody,
    seconds,
  );
  const body = input.forged === true ? Signing.forge(signedBody) : signedBody;
  const token = yield* Signing.eventToken(input.secret, input.eventId);
  const github =
    input.provider === "github"
      ? {
          "x-github-event": input.scenario,
          "x-github-delivery": input.eventId,
        }
      : {};
  const webhook: Webhook = {
    headers: {
      "content-type":
        input.kind === "binary"
          ? "application/octet-stream"
          : "application/json",
      "user-agent": "Acme-Canary/1.0",
      [acmeEventHeader]: input.eventId,
      [acmeTokenHeader]: token,
      [hopHeader]: hopValue,
      [signature.name]: signature.value,
      ...github,
    },
    body,
  };
  return webhook;
});
