/**
 * The headers a delivery carries for signatures, row by row of the table
 * "What a delivery carries" (docs/signatures.md). Every signature that
 * arrives is checked here as its receiver would check it: with
 * `node:crypto`, the way the provider or Standard Webhooks says, never
 * with the code under test. The HMACs run on crypto that answers at once,
 * and count themselves, since a 5 MiB body is signed once per key.
 */
import { createHmac } from "node:crypto";
import { describe, expect } from "bun:test";
import { CryptoAtOnce } from "@durablehooks/testing/CryptoAtOnce";
import { it } from "@durablehooks/testing/it";
import {
  type Array as Arr,
  type DateTime,
  Effect,
  Layer,
  Option,
} from "effect";
import { Mac, SecureRandom } from "effect/crypto";
import * as DeliveryHeaders from "../src/domain/DeliveryHeaders.ts";
import type { Key } from "../src/domain/Key.ts";
import type { Scheme } from "../src/domain/Scheme.ts";
import type { Headers } from "../src/domain/SignedRequest.ts";
import {
  atSeconds,
  bytes,
  keysOf,
  nodeHmac,
  schemeOf,
  whsecBytes,
} from "./support.ts";

const destinationSecret = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
const previousDestinationSecret = `whsec_${Buffer.from("the destination's previous secret").toString("base64")}`;
const stripeSecret = "whsec_stripe_endpoint_secret";
const senderSecret = `whsec_${Buffer.from("the sender's own secret").toString("base64")}`;
const deliveryId = "dlv_01JEXAMPLEDELIVERY0000000";
const body = '{"id":"evt_1","type":"payment_intent.succeeded"}';
/** When the webhook was signed and received; the hand-out is later. */
const sent = 1_750_000_000;
const now = sent + 600;

const ours = (
  ...secrets: [string, ...Array<string>]
): Arr.NonEmptyReadonlyArray<Key> =>
  keysOf(schemeOf("standard-webhooks"), ...secrets);

/** Ours, as a Standard Webhooks library expects it. */
const standardSignature = (
  secret: string,
  id: string,
  seconds: number,
  signed: string | Uint8Array = body,
) =>
  `v1,${createHmac("sha256", whsecBytes(secret))
    .update(`${id}.${seconds}.`)
    .update(signed)
    .digest("base64")}`;

/** Stripe's `v1`, as `stripe.webhooks.constructEvent` expects it. */
const stripeV1 = (seconds: number) =>
  nodeHmac("sha256", stripeSecret, `${seconds}.${body}`, "hex");

const verified = (scheme: string): DeliveryHeaders.StoredVerdict => ({
  status: "verified",
  scheme,
});
const failed = (scheme: string): DeliveryHeaders.StoredVerdict => ({
  status: "failed",
  scheme,
});

/** The fresh keys a source has, under its scheme. */
const freshWith = (scheme: Scheme, ...secrets: [string, ...Array<string>]) =>
  Option.some({ scheme, keys: keysOf(scheme, ...secrets) });

const make = (input: {
  readonly headers: Headers;
  readonly body?: Uint8Array;
  readonly verdict?: DeliveryHeaders.StoredVerdict | null;
  readonly scheme?: Scheme;
  readonly sourceSecrets?: [string, ...Array<string>];
  readonly destination?: [string, ...Array<string>];
  readonly at?: DateTime.Utc;
}) => {
  const verdict = input.verdict ?? null;
  const remade = DeliveryHeaders.remakes(verdict, input.scheme);
  return DeliveryHeaders.make({
    deliveryId,
    request: { headers: input.headers, body: input.body ?? bytes(body) },
    at: input.at ?? atSeconds(now),
    verdict,
    fresh:
      Option.isSome(remade) && input.sourceSecrets !== undefined
        ? freshWith(remade.value, ...input.sourceSecrets)
        : Option.none(),
    ours: ours(...(input.destination ?? [destinationSecret])),
  });
};

/** Every HMAC made, by the size of what it covered. */
const counted = () => {
  const sizes: Array<number> = [];
  const layer = Mac.layerWebCryptoWith({
    hmac: (hash, key, data) => {
      sizes.push(data.length);
      return new Uint8Array(
        createHmac(hash === "SHA-256" ? "sha256" : "sha512", key)
          .update(data)
          .digest(),
      );
    },
  }).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto));
  return { sizes, layer };
};

