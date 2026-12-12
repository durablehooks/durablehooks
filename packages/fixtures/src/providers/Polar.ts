/** Polar sandbox subscription examples. The service supplies the Standard Webhooks signature. */
import { json, type Fixture } from "../Fixture.ts";
export const polarFixtures: readonly Fixture[] = (
  [
    ["active", "active", "A subscription becomes active"],
    ["created", "incomplete", "A checkout creates a subscription"],
    ["updated", "active", "A subscriber changes their plan"],
    ["canceled", "canceled", "A subscriber cancels renewal"],
    ["uncanceled", "active", "A subscriber resumes renewal"],
    ["cycled", "active", "A subscription renews"],
    ["revoked", "canceled", "A subscription ends immediately"],
    ["past_due", "past_due", "A renewal payment fails"],
  ] as const
).map(([kind, status, description]) => ({
  provider: "polar",
  event: `subscription.${kind}`,
  description,
  build: (fresh) => ({
    headers: {
      "content-type": "application/json",
      "webhook-api-version": "2026-10",
    },
    body: json({
      type: `subscription.${kind}`,
      timestamp: fresh.iso,
      api_version: "2026-10",
      data: {
        id: fresh.uuid(),
        status,
        amount: 1900,
        currency: "usd",
        recurring_interval: "month",
        current_period_start: fresh.iso,
        cancel_at_period_end: kind === "canceled",
        customer: {
          id: fresh.uuid(),
          external_id: fresh.id("ws_"),
          organization_id: fresh.uuid(),
          email: "test@example.com",
        },
        product_id: fresh.uuid(),
        metadata: { test: true },
      },
    }),
  }),
}));
