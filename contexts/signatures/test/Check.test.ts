/**
 * A check as a person reads it, and as it crosses the Worker and object
 * boundary: each reason's sentence with and without a preset's hint, and
 * a check that survives JSON and structured clone as plain data, holding
 * no signature.
 */
import { describe, expect, test } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect, Schema } from "effect";
import { Check, noSecret } from "../src/domain/Check.ts";
import {
  duration,
  MalformedHeader,
  MissingHeader,
  NoMatch,
  NoSecret,
  sentence,
  TimestampOutside,
} from "../src/domain/FailureReason.ts";
import { KeyLabel } from "../src/domain/KeyLabel.ts";
import * as Presets from "../src/domain/Presets.ts";
import { atSeconds, check, keysOf, nodeHmac, schemeOf } from "./support.ts";

const current = new KeyLabel({ lastFour: "9f2c", standing: "current" });
const previous = new KeyLabel({ lastFour: "1a2b", standing: "previous" });

describe("the sentence a person reads", () => {
  test("says each reason, as the design's table does", () => {
    expect(sentence(new NoSecret())).toBe(
      "No signing secret was configured for this check.",
    );
    expect(sentence(new MissingHeader({ header: "stripe-signature" }))).toBe(
      "No stripe-signature header. Is this sender the provider the source names?",
    );
    expect(
      sentence(
        new MalformedHeader({
          header: "x-signature",
          problem: "it has no v1 field",
        }),
      ),
    ).toBe(
      "The x-signature header could not be read as this scheme writes it: it has no v1 field.",
    );
    expect(
      sentence(
        new TimestampOutside({ differenceSeconds: 600, toleranceSeconds: 300 }),
      ),
    ).toBe("Signed 10 minutes before it arrived; 5 minutes allowed.");
    expect(
      sentence(
        new TimestampOutside({ differenceSeconds: -90, toleranceSeconds: 60 }),
      ),
    ).toBe("Signed 90 seconds after it arrived; 60 seconds allowed.");
  });

  test("names the secrets tried by their last four", () => {
    expect(
      sentence(new NoMatch({ compared: "signature", tried: [current] })),
    ).toBe("No signature matched the secret ending 9f2c.");
    expect(
      sentence(
        new NoMatch({ compared: "signature", tried: [current, previous] }),
      ),
    ).toBe(
      "No signature matched the secret ending 9f2c, nor the previous one ending 1a2b.",
    );
    expect(
      sentence(
        new NoMatch({
          compared: "token",
          tried: [current, previous, previous],
        }),
      ),
    ).toBe("The token is not the secret ending 9f2c, nor the 2 previous ones.");
  });

  test("names the provider, and adds its hint for the reason", () => {
    const stripe = Presets.presets.stripe;
    expect(
      sentence(
        new NoMatch({ compared: "signature", tried: [current] }),
        stripe,
      ),
    ).toBe(
      "No signature matched the secret ending 9f2c. Each Stripe endpoint has its own secret, test mode and live mode differ, and `stripe listen` signs with a secret of its own.",
    );
    expect(
      sentence(new MissingHeader({ header: "stripe-signature" }), stripe),
    ).toBe("No stripe-signature header. Is this sender Stripe?");
    expect(
      schemeOf("github").sentence(
        new MissingHeader({ header: "x-hub-signature-256" }),
      ),
    ).toBe(
      "No x-hub-signature-256 header. Is this sender GitHub? GitHub signs a webhook only when it has a secret: set one in its settings.",
    );
  });

  test("writes a span of time", () => {
    expect(duration(1)).toBe("1 second");
    expect(duration(119)).toBe("119 seconds");
    expect(duration(-300)).toBe("5 minutes");
    expect(duration(7_199)).toBe("119 minutes");
    expect(duration(7_200)).toBe("2 hours");
    expect(duration(60_000_000)).toBe("694 days");
  });
});

describe("a check as data", () => {
  const encode = Schema.encodeSync(Schema.toCodecJson(Check));
  const decode = Schema.decodeUnknownSync(Schema.toCodecJson(Check));
  const secret = "whsec_a_secret_that_must_not_leak";
  const t = 1_750_000_000;
  const body = "{}";

  it.effect(
    "crosses as JSON and structured clone, and comes back the same",
    () =>
      Effect.gen(function* () {
        const stripe = schemeOf("stripe");
        for (const arrived of [t, t + 1000]) {
          const checked = yield* check(
            stripe,
            {
              headers: {
                "stripe-signature": `t=${t},v1=${nodeHmac("sha256", "whsec_other", `${t}.${body}`, "hex")}`,
              },
              body,
            },
            keysOf(stripe, secret),
            atSeconds(arrived),
          );
          const json = encode(checked);
          expect(structuredClone(json)).toEqual(json);
          expect(decode(JSON.parse(JSON.stringify(json)))).toEqual(checked);
        }
        expect(decode(encode(noSecret))).toEqual(noSecret);
      }),
  );

  it.effect("holds neither the secret nor the signature expected", () =>
    Effect.gen(function* () {
      const stripe = schemeOf("stripe");
      const expected = nodeHmac("sha256", secret, `${t}.${body}`, "hex");
      for (const given of ["0".repeat(64), expected]) {
        const checked = yield* check(
          stripe,
          { headers: { "stripe-signature": `t=${t},v1=${given}` }, body },
          keysOf(stripe, secret),
          atSeconds(t),
        );
        const text = JSON.stringify(encode(checked));
        expect(text).not.toContain(expected);
        expect(text).not.toContain(secret);
        expect(text).not.toContain(given);
      }
    }),
  );
});
