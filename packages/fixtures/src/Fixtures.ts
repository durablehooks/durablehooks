/**
 * The registry: every fixture, the one list `dh trigger` and the
 * dashboard's **Send test event** read (docs/signatures.md, "Fixtures").
 * Adding a provider's events is a file in `providers/` and its line here.
 *
 * A fixture names its provider by a preset's name, so a source that
 * verifies as `stripe` is offered Stripe's events. This package does not
 * import the presets' registry (it imports only `effect`, and runs in a
 * browser as in Bun); its test checks every provider is a preset.
 */
import { DateTime, Effect, Option } from "effect";
import { SecureRandom } from "effect/crypto";
import type { Built, Fixture } from "./Fixture.ts";
import * as Fresh from "./Fresh.ts";
import { githubFixtures } from "./providers/GitHub.ts";
import { polarFixtures } from "./providers/Polar.ts";
import { shopifyFixtures } from "./providers/Shopify.ts";
import { stripeFixtures } from "./providers/Stripe.ts";

/** Every fixture, by provider, each provider's in the order it lists them. */
export const fixtures: ReadonlyArray<Fixture> = [
  ...stripeFixtures,
  ...githubFixtures,
  ...shopifyFixtures,
  ...polarFixtures,
];

/** The providers that have fixtures, in the registry's order. */
export const providers: ReadonlyArray<string> = [
  ...new Set(fixtures.map((fixture) => fixture.provider)),
];

/** A provider's fixtures; none for one that has none. */
export const forProvider = (provider: string): ReadonlyArray<Fixture> =>
  fixtures.filter((fixture) => fixture.provider === provider);

/** A provider's fixture of an event, by the name the provider writes. */
export const find = (provider: string, event: string): Option.Option<Fixture> =>
  Option.fromNullishOr(
    fixtures.find(
      (fixture) => fixture.provider === provider && fixture.event === event,
    ),
  );

/** How many random bytes one build draws. */
const freshBytes = 1024;

/** A fixture built now, with fresh identifiers. */
export const build = (
  fixture: Fixture,
): Effect.Effect<Built, never, SecureRandom.SecureRandom> =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const bytes = yield* Effect.orDie(random.randomBytes(freshBytes));
    return fixture.build(Fresh.make(yield* DateTime.now, bytes));
  });