const run = <A, E>(effect: Effect.Effect<A, E, Mac.Mac>) =>
  Effect.provide(effect, CryptoAtOnce);

describe("DeliveryHeaders", () => {
  it.effect(
    "a request not checked: ours over the delivery's id and now, nothing else",
    () =>
      Effect.gen(function* () {
        const made = yield* run(
          make({ headers: { "stripe-signature": `t=${sent},v1=abc` } }),
        );
        expect(made.fresh).toBe(false);
        expect(made.headers).toEqual({
          "webhook-id": deliveryId,
          "webhook-timestamp": String(now),
          "webhook-signature": standardSignature(
            destinationSecret,
            deliveryId,
            now,
          ),
        });
      }),
  );

  it.effect(
    "verified, a scheme with a timestamp: the provider's made fresh, now, and ours",
    () =>
      Effect.gen(function* () {
        const stripe = schemeOf("stripe");
        const made = yield* run(
          make({
            headers: { "stripe-signature": `t=${sent},v1=${stripeV1(sent)}` },
            verdict: verified("stripe"),
            scheme: stripe,
            sourceSecrets: [stripeSecret],
          }),
        );
        expect(made.fresh).toBe(true);
        expect(made.headers["stripe-signature"]).toBe(
          `t=${now},v1=${stripeV1(now)}`,
        );
        expect(made.headers["webhook-id"]).toBe(deliveryId);
        expect(made.headers["webhook-signature"]).toBe(
          standardSignature(destinationSecret, deliveryId, now),
        );
        expect(made.headers[DeliveryHeaders.verifiedHeader]).toBe("true");
      }),
  );

  it.effect(
    "verified with a rolled source secret: every secret in force signs",
    () =>
      Effect.gen(function* () {
        const older = "whsec_older_stripe_secret";
        const made = yield* run(
          make({
            headers: { "stripe-signature": `t=${sent},v1=x` },
            verdict: verified("stripe"),
            scheme: schemeOf("stripe"),
            sourceSecrets: [stripeSecret, older],
          }),
        );
        expect(made.headers["stripe-signature"]).toBe(
          `t=${now},v1=${stripeV1(now)},v1=${nodeHmac("sha256", older, `${now}.${body}`, "hex")}`,
        );
      }),
  );

  it.effect("verified, a scheme without a timestamp: as sent, and ours", () =>
    Effect.gen(function* () {
      const github = schemeOf("github");
      const made = yield* run(
        make({
          headers: { "x-hub-signature-256": "sha256=abc" },
          verdict: verified("github"),
          scheme: github,
          sourceSecrets: ["github secret"],
        }),
      );
      expect(made.fresh).toBe(false);
      expect(made.headers["x-hub-signature-256"]).toBeUndefined();
      expect(Object.keys(made.headers).sort()).toEqual([
        "webhook-id",
        "webhook-signature",
        "webhook-timestamp",
        DeliveryHeaders.verifiedHeader,
      ]);
      expect(made.headers[DeliveryHeaders.verifiedHeader]).toBe("true");
    }),
  );

  it.effect(
    "failed under report: as sent, never made fresh, and said to have failed",
    () =>
      Effect.gen(function* () {
        const stripe = schemeOf({ as: "stripe", mode: "report" });
        expect(
          Option.isNone(DeliveryHeaders.remakes(failed("stripe"), stripe)),
        ).toBe(true);
        const made = yield* run(
          make({
            headers: { "stripe-signature": `t=${sent},v1=forged` },
            verdict: failed("stripe"),
            scheme: stripe,
            sourceSecrets: [stripeSecret],
          }),
        );
        expect(made.fresh).toBe(false);
        expect(made.headers["stripe-signature"]).toBeUndefined();
        expect(made.headers[DeliveryHeaders.verifiedHeader]).toBe("false");
        expect(made.headers["webhook-id"]).toBe(deliveryId);
      }),
  );

  it.effect(
    "verified as standard-webhooks: the sender's id, now, the source's signature and ours",
    () =>
      Effect.gen(function* () {
        const senderId = "msg_2KWPBgLlAfxdpx2AI54pPJ85f4W";
        const made = yield* run(
          make({
            headers: {
              "webhook-id": senderId,
              "webhook-timestamp": String(sent),
              "webhook-signature": standardSignature(
                senderSecret,
                senderId,
                sent,
              ),
            },
            verdict: verified("standard-webhooks"),
            scheme: schemeOf("standard-webhooks"),
            sourceSecrets: [senderSecret],
          }),
        );
        expect(made.fresh).toBe(true);
        expect(made.headers).toEqual({
          "webhook-id": senderId,
          "webhook-timestamp": String(now),
          "webhook-signature": `${standardSignature(senderSecret, senderId, now)} ${standardSignature(destinationSecret, senderId, now)}`,
          [DeliveryHeaders.verifiedHeader]: "true",
        });
      }),
  );

  it.effect(
    "not checked, carrying webhook-*: the sender's id and time kept, ours beside its signature",
    () =>
      Effect.gen(function* () {
        const senderId = "msg_from_sender";
        const theirs = standardSignature(senderSecret, senderId, sent);
        const made = yield* run(
          make({
            headers: {
              "webhook-id": senderId,
              "webhook-timestamp": String(sent),
              "webhook-signature": theirs,
            },
          }),
        );
        expect(made.headers).toEqual({
          "webhook-id": senderId,
          "webhook-timestamp": String(sent),
          "webhook-signature": `${theirs} ${standardSignature(destinationSecret, senderId, sent)}`,
        });
      }),
  );

  it.effect(
    "failed under report as standard-webhooks: the sender's kept, ours beside, nothing made fresh",
    () =>
      Effect.gen(function* () {
        const senderId = "msg_forged";
        const theirs = "v1,Zm9yZ2Vk";
        const made = yield* run(
          make({
            headers: {
              "webhook-id": senderId,
              "webhook-timestamp": String(sent),
              "webhook-signature": theirs,
            },
            verdict: failed("standard-webhooks"),
            scheme: schemeOf({ as: "standard-webhooks", mode: "report" }),
            sourceSecrets: [senderSecret],
          }),
        );
        expect(made.fresh).toBe(false);
        expect(made.headers["webhook-timestamp"]).toBe(String(sent));
        expect(made.headers["webhook-signature"]).toBe(
          `${theirs} ${standardSignature(destinationSecret, senderId, sent)}`,
        );
        expect(made.headers[DeliveryHeaders.verifiedHeader]).toBe("false");
      }),
  );

  // A sender that uses any of the three names for something else keeps
  // what it sent, byte for byte, and gets no signature of ours: we never
  // replace a header a sender sent, but to make fresh one we verified.
  const notStandard = [
    ["only some of the three", { "webhook-signature": "v1,abc" }],
    [
      "only webhook-signature, in hex",
      {
        "webhook-signature":
          "5257a869e7ecebeda32affa62cdca3fa51cad7e77a0e56ff536d0ce8e108d8bd",
      },
    ],
    ["only webhook-id", { "webhook-id": "the sender's own id" }],
    ["only webhook-timestamp", { "webhook-timestamp": String(sent) }],
    [
      "a timestamp with a leading zero",
      {
        "webhook-id": "msg_1",
        "webhook-timestamp": `0${sent}`,
        "webhook-signature": "v1,abc",
      },
    ],
    [
      "a timestamp that is not seconds",
      {
        "webhook-id": "msg_1",
        "webhook-timestamp": "2025-01-01T00:00:00Z",
        "webhook-signature": "v1,abc",
      },
    ],
    [
      "a signature list that does not parse",
      {
        "webhook-id": "msg_1",
        "webhook-timestamp": String(sent),
        "webhook-signature": "sha256=abc",
      },
    ],
    [
      "an id with a space",
      {
        "webhook-id": "msg 1",
        "webhook-timestamp": String(sent),
        "webhook-signature": "v1,abc",
      },
    ],
    [
      "an empty id",
      {
        "webhook-id": "",
        "webhook-timestamp": String(sent),
        "webhook-signature": "v1,abc",
      },
    ],
  ] as const;
  for (const [what, headers] of notStandard) {
    it.effect(
      `a request carrying ${what}: the sender's go as sent, and ours is not added`,
      () =>
        Effect.gen(function* () {
          const made = yield* run(make({ headers }));
          expect(made.headers).toEqual({});
          expect(made.fresh).toBe(false);
        }),
    );
  }

  it.effect(
    "verified as a custom hmac in webhook-signature: as sent, ours not added, said verified",
    () =>
      Effect.gen(function* () {
        const custom = schemeOf({
          as: "hmac",
          algorithm: "sha256",
          encoding: "hex",
          signature: { header: "webhook-signature" },
          signed: ["body"],
        });
        const made = yield* run(
          make({
            headers: {
              "webhook-signature": nodeHmac("sha256", "custom", body, "hex"),
            },
            verdict: verified(custom.name),
            scheme: custom,
            sourceSecrets: ["custom"],
          }),
        );
        expect(made.headers).toEqual({
          [DeliveryHeaders.verifiedHeader]: "true",
        });
      }),
  );

  // A verified id was signed by the sender and arrived as a header: it is
  // signed again as it was read, whatever it holds, so the source's fresh
  // signature and ours are both made over it.
  for (const senderId of ["msg 1", "msg_é_1"]) {
    it.effect(
      `verified as standard-webhooks with the id ${JSON.stringify(senderId)}: made fresh over it, ours beside`,
      () =>
        Effect.gen(function* () {
          const made = yield* run(
            make({
              headers: {
                "webhook-id": senderId,
                "webhook-timestamp": String(sent),
                "webhook-signature": standardSignature(
                  senderSecret,
                  senderId,
                  sent,
                ),
              },
              verdict: verified("standard-webhooks"),
              scheme: schemeOf("standard-webhooks"),
              sourceSecrets: [senderSecret],
            }),
          );
          expect(made.fresh).toBe(true);
          expect(made.headers).toEqual({
            "webhook-id": senderId,
            "webhook-timestamp": String(now),
            "webhook-signature": `${standardSignature(senderSecret, senderId, now)} ${standardSignature(destinationSecret, senderId, now)}`,
            [DeliveryHeaders.verifiedHeader]: "true",
          });
        }),
    );
  }

  it.effect(
    "verified as svix: fresh svix-* with the sender's id, and ours under webhook-* with the delivery's",
    () =>
      Effect.gen(function* () {
        const svixId = "msg_p5jXN8AQM9LWM0D4loKWxJek";
        const svixSecret = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
        const made = yield* run(
          make({
            headers: {
              "svix-id": svixId,
              "svix-timestamp": String(sent),
              "svix-signature": standardSignature(svixSecret, svixId, sent),
            },
            verdict: verified("svix"),
            scheme: schemeOf("svix"),
            sourceSecrets: [svixSecret],
          }),
        );
        expect(made.headers).toEqual({
          "svix-id": svixId,
          "svix-timestamp": String(now),
          "svix-signature": standardSignature(svixSecret, svixId, now),
          "webhook-id": deliveryId,
          "webhook-timestamp": String(now),
          "webhook-signature": standardSignature(
            destinationSecret,
            deliveryId,
            now,
          ),
          [DeliveryHeaders.verifiedHeader]: "true",
        });
      }),
  );

  it.effect(
    "a source whose verify changed or was removed since: as sent, still said verified",
    () =>
      Effect.gen(function* () {
        const headers = { "stripe-signature": `t=${sent},v1=abc` };
        for (const scheme of [schemeOf("github"), undefined]) {
          expect(
            Option.isNone(DeliveryHeaders.remakes(verified("stripe"), scheme)),
          ).toBe(true);
          const made = yield* run(
            make({
              headers,
              verdict: verified("stripe"),
              ...(scheme === undefined ? {} : { scheme }),
              sourceSecrets: ["github secret"],
            }),
          );
          expect(made.fresh).toBe(false);
          expect(made.headers["stripe-signature"]).toBeUndefined();
          expect(made.headers[DeliveryHeaders.verifiedHeader]).toBe("true");
        }
      }),
  );

  it.effect("a source with no secret in force now: as sent", () =>
    Effect.gen(function* () {
      const made = yield* run(
        make({
          headers: { "stripe-signature": `t=${sent},v1=abc` },
          verdict: verified("stripe"),
          scheme: schemeOf("stripe"),
        }),
      );
      expect(made.fresh).toBe(false);
      expect(made.headers["stripe-signature"]).toBeUndefined();
    }),
  );

  it.effect(
    "a destination with a current and a previous secret: two signatures, each verifies",
    () =>
      Effect.gen(function* () {
        const made = yield* run(
          make({
            headers: {},
            destination: [destinationSecret, previousDestinationSecret],
          }),
        );
        expect(made.headers["webhook-signature"]).toBe(
          `${standardSignature(destinationSecret, deliveryId, now)} ${standardSignature(previousDestinationSecret, deliveryId, now)}`,
        );
      }),
  );

  it.effect("a body of zero bytes is signed", () =>
    Effect.gen(function* () {
      const made = yield* run(make({ headers: {}, body: new Uint8Array(0) }));
      expect(made.headers["webhook-signature"]).toBe(
        standardSignature(destinationSecret, deliveryId, now, ""),
      );
    }),
  );

  it.effect(
    "a 5 MiB body is one HMAC per key, over the body and the prefix only",
    () =>
      Effect.gen(function* () {
        const large = new Uint8Array(5 * 1024 * 1024).fill(97);
        const { sizes, layer } = counted();
        const stripeOver = (seconds: number) =>
          createHmac("sha256", stripeSecret)
            .update(`${seconds}.`)
            .update(large)
            .digest("hex");
        const made = yield* Effect.provide(
          make({
            headers: { "stripe-signature": `t=${sent},v1=x` },
            body: large,
            verdict: verified("stripe"),
            scheme: schemeOf("stripe"),
            sourceSecrets: [stripeSecret],
            destination: [destinationSecret, previousDestinationSecret],
          }),
          layer,
        );
        // One for Stripe's, one for each of the destination's two keys.
        expect(sizes.length).toBe(3);
        const stripePrefix = `${now}.`.length;
        const oursPrefix = `${deliveryId}.${now}.`.length;
        expect(sizes).toEqual([
          stripePrefix + large.length,
          oursPrefix + large.length,
          oursPrefix + large.length,
        ]);
        expect(made.headers["stripe-signature"]).toBe(
          `t=${now},v1=${stripeOver(now)}`,
        );
        expect(made.headers["webhook-signature"]).toBe(
          `${standardSignature(destinationSecret, deliveryId, now, large)} ${standardSignature(previousDestinationSecret, deliveryId, now, large)}`,
        );
      }),
  );

  it.effect(
    "a signature made fresh verifies as the provider's check does",
    () =>
      Effect.gen(function* () {
        const stripe = schemeOf("stripe");
        const made = yield* run(
          make({
            headers: { "stripe-signature": `t=${sent},v1=x` },
            verdict: verified("stripe"),
            scheme: stripe,
            sourceSecrets: [stripeSecret],
          }),
        );
        // Stripe's library: the `t` and every `v1` from the header, an HMAC
        // of `<t>.<body>` with the endpoint's secret as text.
        const header = made.headers["stripe-signature"] ?? "";
        const fields = header.split(",").map((field) => field.split("="));
        const t = fields.find(([name]) => name === "t")?.[1];
        const v1s = fields.filter(([name]) => name === "v1").map(([, v]) => v);
        expect(Number(t)).toBe(now);
        expect(v1s).toContain(stripeV1(Number(t)));
      }),
  );
});

