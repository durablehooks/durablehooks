/**
 * An environment's secrets as the object keeps them (docs/signatures.md):
 * a source's set, listed by its last four, rolled with an overlap and
 * removed; a destination's made the first time it is revealed, the same
 * after, rolled, and only for a destination routing has. Sign-in is off,
 * so whoever set one is `anyone`, as the API labels them. On the harness
 * (`support/ObjectHarness.ts`), through the client the API Worker calls.
 *
 * What only the API Worker shows stays in the integration layer
 * (`test/integration/signatures.test.ts`): `no-store` on every answer
 * under a secret's path, a secret with space around it or a previous one
 * kept past seven days refused, two first reveals at once giving one
 * secret (calls interleave only in workerd), and one environment's
 * secrets not another's.
 */
import { expect } from "bun:test";
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Redacted } from "effect";
import * as ObjectHarness from "./support/ObjectHarness.ts";
import { routingTo, urlOf } from "./support/Routes.ts";

/** Sets a source's secret as the API sets it, with sign-in off. */
const setSecret = (
  h: ObjectHarness.ObjectHarness,
  source: string,
  secret: string,
  keepPreviousSeconds = 0,
) =>
  h.client.setSourceSecret({
    source,
    secret: SigningSecret.make(secret),
    keepPreviousSeconds,
    setBy: "anyone",
  });

it.effect(
  "a source's secret is set, listed by its last four, rolled with an overlap, and removed",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }));

      const set = yield* setSecret(h, "stripe", "whsec_first_secret_1111");
      expect(set).toMatchObject({
        kind: "source",
        name: "stripe",
        lastFour: "1111",
        setBy: "anyone",
        previous: [],
      });

      const listed = yield* h.client.listSecrets();
      expect(listed).toEqual([set]);
      // Never the secret, as it leaves the object for the API Worker.
      expect(JSON.stringify(yield* h.object.listSecrets())).not.toContain(
        "whsec_first_secret",
      );

      // Rolled, keeping the old one a day.
      const before = yield* DateTime.now;
      const rolled = yield* setSecret(
        h,
        "stripe",
        "whsec_second_secret_2222",
        86_400,
      );
      expect(rolled.lastFour).toBe("2222");
      expect(rolled.previous.map((previous) => previous.lastFour)).toEqual([
        "1111",
      ]);
      // Exactly a day from the roll: the clock does not move here.
      expect(
        DateTime.toEpochMillis(rolled.previous[0]!.acceptedUntil) -
          DateTime.toEpochMillis(before),
      ).toBe(86_400_000);
      expect((yield* h.client.listSecrets())[0]?.lastFour).toBe("2222");

      yield* h.client.removeSourceSecret("stripe");
      expect(yield* h.client.listSecrets()).toEqual([]);
      const again = yield* h.client
        .removeSourceSecret("stripe")
        .pipe(Effect.flip);
      expect(again).toMatchObject({ _tag: "SecretNotFound", name: "stripe" });
    }),
);

it.effect(
  "a destination's secret is made the first time it is revealed, the same after, and rolled",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }));
      expect(yield* h.client.listSecrets()).toEqual([]);

      const one = yield* h.client.revealDestinationSecret("app", "anyone");
      const two = yield* h.client.revealDestinationSecret("app", "anyone");
      const text = Redacted.value(one.secret);

      expect(text).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
      expect(Redacted.value(two.secret)).toBe(text);
      expect(one.record).toMatchObject({
        kind: "destination",
        name: "app",
        lastFour: text.slice(-4),
        setBy: "anyone",
      });

      const rolled = yield* h.client.rollDestinationSecret({
        destination: "app",
        keepPreviousSeconds: 3_600,
        setBy: "anyone",
      });
      const now = yield* h.client.revealDestinationSecret("app", "anyone");
      expect(Redacted.value(rolled.secret)).not.toBe(text);
      expect(Redacted.value(now.secret)).toBe(Redacted.value(rolled.secret));
      const listed = yield* h.client.listSecrets();
      expect(
        listed.map((summary) => [
          summary.kind,
          summary.name,
          summary.lastFour,
          summary.previous.map((previous) => previous.lastFour),
        ]),
      ).toEqual([
        ["destination", "app", rolled.record.lastFour, [text.slice(-4)]],
      ]);
    }),
);

it.effect(
  "a destination routing does not have is refused, and none is made for it",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }));

      const revealed = yield* h.client
        .revealDestinationSecret("nowhere", "anyone")
        .pipe(Effect.flip);
      const rolled = yield* h.client
        .rollDestinationSecret({
          destination: "nowhere",
          keepPreviousSeconds: 0,
          setBy: "anyone",
        })
        .pipe(Effect.flip);

      expect(revealed).toMatchObject({
        _tag: "DestinationNotFound",
        name: "nowhere",
      });
      expect(rolled._tag).toBe("DestinationNotFound");
      expect(yield* h.client.listSecrets()).toEqual([]);
    }),
);
