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

/** A provider's event, as the provider would name it in a header. */
export interface EventHeader {
  readonly name: string;
  readonly value: string;
}

// GitHub names an event in snake case, such as `workflow_job`, and its
// action, after a dot in our names, in the body. Shopify's topic is a
// resource and a verb, such as `orders/updated`. Nothing else is taken as
// one: an event's name may come from a file a person named.
const githubEvent = /^([a-z][a-z_]{0,63})(?:\.[a-z][a-z_]{0,63})?$/;
const shopifyTopic = /^[a-z][a-z_]{0,63}\/[a-z][a-z_]{0,63}$/;

/** The header a provider names its events in, whatever the event. */
export const eventHeaderName = (provider: string): Option.Option<string> => {
  switch (provider) {
    case "github":
      return Option.some("x-github-event");
    case "shopify":
      return Option.some("x-shopify-topic");
    default:
      return Option.none();
  }
};

/**
 * The header a provider names an event in, for an event that has no
 * fixture here, when its name is one that provider could send: a
 * project's own JSON file sends only its body, so a handler that
 * dispatches on this header needs it. None for a provider that names the
 * event in the body (Stripe's and Polar's `type`), and for a name the
 * provider would not send, which is never put in a header.
 */
export const eventOf = (
  provider: string,
  event: string,
): Option.Option<EventHeader> => {
  switch (provider) {
    case "github": {
      const name = githubEvent.exec(event)?.[1];
      return name === undefined
        ? Option.none()
        : Option.some({ name: "x-github-event", value: name });
    }
    case "shopify":
      return shopifyTopic.test(event)
        ? Option.some({ name: "x-shopify-topic", value: event })
        : Option.none();
    default:
      return Option.none();
  }
};

/** `eventOf` as `-H` takes it: `name: value`. */
export const eventHeader = (
  provider: string,
  event: string,
): Option.Option<string> =>
  Option.map(
    eventOf(provider, event),
    ({ name, value }) => `${name}: ${value}`,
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
