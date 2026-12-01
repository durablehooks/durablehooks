/**
 * Stripe's events, in the shape of its Event object: `evt_...`, the API
 * version, `created` in unix seconds, `data.object` the object the event
 * is about, and `"livemode": false`, as every test-mode event says. Stripe
 * sends them as JSON with its own `user-agent`; the `stripe-signature`
 * header is made by the service.
 *
 * Amounts are in cents, in US dollars. A customer is
 * `customer@example.com`; no card details at all.
 */
import { type Built, type Fixture, json } from "../Fixture.ts";
import type { Fresh } from "../Fresh.ts";

/** The API version the objects are written in. */
const apiVersion = "2024-06-20";

const headers = {
  "content-type": "application/json; charset=utf-8",
  "user-agent": "Stripe/1.0 (+https://stripe.com/docs/webhooks)",
};

/** An Event of `type` about `object`, with fresh identifiers. */
const event = (fresh: Fresh, type: string, object: unknown): Built => ({
  headers,
  body: json({
    id: fresh.id("evt_"),
    object: "event",
    api_version: apiVersion,
    created: fresh.seconds,
    data: { object },
    livemode: false,
    pending_webhooks: 1,
    request: { id: fresh.id("req_", 14), idempotency_key: fresh.uuid() },
    type,
  }),
});

const customer = (fresh: Fresh) => fresh.id("cus_", 14);

const paymentIntent = (fresh: Fresh) => {
  const amount = 2000;
  return {
    id: fresh.id("pi_"),
    object: "payment_intent",
    amount,
    amount_capturable: 0,
    amount_received: amount,
    currency: "usd",
    customer: customer(fresh),
    description: "Test payment from Durablehooks",
    latest_charge: fresh.id("ch_"),
    payment_method: fresh.id("pm_"),
    payment_method_types: ["card"],
    status: "succeeded",
    created: fresh.seconds,
    livemode: false,
    metadata: {},
  };
};

const invoice = (fresh: Fresh, paid: boolean) => {
  const id = fresh.id("in_");
  const amount = 1500;
  return {
    id,
    object: "invoice",
    amount_due: amount,
    amount_paid: paid ? amount : 0,
    amount_remaining: paid ? 0 : amount,
    attempt_count: 1,
    attempted: true,
    billing_reason: "subscription_cycle",
    currency: "usd",
    customer: customer(fresh),
    customer_email: "customer@example.com",
    hosted_invoice_url: `https://invoice.stripe.com/i/${fresh.id("acct_", 16)}/test_${fresh.id("", 32)}`,
    lines: {
      object: "list",
      data: [
        {
          id: fresh.id("il_"),
          object: "line_item",
          amount,
          currency: "usd",
          description: "1 × Example plan (at $15.00 / month)",
          quantity: 1,
        },
      ],
      has_more: false,
      url: `/v1/invoices/${id}/lines`,
    },
    next_payment_attempt: paid ? null : fresh.secondsAfter(3 * 86_400),
    number: `${fresh.hex(8).toUpperCase()}-0001`,
    paid,
    period_start: fresh.secondsAfter(-30 * 86_400),
    period_end: fresh.seconds,
    status: paid ? "paid" : "open",
    subscription: fresh.id("sub_"),
    created: fresh.seconds,
    livemode: false,
    metadata: {},
  };
};

const subscription = (fresh: Fresh, active: boolean) => ({
  id: fresh.id("sub_"),
  object: "subscription",
  customer: customer(fresh),
  status: active ? "active" : "canceled",
  cancel_at_period_end: false,
  canceled_at: active ? null : fresh.seconds,
  ended_at: active ? null : fresh.seconds,
  current_period_start: active
    ? fresh.seconds
    : fresh.secondsAfter(-10 * 86_400),
  current_period_end: active
    ? fresh.secondsAfter(30 * 86_400)
    : fresh.secondsAfter(20 * 86_400),
  items: {
    object: "list",
    data: [
      {
        id: fresh.id("si_", 14),
        object: "subscription_item",
        price: {
          id: fresh.id("price_"),
          object: "price",
          currency: "usd",
          product: fresh.id("prod_", 14),
          recurring: { interval: "month", interval_count: 1 },
          unit_amount: 1500,
        },
        quantity: 1,
      },
    ],
    has_more: false,
  },
  created: active ? fresh.seconds : fresh.secondsAfter(-40 * 86_400),
  livemode: false,
  metadata: {},
});

export const stripeFixtures: ReadonlyArray<Fixture> = [
  {
    provider: "stripe",
    event: "payment_intent.succeeded",
    description: "A payment of $20.00 succeeded",
    build: (fresh) =>
      event(fresh, "payment_intent.succeeded", paymentIntent(fresh)),
  },
  {
    provider: "stripe",
    event: "checkout.session.completed",
    description: "A Checkout session was paid for and completed",
    build: (fresh) =>
      event(fresh, "checkout.session.completed", {
        id: fresh.id("cs_test_", 58),
        object: "checkout.session",
        amount_subtotal: 4900,
        amount_total: 4900,
        currency: "usd",
        customer: customer(fresh),
        customer_details: { email: "customer@example.com", name: null },
        mode: "payment",
        payment_intent: fresh.id("pi_"),
        payment_status: "paid",
        status: "complete",
        success_url: "https://example.com/checkout/success",
        cancel_url: "https://example.com/checkout/cancel",
        created: fresh.secondsAfter(-120),
        expires_at: fresh.secondsAfter(86_280),
        livemode: false,
        metadata: {},
      }),
  },
  {
    provider: "stripe",
    event: "invoice.paid",
    description: "A subscription's invoice of $15.00 was paid",
    build: (fresh) => event(fresh, "invoice.paid", invoice(fresh, true)),
  },
  {
    provider: "stripe",
    event: "invoice.payment_failed",
    description:
      "A subscription's invoice could not be paid; it is tried again in 3 days",
    build: (fresh) =>
      event(fresh, "invoice.payment_failed", invoice(fresh, false)),
  },
  {
    provider: "stripe",
    event: "customer.subscription.created",
    description: "A customer subscribed to a monthly plan",
    build: (fresh) =>
      event(fresh, "customer.subscription.created", subscription(fresh, true)),
  },
  {
    provider: "stripe",
    event: "customer.subscription.deleted",
    description: "A customer's subscription was canceled and has ended",
    build: (fresh) =>
      event(fresh, "customer.subscription.deleted", subscription(fresh, false)),
  },
  {
    provider: "stripe",
    event: "charge.refunded",
    description: "A charge of $20.00 was refunded in full",
    build: (fresh) =>
      event(fresh, "charge.refunded", {
        id: fresh.id("ch_"),
        object: "charge",
        amount: 2000,
        amount_captured: 2000,
        amount_refunded: 2000,
        captured: true,
        currency: "usd",
        customer: customer(fresh),
        description: "Test payment from Durablehooks",
        paid: true,
        payment_intent: fresh.id("pi_"),
        refunded: true,
        status: "succeeded",
        created: fresh.secondsAfter(-3600),
        livemode: false,
        metadata: {},
      }),
  },
];
