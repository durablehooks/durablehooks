/** Polar subscription examples for receivers using the 2026-10 API. */
import { DateTime } from "effect";
import { json, type Fixture } from "../Fixture.ts";
import type { Fresh } from "../Fresh.ts";

const examples = [
  ["active", "active", "A subscription becomes active"],
  ["created", "incomplete", "A checkout creates a subscription"],
  ["updated", "active", "A subscriber changes their plan"],
  ["canceled", "active", "A subscriber cancels renewal"],
  ["uncanceled", "active", "A subscriber resumes renewal"],
  ["cycled", "active", "A subscription renews"],
  ["revoked", "canceled", "A subscription ends immediately"],
  ["past_due", "past_due", "A renewal payment fails"],
] as const;

// Keep the wire shape available to the Distilled contract test without
// pulling server-side SDKs into either the browser or the CLI.
export const subscription = (
  fresh: Fresh,
  [kind, status]: (typeof examples)[number],
) => {
  const organization_id = fresh.uuid();
  const customer_id = fresh.uuid();
  const product_id = fresh.uuid();
  const timestamps = { created_at: fresh.iso, modified_at: null };
  const cycle = {
    recurring_interval: "month" as const,
    recurring_interval_count: 1,
  };
  const end = DateTime.formatIso(DateTime.add(fresh.at, { months: 1 }));
  return {
    ...timestamps,
    id: fresh.uuid(),
    status,
    amount: 1900,
    currency: "usd",
    ...cycle,
    current_period_start: fresh.iso,
    current_period_end: end,
    current_meter_period_start: null,
    current_meter_period_end: null,
    trial_start: null,
    trial_end: null,
    cancel_at_period_end: kind === "canceled",
    canceled_at: kind === "canceled" || kind === "revoked" ? fresh.iso : null,
    started_at: fresh.iso,
    ends_at: kind === "canceled" ? end : kind === "revoked" ? fresh.iso : null,
    ended_at: kind === "revoked" ? fresh.iso : null,
    past_due_at: kind === "past_due" ? fresh.iso : null,
    pause_at_period_end: false,
    paused_at: null,
    resumes_at: null,
    customer_id,
    product_id,
    discount_id: null,
    checkout_id: null,
    units: null,
    customer_cancellation_reason: null,
    customer_cancellation_comment: null,
    metadata: { test: true },
    customer: {
      ...timestamps,
      id: customer_id,
      external_id: fresh.id("ws_"),
      organization_id,
      email: "test@example.com",
      email_verified: true,
      type: "individual" as const,
      name: "Test customer",
      billing_name: null,
      billing_address: null,
      tax_id: null,
      deleted_at: null,
      first_user_event_at: null,
      avatar_url: null,
      metadata: {},
    },
    product: {
      ...timestamps,
      ...cycle,
      id: product_id,
      organization_id,
      catalog_id: null,
      external_id: null,
      trial_interval: null,
      trial_interval_count: null,
      name: "Test plan",
      description: null,
      visibility: "public" as const,
      meter_interval: null,
      meter_interval_count: null,
      is_recurring: true,
      is_archived: false,
      is_deletable: false,
      metadata: {},
      prices: [],
      benefits: [],
      medias: [],
      attached_custom_fields: [],
    },
    discount: null,
    prices: [],
    meters: [],
    pending_update: null,
  };
};

export const polarFixtures: readonly Fixture[] = examples.map((example) => {
  const [kind, , description] = example;
  const event = `subscription.${kind}`;
  return {
    provider: "polar",
    event,
    description,
    build: (fresh) => ({
      headers: {
        "content-type": "application/json",
        "webhook-api-version": "2026-10",
      },
      body: json({
        type: event,
        timestamp: fresh.iso,
        api_version: "2026-10",
        data: subscription(fresh, example),
      }),
    }),
  };
});
