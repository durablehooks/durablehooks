/** Keep the example choices and the generated payloads on the same fixture registry as dh trigger. */
import * as Fixtures from "@durablehooks/fixtures/Fixtures";

export const providers = {
  stripe: {
    title: "Stripe",
    header: "Stripe-Signature",
    event: "payment_intent.succeeded",
  },
  github: { title: "GitHub", header: "X-Hub-Signature-256", event: "push" },
  shopify: {
    title: "Shopify",
    header: "X-Shopify-Hmac-Sha256",
    event: "orders/paid",
  },
} as const;
export type Provider = keyof typeof providers;

export const examples = (["stripe", "github", "shopify"] as const).flatMap(
  (provider) =>
    Fixtures.forProvider(provider).map((fixture) => ({
      provider,
      fixture,
      value:
        fixture.event === providers[provider].event
          ? provider
          : provider + "/" + fixture.event,
      label: providers[provider].title + " · " + fixture.event,
    })),
);