/**
 * What was added, described for a person (docs/timeline.md, "An
 * attempt's detail"): one entry per header set, in order, and never a
 * signature's value, nor any part of one.
 */
describe("what a delivery's headers say of themselves", () => {
  const lastFourOf = (secret: string) => secret.slice(-4);
  const destination = {
    _tag: "Ours",
    secrets: [{ lastFour: lastFourOf(destinationSecret), standing: "current" }],
  } as const;

  /** Each header described once, in order, and no signature kept. */
  const describedWhole = (made: DeliveryHeaders.DeliveryHeaders) => {
    expect(made.added.map((header) => header.name)).toEqual(
      Object.keys(made.headers),
    );
    const kept = JSON.stringify(made.added);
    for (const header of made.added) {
      if (header._tag !== "Signature") continue;
      const value = made.headers[header.name] ?? "";
      for (const part of value.split(/[ ,=]/).filter((p) => p.length > 12)) {
        expect(kept).not.toContain(part);
      }
    }
  };

  it.effect("not checked: ours, with the destination's secret", () =>
    Effect.gen(function* () {
      const made = yield* run(make({ headers: {} }));
      describedWhole(made);
      expect(made.added).toEqual([
        { _tag: "Shown", name: "webhook-id", value: deliveryId },
        { _tag: "Shown", name: "webhook-timestamp", value: String(now) },
        {
          _tag: "Signature",
          name: "webhook-signature",
          signers: [destination],
        },
      ]);
    }),
  );

  it.effect("a destination's secret rolled: both, the current first", () =>
    Effect.gen(function* () {
      const made = yield* run(
        make({
          headers: {},
          destination: [destinationSecret, previousDestinationSecret],
        }),
      );
      describedWhole(made);
      expect(made.added.at(-1)).toEqual({
        _tag: "Signature",
        name: "webhook-signature",
        signers: [
          {
            _tag: "Ours",
            secrets: [
              { lastFour: lastFourOf(destinationSecret), standing: "current" },
              {
                lastFour: lastFourOf(previousDestinationSecret),
                standing: "previous",
              },
            ],
          },
        ],
      });
    }),
  );

  it.effect(
    "verified as Stripe: its header made fresh, with the source's secret",
    () =>
      Effect.gen(function* () {
        const made = yield* run(
          make({
            headers: { "stripe-signature": `t=${sent},v1=${stripeV1(sent)}` },
            verdict: verified("stripe"),
            scheme: schemeOf("stripe"),
            sourceSecrets: [stripeSecret],
          }),
        );
        describedWhole(made);
        expect(made.added[0]).toEqual({
          _tag: "Signature",
          name: "stripe-signature",
          signers: [
            {
              _tag: "Fresh",
              scheme: "stripe",
              secrets: [
                { lastFour: lastFourOf(stripeSecret), standing: "current" },
              ],
            },
          ],
        });
        expect(made.added.at(-1)).toEqual({
          _tag: "Shown",
          name: DeliveryHeaders.verifiedHeader,
          value: "true",
        });
      }),
  );

  it.effect(
    "verified as Stripe in the second it was sent: still described, never its value",
    () =>
      Effect.gen(function* () {
        // Made fresh in the same second with the same secret, Stripe's
        // header is the sender's to the byte: it is a signature still.
        const header = `t=${now},v1=${stripeV1(now)}`;
        const made = yield* run(
          make({
            headers: { "stripe-signature": header },
            verdict: verified("stripe"),
            scheme: schemeOf("stripe"),
            sourceSecrets: [stripeSecret],
          }),
        );
        expect(made.headers["stripe-signature"]).toBe(header);
        describedWhole(made);
        expect(made.added[0]).toMatchObject({
          _tag: "Signature",
          name: "stripe-signature",
        });
        expect(JSON.stringify(made.added)).not.toContain(stripeV1(now));
      }),
  );

  it.effect(
    "a source's secret rolled: only the secrets that signed are named",
    () =>
      Effect.gen(function* () {
        const previousStripe = "whsec_stripe_previous_endpoint_secret";
        const header = { "stripe-signature": `t=${sent},v1=${stripeV1(sent)}` };
        // Stripe carries a `v1` per secret: both signed, the current first.
        const stripe = yield* run(
          make({
            headers: header,
            verdict: verified("stripe"),
            scheme: schemeOf("stripe"),
            sourceSecrets: [stripeSecret, previousStripe],
          }),
        );
        describedWhole(stripe);
        expect(stripe.added[0]).toEqual({
          _tag: "Signature",
          name: "stripe-signature",
          signers: [
            {
              _tag: "Fresh",
              scheme: "stripe",
              secrets: [
                { lastFour: lastFourOf(stripeSecret), standing: "current" },
                { lastFour: lastFourOf(previousStripe), standing: "previous" },
              ],
            },
          ],
        });

        // An HMAC whose header carries one signature: the current secret
        // signed alone, so it alone is named.
        const single = schemeOf({
          as: "hmac",
          algorithm: "sha256",
          encoding: "hex",
          signature: { header: "x-acme-signature", field: "v1" },
          timestamp: {
            header: "x-acme-signature",
            field: "t",
            toleranceSeconds: 300,
          },
          signed: ["timestamp", { literal: "." }, "body"],
        });
        const acmeSecret = "the current acme secret";
        const acme = yield* run(
          make({
            headers: {
              "x-acme-signature": `t=${sent},v1=${nodeHmac("sha256", acmeSecret, `${sent}.${body}`, "hex")}`,
            },
            verdict: verified(single.name),
            scheme: single,
            sourceSecrets: [acmeSecret, "the previous acme secret"],
          }),
        );
        describedWhole(acme);
        expect(acme.headers["x-acme-signature"]).toBe(
          `t=${now},v1=${nodeHmac("sha256", acmeSecret, `${now}.${body}`, "hex")}`,
        );
        expect(acme.added[0]).toEqual({
          _tag: "Signature",
          name: "x-acme-signature",
          signers: [
            {
              _tag: "Fresh",
              scheme: "hmac",
              secrets: [
                { lastFour: lastFourOf(acmeSecret), standing: "current" },
              ],
            },
          ],
        });
      }),
  );

  it.effect(
    "verified as Svix: its id and time shown, its signature described",
    () =>
      Effect.gen(function* () {
        const made = yield* run(
          make({
            headers: {
              "svix-id": "msg_p5jXN8AQM9LWM0D4loKWxJek",
              "svix-timestamp": String(sent),
              "svix-signature": "v1,abc",
            },
            verdict: verified("svix"),
            scheme: schemeOf("svix"),
            sourceSecrets: [senderSecret],
          }),
        );
        describedWhole(made);
        expect(made.added.slice(0, 3)).toEqual([
          { _tag: "Shown", name: "svix-timestamp", value: String(now) },
          {
            _tag: "Shown",
            name: "svix-id",
            value: "msg_p5jXN8AQM9LWM0D4loKWxJek",
          },
          {
            _tag: "Signature",
            name: "svix-signature",
            signers: [
              {
                _tag: "Fresh",
                scheme: "svix",
                secrets: [
                  { lastFour: lastFourOf(senderSecret), standing: "current" },
                ],
              },
            ],
          },
        ]);
      }),
  );

  it.effect(
    "verified as standard-webhooks: the source's made fresh, and ours beside it",
    () =>
      Effect.gen(function* () {
        const senderId = "msg_2KWPBgLlAfxdpx2AI54pPJ85f4W";
        const made = yield* run(
          make({
            headers: {
              "webhook-id": senderId,
              "webhook-timestamp": String(sent),
              "webhook-signature": standardSignature(
                senderSecret,
                senderId,
                sent,
              ),
            },
            verdict: verified("standard-webhooks"),
            scheme: schemeOf("standard-webhooks"),
            sourceSecrets: [senderSecret],
          }),
        );
        describedWhole(made);
        // In the order the provider's `sign` wrote them, ours over them.
        expect(made.added).toEqual([
          { _tag: "Shown", name: "webhook-timestamp", value: String(now) },
          { _tag: "Shown", name: "webhook-id", value: senderId },
          {
            _tag: "Signature",
            name: "webhook-signature",
            signers: [
              {
                _tag: "Fresh",
                scheme: "standard-webhooks",
                secrets: [
                  { lastFour: lastFourOf(senderSecret), standing: "current" },
                ],
              },
              destination,
            ],
          },
          {
            _tag: "Shown",
            name: DeliveryHeaders.verifiedHeader,
            value: "true",
          },
        ]);
      }),
  );

  it.effect("not checked, carrying webhook-*: the sender's, then ours", () =>
    Effect.gen(function* () {
      const senderId = "msg_from_sender";
      const made = yield* run(
        make({
          headers: {
            "webhook-id": senderId,
            "webhook-timestamp": String(sent),
            "webhook-signature": standardSignature(
              senderSecret,
              senderId,
              sent,
            ),
          },
        }),
      );
      describedWhole(made);
      expect(made.added.at(-1)).toEqual({
        _tag: "Signature",
        name: "webhook-signature",
        signers: [{ _tag: "Senders" }, destination],
      });
    }),
  );

  it.effect(
    "carrying webhook-* that are not a whole set: nothing of ours to say",
    () =>
      Effect.gen(function* () {
        const made = yield* run(
          make({
            headers: { "webhook-signature": "v1,abc" },
            verdict: failed("stripe"),
          }),
        );
        describedWhole(made);
        expect(made.added).toEqual([
          {
            _tag: "Shown",
            name: DeliveryHeaders.verifiedHeader,
            value: "false",
          },
        ]);
      }),
  );
});
